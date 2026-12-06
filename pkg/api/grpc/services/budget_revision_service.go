package services

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/pixlcrashr/vsfv/pkg/api/grpc/services/pagetoken"
	"github.com/pixlcrashr/vsfv/pkg/authz"
	"github.com/pixlcrashr/vsfv/pkg/db"
	"github.com/pixlcrashr/vsfv/pkg/db/model"
	"github.com/pixlcrashr/vsfv/pkg/db/repository"
	gen "github.com/pixlcrashr/vsfv/pkg/grpc/gen"
	"github.com/pixlcrashr/vsfv/pkg/query/order"
	"github.com/theater-improrama/go-utils/optional"
	"go.einride.tech/aip/ordering"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"gorm.io/gorm"
)

var (
	statusInvalidBudgetRevisionName       = status.New(codes.InvalidArgument, "invalid budget revision name")
	statusInvalidParentBudgetRevisionName = status.New(codes.InvalidArgument, "invalid parent budget name")
	statusBudgetRevisionNotFound          = status.New(codes.NotFound, "budget revision not found")
	statusBudgetRevisionAlreadyExists     = status.New(codes.AlreadyExists, "budget revision with this ID already exists")
	statusRevisionRequired                = status.New(codes.InvalidArgument, "revision is required")
	statusInvalidBudgetRevisionDate       = status.New(codes.InvalidArgument, "invalid budget revision date")
	statusFailedGetBudgetRevision         = status.New(codes.Internal, "failed to get budget revision")
	statusFailedListBudgetRevisions       = status.New(codes.Internal, "failed to list budget revisions")
	statusFailedCreateBudgetRevision      = status.New(codes.Internal, "failed to create budget revision")
	statusFailedUpdateBudgetRevision      = status.New(codes.Internal, "failed to update budget revision")
	statusBudgetNotPublished              = status.New(codes.FailedPrecondition, "budget must be published before a revision can be published")
)

type budgetRevisionServiceServer struct {
	gen.UnimplementedBudgetRevisionServiceServer
	db       *gorm.DB
	enforcer *authz.Enforcer
}

func newBudgetRevisionServiceServer(db *gorm.DB, enforcer *authz.Enforcer) gen.BudgetRevisionServiceServer {
	return &budgetRevisionServiceServer{db: db, enforcer: enforcer}
}

func (s *budgetRevisionServiceServer) GetBudgetRevision(ctx context.Context, req *gen.GetBudgetRevisionRequest) (*gen.BudgetRevision, error) {
	var n gen.BudgetRevisionResourceName

	if err := n.UnmarshalString(req.Name); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidBudgetRevisionName}
	}

	if err := authz.CheckOrg(ctx, s.enforcer, authz.ResourceBudgets, authz.ActionRead, authz.OrgDomain(n.Organization)); err != nil {
		return nil, authError(err)
	}

	revisionID, err := uuid.Parse(n.Revision)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidBudgetRevisionName}
	}

	return db.Transact(ctx, s.db, func(tx *gorm.DB) (*gen.BudgetRevision, error) {
		f := repository.NewFactory(tx, s.enforcer)
		repo := f.BudgetRevision()

		m, err := repo.GetByID(ctx, revisionID)
		if err != nil {
			if errors.Is(err, repository.ErrBudgetRevisionNotFound) {
				return nil, &ServerError{Err: err, Status: statusBudgetRevisionNotFound}
			}

			return nil, &ServerError{Err: err, Status: statusFailedGetBudgetRevision}
		}

		return BudgetRevisionToProto(n.BudgetResourceName(), m), nil
	})
}

