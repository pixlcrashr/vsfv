package services

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	svcfilter "github.com/pixlcrashr/vsfv/pkg/api/grpc/services/filter"
	"github.com/pixlcrashr/vsfv/pkg/api/grpc/services/pagetoken"
	"github.com/pixlcrashr/vsfv/pkg/authz"
	"github.com/pixlcrashr/vsfv/pkg/db"
	"github.com/pixlcrashr/vsfv/pkg/db/model"
	"github.com/pixlcrashr/vsfv/pkg/db/repository"
	gen "github.com/pixlcrashr/vsfv/pkg/grpc/gen"
	"github.com/pixlcrashr/vsfv/pkg/query/cond"
	"github.com/pixlcrashr/vsfv/pkg/query/order"
	"github.com/theater-improrama/go-utils/optional"
	"go.einride.tech/aip/ordering"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/emptypb"
	"gorm.io/gorm"
)

var (
	statusReservationRequired          = status.New(codes.InvalidArgument, "reservation is required")
	statusInvalidReservationName       = status.New(codes.InvalidArgument, "invalid reservation name")
	statusInvalidReservationParent     = status.New(codes.InvalidArgument, "invalid parent organization")
	statusInvalidParentBudgetRevision  = status.New(codes.InvalidArgument, "invalid budget revision in reservation")
	statusReservationNotFound          = status.New(codes.NotFound, "reservation not found")
	statusReservationAlreadyExists     = status.New(codes.AlreadyExists, "reservation with this ID already exists")
	statusFailedGetReservation         = status.New(codes.Internal, "failed to get reservation")
	statusFailedListReservations       = status.New(codes.Internal, "failed to list reservations")
	statusFailedCreateReservation      = status.New(codes.Internal, "failed to create reservation")
	statusFailedUpdateReservation      = status.New(codes.Internal, "failed to update reservation")
	statusFailedDeleteReservation      = status.New(codes.Internal, "failed to delete reservation")
	statusReservationEtagMismatch      = status.New(codes.Aborted, "etag mismatch")
	statusInvalidReservationUpdateMask = status.New(codes.InvalidArgument, "invalid update_mask")
)

// reservationUpdateMask classifies update mask paths for reservations.
var reservationUpdateMask = newResourceMask(&gen.Reservation{}, []string{
	"display_name",
	"display_description",
	"value",
	"value.value",
	"decay_time",
	"owners",
	"approval",
	"approval.date",
	"approval.by",
	"approval.where",
})

type reservationServiceServer struct {
	gen.UnimplementedReservationServiceServer
	db       *gorm.DB
	enforcer *authz.Enforcer
}

func newReservationServiceServer(db *gorm.DB, enforcer *authz.Enforcer) gen.ReservationServiceServer {
	return &reservationServiceServer{db: db, enforcer: enforcer}
}

func (s *reservationServiceServer) GetReservation(ctx context.Context, req *gen.GetReservationRequest) (*gen.Reservation, error) {
	var n gen.ReservationResourceName

	if err := n.UnmarshalString(req.Name); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidReservationName}
	}

	if err := authz.CheckOrg(ctx, s.enforcer, authz.ResourceReservations, authz.ActionRead, authz.OrgDomain(n.Organization)); err != nil {
		return nil, authError(err)
	}

	orgID, err := uuid.Parse(n.Organization)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidReservationName}
	}

	return db.Transact(ctx, s.db, func(tx *gorm.DB) (*gen.Reservation, error) {
		f := repository.NewFactory(tx, s.enforcer)
		repo := f.Reservation()
		accountRepo := f.Account()
		budgetRepo := f.Budget()
		revisionRepo := f.BudgetRevision()

		m, err := repo.GetByOrgAndSegment(ctx, orgID, n.Reservation)
		if err != nil {
			if errors.Is(err, repository.ErrReservationNotFound) {
				return nil, &ServerError{Err: err, Status: statusReservationNotFound}
			}

			return nil, &ServerError{Err: err, Status: statusFailedGetReservation}
		}

		a, err := accountRepo.GetByID(ctx, m.AccountID)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedGetReservation}
		}

		revRN, err := s.revisionResourceName(ctx, n.Organization, budgetRepo, revisionRepo, m)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedGetReservation}
		}

		return ReservationToProto(gen.OrganizationResourceName{Organization: n.Organization}, revRN, m, a), nil
	})
}