func (s *budgetRevisionServiceServer) ListBudgetRevisions(ctx context.Context, req *gen.ListBudgetRevisionsRequest) (*gen.ListBudgetRevisionsResponse, error) {
	var pn gen.BudgetResourceName

	if err := pn.UnmarshalString(req.Parent); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidParentBudgetRevisionName}
	}

	orgID, err := uuid.Parse(pn.Organization)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidParentBudgetRevisionName}
	}

	if err := authz.CheckOrg(ctx, s.enforcer, authz.ResourceBudgets, authz.ActionRead, authz.OrgDomain(pn.Organization)); err != nil {
		return nil, authError(err)
	}

	// Strict parent validation: the dash "-" is the only wildcard marker and
	// it is accepted for the budget segment only. A literal "*" or any other
	// non-UUID segment is never treated as a wildcard.
	orgWide := pn.Budget == "-"
	var budgetID uuid.UUID
	if !orgWide {
		budgetID, err = uuid.Parse(pn.Budget)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusInvalidParentBudgetRevisionName}
		}
	}

	offset, err := pagetoken.Decode(req.PageToken)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidPageToken}
	}

	pageSize := normalizePageSize(req.PageSize)

	orderBy, err := ordering.ParseOrderBy(req)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidOrderBy}
	}

	orderExprs, _ := order.Resolve(orderBy, repository.BudgetRevisionOrderFieldMapper)

	params := repository.ListBudgetRevisionsParams{
		BudgetID:       budgetID,
		OrganizationID: orgID,
		Page:           int(offset/int64(pageSize)) + 1,
		PageSize:       pageSize,
		OrderBy:        orderExprs,
	}

	return db.Transact(ctx, s.db, func(tx *gorm.DB) (*gen.ListBudgetRevisionsResponse, error) {
		f := repository.NewFactory(tx, s.enforcer)
		repo := f.BudgetRevision()
		budgetRepo := f.Budget()

		ms, total, err := repo.List(ctx, params)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedListBudgetRevisions}
		}

		// Resource names carry the real budget segment: the concrete parent,
		// or the owning budget's name in wildcard mode.
		budgetCustomIDs := make(map[uuid.UUID]string)
		budgetRN := func(m *model.BudgetRevision) (gen.BudgetResourceName, error) {
			if !orgWide {
				return pn, nil
			}
			if customID, ok := budgetCustomIDs[m.BudgetID]; ok {
				return gen.BudgetResourceName{Organization: pn.Organization, Budget: customID}, nil
			}
			budget, err := budgetRepo.GetByID(ctx, m.BudgetID)
			if err != nil {
				if errors.Is(err, repository.ErrBudgetNotFound) {
					return gen.BudgetResourceName{}, fmt.Errorf("budget of revision %s: %w", m.ID, err)
				}
				return gen.BudgetResourceName{}, fmt.Errorf("get budget of revision %s: %w", m.ID, err)
			}
			budgetCustomIDs[m.BudgetID] = budget.CustomID
			return gen.BudgetResourceName{Organization: pn.Organization, Budget: budget.CustomID}, nil
		}

		resp := &gen.ListBudgetRevisionsResponse{TotalSize: total}
		for _, m := range ms {
			rn, err := budgetRN(m)
			if err != nil {
				return nil, &ServerError{Err: err, Status: statusFailedListBudgetRevisions}
			}
			resp.Revisions = append(resp.Revisions, BudgetRevisionToProto(rn, m))
		}

		nextOffset := offset + int64(len(ms))
		if nextOffset < total {
			resp.NextPageToken = pagetoken.Encode(nextOffset)
		}

		return resp, nil
	})
}

func (s *budgetRevisionServiceServer) GetLatestBudgetRevision(ctx context.Context, req *gen.GetLatestBudgetRevisionRequest) (*gen.BudgetRevision, error) {
	var pn gen.BudgetResourceName

	if err := pn.UnmarshalString(req.Parent); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidParentBudgetRevisionName}
	}

	if err := authz.CheckOrg(ctx, s.enforcer, authz.ResourceBudgets, authz.ActionRead, authz.OrgDomain(pn.Organization)); err != nil {
		return nil, authError(err)
	}

	return db.Transact(ctx, s.db, func(tx *gorm.DB) (*gen.BudgetRevision, error) {
		f := repository.NewFactory(tx, s.enforcer)
		repo := f.BudgetRevision()
		budgetRepo := f.Budget()

		budget, err := budgetRepo.GetByResourceName(ctx, pn.Organization, pn.Budget)
		if err != nil {
			if errors.Is(err, repository.ErrOrganizationNotFound) {
				return nil, &ServerError{Err: err, Status: statusInvalidParentBudgetRevisionName}
			}
			if errors.Is(err, repository.ErrBudgetNotFound) {
				return nil, &ServerError{Err: err, Status: statusBudgetNotFound}
			}
			return nil, &ServerError{Err: err, Status: statusFailedGetBudget}
		}

		m, err := repo.GetLatest(ctx, budget.ID)
		if err != nil {
			if errors.Is(err, repository.ErrBudgetRevisionNotFound) {
				return nil, &ServerError{Err: err, Status: statusBudgetRevisionNotFound}
			}
			return nil, &ServerError{Err: err, Status: statusFailedGetBudgetRevision}
		}

		return BudgetRevisionToProto(pn, m), nil
	})
}