// revisionResourceName builds the canonical budget revision resource name for
// a reservation from its budget and revision records.
func (s *reservationServiceServer) revisionResourceName(ctx context.Context, orgCustomID string, budgetRepo *repository.BudgetRepository, revisionRepo *repository.BudgetRevisionRepository, m *model.Reservation) (gen.BudgetRevisionResourceName, error) {
	rev, err := revisionRepo.GetByID(ctx, m.BudgetRevisionID)
	if err != nil {
		return gen.BudgetRevisionResourceName{}, err
	}
	budget, err := budgetRepo.GetByID(ctx, m.BudgetID)
	if err != nil {
		return gen.BudgetRevisionResourceName{}, err
	}
	return gen.BudgetRevisionResourceName{
		Organization: orgCustomID,
		Budget:       budget.CustomID,
		Revision:     rev.CustomID,
	}, nil
}

func (s *reservationServiceServer) ListReservations(ctx context.Context, req *gen.ListReservationsRequest) (*gen.ListReservationsResponse, error) {
	var pn gen.OrganizationResourceName

	if err := pn.UnmarshalString(req.Parent); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidReservationParent}
	}

	orgID, err := uuid.Parse(pn.Organization)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidReservationParent}
	}

	if err := authz.CheckOrg(ctx, s.enforcer, authz.ResourceReservations, authz.ActionRead, authz.OrgDomain(pn.Organization)); err != nil {
		return nil, authError(err)
	}

	c, err := svcfilter.ParseReservationFilter(req.Filter)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidFilter}
	}

	return db.Transact(ctx, s.db, func(tx *gorm.DB) (*gen.ListReservationsResponse, error) {
		f := repository.NewFactory(tx, s.enforcer)
		repo := f.Reservation()
		accountRepo := f.Account()
		budgetRepo := f.Budget()
		revisionRepo := f.BudgetRevision()

		// Transform the condition tree, replacing resource name values with
		// resolved UUIDs:
		// - account: resolved by custom ID within the organization.
		// - revision: the resource name segment is the revision UUID.
		c = cond.Transform(c, func(field string, value interface{}) (string, interface{}, bool) {
			switch field {
			case "account":
				accountName, ok := value.(string)
				if !ok {
					return field, value, true
				}
				var accountRN gen.AccountResourceName
				if err := accountRN.UnmarshalString(accountName); err != nil {
					return field, value, false
				}
				a, err := accountRepo.GetByCustomID(ctx, orgID, accountRN.Account)
				if err != nil {
					return field, value, false
				}
				return "account", a.ID.String(), true
			case "revision":
				revName, ok := value.(string)
				if !ok {
					return field, value, true
				}
				var rn gen.BudgetRevisionResourceName
				if err := rn.UnmarshalString(revName); err != nil {
					return field, value, false
				}
				if _, err := uuid.Parse(rn.Revision); err != nil {
					return field, value, false
				}
				return "revision", rn.Revision, true
			default:
				return field, value, true
			}
		})

		offset, err := pagetoken.Decode(req.PageToken)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusInvalidPageToken}
		}

		pageSize := normalizePageSize(req.PageSize)

		orderBy, err := ordering.ParseOrderBy(req)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusInvalidOrderBy}
		}

		orderExprs, _ := order.Resolve(orderBy, repository.ReservationOrderFieldMapper)

		params := repository.ListReservationsParams{
			OrganizationID: orgID,
			Page:           int(offset/int64(pageSize)) + 1,
			PageSize:       pageSize,
			Cond:           c,
			OrderBy:        orderExprs,
		}

		ms, total, err := repo.List(ctx, params)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedListReservations}
		}

		// Batch-fetch referenced accounts and budget/revision records so the
		// resource names use canonical custom IDs.
		accountIDSet := make(map[uuid.UUID]struct{})
		revisionIDSet := make(map[uuid.UUID]struct{})
		for _, m := range ms {
			accountIDSet[m.AccountID] = struct{}{}
			revisionIDSet[m.BudgetRevisionID] = struct{}{}
		}

		accountByID := make(map[uuid.UUID]*model.Account)
		for id := range accountIDSet {
			if a, err := accountRepo.GetByID(ctx, id); err == nil {
				accountByID[id] = a
			}
		}

		revisionByID := make(map[uuid.UUID]*model.BudgetRevision)
		budgetByID := make(map[uuid.UUID]*model.Budget)
		for id := range revisionIDSet {
			rev, err := revisionRepo.GetByID(ctx, id)
			if err != nil {
				continue
			}
			revisionByID[id] = rev
			if b, err := budgetRepo.GetByID(ctx, rev.BudgetID); err == nil {
				budgetByID[rev.BudgetID] = b
			}
		}

		resp := &gen.ListReservationsResponse{TotalSize: total}
		for _, m := range ms {
			a, ok := accountByID[m.AccountID]
			if !ok {
				a = &model.Account{CustomID: m.AccountID.String()}
			}
			rev := revisionByID[m.BudgetRevisionID]
			revRN := gen.BudgetRevisionResourceName{}
			if rev != nil {
				budget := budgetByID[rev.BudgetID]
				revRN = gen.BudgetRevisionResourceName{
					Organization: pn.Organization,
					Budget:       budget.CustomID,
					Revision:     rev.CustomID,
				}
			}
			resp.Reservations = append(resp.Reservations, ReservationToProto(pn, revRN, m, a))
		}

		nextOffset := offset + int64(len(ms))
		if nextOffset < total {
			resp.NextPageToken = pagetoken.Encode(nextOffset)
		}

		return resp, nil
	})
}

func (s *reservationServiceServer) CreateReservation(ctx context.Context, req *gen.CreateReservationRequest) (*gen.Reservation, error) {
	var pn gen.OrganizationResourceName

	if err := pn.UnmarshalString(req.Parent); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidReservationParent}
	}

	if err := authz.CheckOrg(ctx, s.enforcer, authz.ResourceReservations, authz.ActionCreate, authz.OrgDomain(pn.Organization)); err != nil {
		return nil, authError(err)
	}

	if req.Reservation == nil {
		return nil, &ServerError{Status: statusReservationRequired}
	}

	var revisionResourceName gen.BudgetRevisionResourceName
	if err := revisionResourceName.UnmarshalString(req.Reservation.BudgetRevision); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidParentBudgetRevision}
	}

	revisionID, err := uuid.Parse(revisionResourceName.Revision)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidParentBudgetRevision}
	}

	var accountResourceName gen.AccountResourceName
	if err := accountResourceName.UnmarshalString(req.Reservation.Account); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidAccountID}
	}

	orgID, err := uuid.Parse(pn.Organization)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidReservationParent}
	}

	var decayTime *time.Time
	if req.Reservation.DecayTime != nil {
		t := req.Reservation.DecayTime.AsTime()
		decayTime = &t
	}

	var approvedAt *time.Time
	var approvedBy, approvedWhere string
	if req.Reservation.Approval != nil {
		if req.Reservation.Approval.Date != nil {
			t := protoDateToTime(req.Reservation.Approval.Date)
			approvedAt = &t
		}
		approvedBy = req.Reservation.Approval.By
		approvedWhere = req.Reservation.Approval.Where
	}

	return db.Transact(ctx, s.db, func(tx *gorm.DB) (*gen.Reservation, error) {
		f := repository.NewFactory(tx, s.enforcer)
		repo := f.Reservation()
		accountRepo := f.Account()
		revisionRepo := f.BudgetRevision()
		audits := newAuditWriter(tx)

		rev, err := revisionRepo.GetByID(ctx, revisionID)
		if err != nil {
			if errors.Is(err, repository.ErrBudgetRevisionNotFound) {
				return nil, &ServerError{Err: err, Status: statusBudgetRevisionNotFound}
			}
			return nil, &ServerError{Err: err, Status: statusFailedCreateReservation}
		}

		a, err := accountRepo.GetByCustomID(ctx, orgID, accountResourceName.Account)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusAccountNotFound}
		}

		if a.IsContainer {
			return nil, &ServerError{Status: statusAccountIsContainer}
		}

		m, err := repo.Create(ctx, repository.CreateReservationParams{
			OrganizationID:     orgID,
			BudgetID:           rev.BudgetID,
			BudgetRevisionID:   revisionID,
			AccountID:          a.ID,
			DisplayName:        req.Reservation.DisplayName,
			DisplayDescription: req.Reservation.DisplayDescription,
			Value:              decimalProtoToApd(req.Reservation.Value),
			DecayTime:          decayTime,
			Owners:             req.Reservation.Owners,
			ApprovedAt:         approvedAt,
			ApprovedBy:         approvedBy,
			ApprovedWhere:      approvedWhere,
		})
		if err != nil {
			if errors.Is(err, repository.ErrReservationAlreadyExists) {
				return nil, &ServerError{Err: err, Status: statusReservationAlreadyExists}
			}

			if errors.Is(err, repository.ErrBudgetRevisionNotFound) {
				return nil, &ServerError{Err: err, Status: statusBudgetRevisionNotFound}
			}

			return nil, &ServerError{Err: err, Status: statusFailedCreateReservation}
		}

		if err := audits.Record(ctx, orgAuditSubject(
			pn.ReservationResourceName(m.CustomID).String(), orgID, m.ID,
		), AuditActionCreate, nil, m); err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedRecordAudit}
		}

		revRN := gen.BudgetRevisionResourceName{
			Organization: pn.Organization,
			Budget:       revisionResourceName.Budget,
			Revision:     revisionResourceName.Revision,
		}

		return ReservationToProto(pn, revRN, m, a), nil
	})
}