func (s *budgetRevisionServiceServer) UpdateBudgetRevision(ctx context.Context, req *gen.UpdateBudgetRevisionRequest) (*gen.BudgetRevision, error) {
	if req.Revision == nil {
		return nil, &ServerError{Status: statusRevisionRequired}
	}

	var n gen.BudgetRevisionResourceName

	if err := n.UnmarshalString(req.Revision.Name); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidBudgetRevisionName}
	}

	if err := authz.CheckOrg(ctx, s.enforcer, authz.ResourceBudgets, authz.ActionUpdate, authz.OrgDomain(n.Organization)); err != nil {
		return nil, authError(err)
	}

	budgetID, err := uuid.Parse(n.Budget)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidBudgetRevisionName}
	}

	revisionID, err := uuid.Parse(n.Revision)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidBudgetRevisionName}
	}

	return db.Transact(ctx, s.db, func(tx *gorm.DB) (*gen.BudgetRevision, error) {
		f := repository.NewFactory(tx, s.enforcer)
		repo := f.BudgetRevision()
		budgetRepo := f.Budget()
		audits := newAuditWriter(tx)

		// A revision can only be published if its parent budget is published.
		if req.Revision.IsPublished {
			budget, err := budgetRepo.GetByID(ctx, budgetID)
			if err != nil {
				if errors.Is(err, repository.ErrBudgetNotFound) {
					return nil, &ServerError{Err: err, Status: statusBudgetNotFound}
				}

				return nil, &ServerError{Err: err, Status: statusFailedGetBudget}
			}

			if !budget.IsPublished {
				return nil, &ServerError{Status: statusBudgetNotPublished}
			}
		}

		before, err := repo.GetByID(ctx, revisionID)
		if err != nil {
			if errors.Is(err, repository.ErrBudgetRevisionNotFound) {
				return nil, &ServerError{Err: err, Status: statusBudgetRevisionNotFound}
			}

			return nil, &ServerError{Err: err, Status: statusFailedGetBudgetRevision}
		}

		updateParams := repository.UpdateBudgetRevisionParams{
			IsPublished: optional.From(req.Revision.IsPublished),
		}

		if err := repo.Update(ctx, revisionID, updateParams); err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedUpdateBudgetRevision}
		}

		// Refresh the model after update
		m, err := repo.GetByID(ctx, revisionID)
		if err != nil {
			if errors.Is(err, repository.ErrBudgetRevisionNotFound) {
				return nil, &ServerError{Err: err, Status: statusBudgetRevisionNotFound}
			}

			return nil, &ServerError{Err: err, Status: statusFailedGetBudgetRevision}
		}

		orgID, err := uuid.Parse(n.Organization)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusInvalidBudgetRevisionName}
		}

		if err := audits.Record(ctx, orgAuditSubject(
			n.String(), orgID, m.ID,
		), AuditActionUpdate, before, m); err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedRecordAudit}
		}

		return BudgetRevisionToProto(n.BudgetResourceName(), m), nil
	})
}

func (s *budgetRevisionServiceServer) CreateBudgetRevision(ctx context.Context, req *gen.CreateBudgetRevisionRequest) (*gen.BudgetRevision, error) {
	var pn gen.BudgetResourceName

	if err := pn.UnmarshalString(req.Parent); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidParentBudgetRevisionName}
	}

	if err := authz.CheckOrg(ctx, s.enforcer, authz.ResourceBudgets, authz.ActionCreate, authz.OrgDomain(pn.Organization)); err != nil {
		return nil, authError(err)
	}

	budgetID, err := uuid.Parse(pn.Budget)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidParentBudgetRevisionName}
	}

	if req.Revision == nil {
		return nil, &ServerError{Status: statusRevisionRequired}
	}

	return db.Transact(ctx, s.db, func(tx *gorm.DB) (*gen.BudgetRevision, error) {
		f := repository.NewFactory(tx, s.enforcer)
		repo := f.BudgetRevision()
		budgetRepo := f.Budget()
		audits := newAuditWriter(tx)

		budget, err := budgetRepo.GetByID(ctx, budgetID)
		if err != nil {
			if errors.Is(err, repository.ErrBudgetNotFound) {
				return nil, &ServerError{Err: err, Status: statusBudgetNotFound}
			}

			return nil, &ServerError{Err: err, Status: statusFailedGetBudget}
		}

		params := repository.CreateWithSnapshotParams{
			OrganizationID:     budget.OrganizationID,
			BudgetID:           budgetID,
			DisplayName:        req.Revision.DisplayName,
			DisplayDescription: req.Revision.DisplayDescription,
			CustomID:           req.BudgetRevisionId,
		}
		if req.Revision.Date != nil {
			// Strict calendar validation: protoDateToTime would silently
			// normalize out-of-range month/day values (e.g. 2026-02-30).
			if !validProtoDate(req.Revision.Date) {
				return nil, &ServerError{Status: statusInvalidBudgetRevisionDate}
			}
			params.Date = protoDateToTime(req.Revision.Date)
		} else {
			// Default a missing date to today (UTC); storing the zero time
			// would render as 0001-01-01.
			now := time.Now().UTC()
			params.Date = time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
		}

		m, err := repo.CreateWithSnapshot(ctx, params)
		if err != nil {
			if errors.Is(err, repository.ErrBudgetRevisionAlreadyExists) {
				return nil, &ServerError{Err: err, Status: statusBudgetRevisionAlreadyExists}
			}

			if errors.Is(err, repository.ErrBudgetNotFound) {
				return nil, &ServerError{Err: err, Status: statusBudgetNotFound}
			}

			return nil, &ServerError{Err: err, Status: statusFailedCreateBudgetRevision}
		}

		if err := audits.Record(ctx, orgAuditSubject(
			pn.BudgetRevisionResourceName(m.CustomID).String(), budget.OrganizationID, m.ID,
		), AuditActionCreate, nil, m); err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedRecordAudit}
		}

		return BudgetRevisionToProto(pn, m), nil
	})
}