func (s *reservationServiceServer) UpdateReservation(ctx context.Context, req *gen.UpdateReservationRequest) (*gen.Reservation, error) {
	if req.Reservation == nil {
		return nil, &ServerError{Status: statusReservationRequired}
	}

	var n gen.ReservationResourceName

	if err := n.UnmarshalString(req.Reservation.Name); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidReservationName}
	}

	if err := authz.CheckOrg(ctx, s.enforcer, authz.ResourceReservations, authz.ActionUpdate, authz.OrgDomain(n.Organization)); err != nil {
		return nil, authError(err)
	}

	orgID, err := uuid.Parse(n.Organization)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidReservationName}
	}

	return db.Transact(ctx, s.db, func(tx *gorm.DB) (*gen.Reservation, error) {
		f := repository.NewFactory(tx, s.enforcer)
		repo := f.Reservation()
		accountRepo := f.Account()
		budgetRepo := f.Budget()
		revisionRepo := f.BudgetRevision()
		audits := newAuditWriter(tx)

		m, err := repo.GetByOrgAndSegment(ctx, orgID, n.Reservation)
		if err != nil {
			if errors.Is(err, repository.ErrReservationNotFound) {
				return nil, &ServerError{Err: err, Status: statusReservationNotFound}
			}

			return nil, &ServerError{Err: err, Status: statusFailedGetReservation}
		}

		orgRN := gen.OrganizationResourceName{Organization: n.Organization}

		// Optimistic concurrency control: reject the update when the caller
		// sends an etag that does not match the current state (AIP-154).
		if req.Reservation.Etag != "" {
			revRN, err := s.revisionResourceName(ctx, n.Organization, budgetRepo, revisionRepo, m)
			if err != nil {
				return nil, &ServerError{Err: err, Status: statusFailedGetReservation}
			}
			a, err := accountRepo.GetByID(ctx, m.AccountID)
			if err != nil {
				return nil, &ServerError{Err: err, Status: statusFailedGetReservation}
			}
			if req.Reservation.Etag != ReservationToProto(orgRN, revRN, m, a).GetEtag() {
				return nil, &ServerError{Status: statusReservationEtagMismatch}
			}
		}

		before := *m

		mask, err := reservationUpdateMask.resolve(req.UpdateMask.GetPaths())
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusInvalidReservationUpdateMask}
		}

		// An empty resolved mask means "update all mutable fields" (AIP-134).
		maskContains := func(path string) bool {
			if len(mask) == 0 {
				return true
			}
			for _, p := range mask {
				if p == path || strings.HasPrefix(p, path+".") {
					return true
				}
			}
			return false
		}

		updateParams := repository.UpdateReservationParams{}

		if maskContains("display_name") {
			updateParams.DisplayName = optional.From(req.Reservation.DisplayName)
		}

		if maskContains("display_description") {
			updateParams.DisplayDescription = optional.From(req.Reservation.DisplayDescription)
		}

		if maskContains("value") && req.Reservation.Value != nil {
			updateParams.Value = optional.From(decimalProtoToApd(req.Reservation.Value))
		}

		if maskContains("decay_time") {
			if req.Reservation.DecayTime == nil {
				updateParams.DecayTime = optional.From[*time.Time](nil)
			} else {
				t := req.Reservation.DecayTime.AsTime()
				updateParams.DecayTime = optional.From(&t)
			}
		}

		if maskContains("owners") {
			updateParams.Owners = optional.From(req.Reservation.Owners)
		}

		// Approval: any approval path in the mask updates the approval data as
		// a whole; a nil approval message clears it. Sub-paths update only the
		// named parts of the approval.
		if maskContains("approval") {
			if req.Reservation.Approval == nil {
				updateParams.ApprovedAt = optional.From[*time.Time](nil)
				updateParams.ApprovedBy = optional.From("")
				updateParams.ApprovedWhere = optional.From("")
			} else {
				if maskContains("approval.date") {
					if req.Reservation.Approval.Date == nil {
						updateParams.ApprovedAt = optional.From[*time.Time](nil)
					} else {
						t := protoDateToTime(req.Reservation.Approval.Date)
						updateParams.ApprovedAt = optional.From(&t)
					}
				}
				if maskContains("approval.by") {
					updateParams.ApprovedBy = optional.From(req.Reservation.Approval.By)
				}
				if maskContains("approval.where") {
					updateParams.ApprovedWhere = optional.From(req.Reservation.Approval.Where)
				}
			}
		}

		if err := repo.Update(ctx, m.ID, updateParams); err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedUpdateReservation}
		}

		// Refresh the model after update.
		m, err = repo.GetByID(ctx, m.ID)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedUpdateReservation}
		}

		a, err := accountRepo.GetByID(ctx, m.AccountID)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedUpdateReservation}
		}

		revRN, err := s.revisionResourceName(ctx, n.Organization, budgetRepo, revisionRepo, m)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedUpdateReservation}
		}

		if err := audits.Record(ctx, orgAuditSubject(
			n.String(), orgID, m.ID,
		), AuditActionUpdate, &before, m); err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedRecordAudit}
		}

		return ReservationToProto(orgRN, revRN, m, a), nil
	})
}

func (s *reservationServiceServer) DeleteReservation(ctx context.Context, req *gen.DeleteReservationRequest) (*emptypb.Empty, error) {
	var n gen.ReservationResourceName

	if err := n.UnmarshalString(req.Name); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidReservationName}
	}

	if err := authz.CheckOrg(ctx, s.enforcer, authz.ResourceReservations, authz.ActionDelete, authz.OrgDomain(n.Organization)); err != nil {
		return nil, authError(err)
	}

	orgID, err := uuid.Parse(n.Organization)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidReservationName}
	}

	return db.Transact(ctx, s.db, func(tx *gorm.DB) (*emptypb.Empty, error) {
		f := repository.NewFactory(tx, s.enforcer)
		repo := f.Reservation()
		audits := newAuditWriter(tx)

		m, err := repo.GetByOrgAndSegment(ctx, orgID, n.Reservation)
		if err != nil {
			if errors.Is(err, repository.ErrReservationNotFound) {
				return nil, &ServerError{Err: err, Status: statusReservationNotFound}
			}

			return nil, &ServerError{Err: err, Status: statusFailedGetReservation}
		}

		if err := repo.Delete(ctx, m.ID); err != nil {
			if errors.Is(err, repository.ErrReservationNotFound) {
				return nil, &ServerError{Err: err, Status: statusReservationNotFound}
			}

			return nil, &ServerError{Err: err, Status: statusFailedDeleteReservation}
		}

		if err := audits.Record(ctx, orgAuditSubject(
			n.String(), orgID, m.ID,
		), AuditActionDelete, m, nil); err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedRecordAudit}
		}

		return &emptypb.Empty{}, nil
	})
}
