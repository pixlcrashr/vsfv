package services

import (
	"context"
	"errors"
	"strings"

	"github.com/cockroachdb/apd/v3"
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
	statusTransactionAssignmentRequired      = status.New(codes.InvalidArgument, "transaction_assignment is required")
	statusInvalidTransactionAssignmentName   = status.New(codes.InvalidArgument, "invalid transaction assignment name")
	statusInvalidParentTransaction           = status.New(codes.InvalidArgument, "invalid parent transaction")
	statusTransactionAssignmentNotFound      = status.New(codes.NotFound, "transaction assignment not found")
	statusTransactionAssignmentAlreadyExists = status.New(codes.AlreadyExists, "transaction assignment with this ID already exists")
	statusFailedGetTransactionAssignment     = status.New(codes.Internal, "failed to get transaction assignment")
	statusFailedListTransactionAssignments   = status.New(codes.Internal, "failed to list transaction assignments")
	statusFailedCreateTransactionAssignment  = status.New(codes.Internal, "failed to create transaction assignment")
	statusFailedUpdateTransactionAssignment  = status.New(codes.Internal, "failed to update transaction assignment")
	statusFailedDeleteTransactionAssignment  = status.New(codes.Internal, "failed to delete transaction assignment")
	statusAccountIsContainer                 = status.New(codes.InvalidArgument, "account is a container account and cannot be assigned to")
	statusNegativeAssignmentValue            = status.New(codes.InvalidArgument, "assignment value must not be negative")
	statusInvalidReservationReference        = status.New(codes.InvalidArgument, errReservationAccountMismatch.Error())
)

// errReservationAccountMismatch marks a reservation reference whose account
// differs from the transaction assignment's account.
var errReservationAccountMismatch = errors.New("reservation does not belong to the assignment's account")

// reservationRef holds a resolved reservation reference from a request.
type reservationRef struct {
	id uuid.NullUUID
	// name is the canonical resource name of the reservation.
	name string
}

// resolveReservationRef resolves a reservation resource name from a request
// into the reservation ID and its canonical resource name. The reservation
// must belong to the given organization and account UUID.
func resolveReservationRef(ctx context.Context, tx *gorm.DB, orgCustomID string, orgID uuid.UUID, accountID uuid.UUID, reservationName string) (*reservationRef, error) {
	var rn gen.ReservationResourceName
	if err := rn.UnmarshalString(reservationName); err != nil {
		return nil, err
	}
	if rn.Organization != orgCustomID {
		return nil, gorm.ErrRecordNotFound
	}
	f := repository.NewFactory(tx, nil)
	res, err := f.Reservation().GetByOrgAndSegment(ctx, orgID, rn.Reservation)
	if err != nil {
		return nil, err
	}
	if res.AccountID != accountID {
		return nil, errReservationAccountMismatch
	}
	name := gen.ReservationResourceName{
		Organization: orgCustomID,
		Reservation:  res.CustomID,
	}.String()
	return &reservationRef{
		id:   uuid.NullUUID{UUID: res.ID, Valid: true},
		name: name,
	}, nil
}

// reservationNameForAssignment resolves the canonical resource name of the
// reservation referenced by m for mapper output; empty when unset or no
// longer resolvable.
func reservationNameForAssignment(ctx context.Context, tx *gorm.DB, orgCustomID string, m *model.TransactionAssignment) string {
	if !m.ReservationID.Valid {
		return ""
	}
	f := repository.NewFactory(tx, nil)
	res, err := f.Reservation().GetByID(ctx, m.ReservationID.UUID)
	if err != nil {
		return ""
	}
	return gen.ReservationResourceName{
		Organization: orgCustomID,
		Reservation:  res.CustomID,
	}.String()
}

type transactionAssignmentServiceServer struct {
	gen.UnimplementedTransactionAssignmentServiceServer
	db       *gorm.DB
	enforcer *authz.Enforcer
}

func newTransactionAssignmentServiceServer(db *gorm.DB, enforcer *authz.Enforcer) gen.TransactionAssignmentServiceServer {
	return &transactionAssignmentServiceServer{db: db, enforcer: enforcer}
}

func (s *transactionAssignmentServiceServer) GetTransactionAssignment(ctx context.Context, req *gen.GetTransactionAssignmentRequest) (*gen.TransactionAssignment, error) {
	var n gen.TransactionAssignmentResourceName

	if err := n.UnmarshalString(req.Name); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidTransactionAssignmentName}
	}

	if err := authz.CheckOrg(ctx, s.enforcer, authz.ResourceTransactions, authz.ActionRead, authz.OrgDomain(n.Organization)); err != nil {
		return nil, authError(err)
	}

	assignmentID, err := uuid.Parse(n.Assignment)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidTransactionAssignmentName}
	}

	return db.Transact(ctx, s.db, func(tx *gorm.DB) (*gen.TransactionAssignment, error) {
		f := repository.NewFactory(tx, s.enforcer)
		repo := f.TransactionAssignment()
		accountRepo := f.Account()

		m, err := repo.GetByID(ctx, assignmentID)
		if err != nil {
			if errors.Is(err, repository.ErrTransactionAssignmentNotFound) {
				return nil, &ServerError{Err: err, Status: statusTransactionAssignmentNotFound}
			}

			return nil, &ServerError{Err: err, Status: statusFailedGetTransactionAssignment}
		}

		a, err := accountRepo.GetByID(ctx, m.AccountID)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedGetTransactionAssignment}
		}

		return TransactionAssignmentToProto(n.TransactionResourceName(), m, a, reservationNameForAssignment(ctx, tx, n.Organization, m)), nil
	})
}

func (s *transactionAssignmentServiceServer) ListTransactionAssignments(ctx context.Context, req *gen.ListTransactionAssignmentsRequest) (*gen.ListTransactionAssignmentsResponse, error) {
	var pn gen.TransactionResourceName

	if err := pn.UnmarshalString(req.Parent); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidParentTransaction}
	}

	if err := authz.CheckOrg(ctx, s.enforcer, authz.ResourceTransactions, authz.ActionRead, authz.OrgDomain(pn.Organization)); err != nil {
		return nil, authError(err)
	}

	orgID, err := uuid.Parse(pn.Organization)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidParentTransaction}
	}

	// A wildcard transaction segment ("-") means "list assignments for
	// all transactions in the organization". Otherwise, a specific transaction
	// UUID is required.
	isWildcard := pn.ContainsWildcard()

	var transID uuid.UUID
	if !isWildcard {
		transID, err = uuid.Parse(pn.Transaction)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusInvalidParentTransaction}
		}
	}

	c, err := svcfilter.ParseTransactionAssignmentFilter(req.Filter)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidFilter}
	}

	// Pre-collect all "account" resource name values from the filter
	// condition tree so we can batch-resolve them in a single query,
	// instead of fetching one-by-one inside cond.Transform.
	// Transaction resource names now use the transaction UUID directly as
	// the resource name segment, so no batch lookup is needed for those.
	var accountLookups []repository.AccountResourceNameLookup
	collectResourceNames(c, func(field, value string) {
		switch field {
		case "account":
			var rn gen.AccountResourceName
			if err := rn.UnmarshalString(value); err == nil {
				accountLookups = append(accountLookups, repository.AccountResourceNameLookup{
					OrganizationCustomID: rn.Organization,
					AccountCustomID:      rn.Account,
				})
			}
		}
	})

	return db.Transact(ctx, s.db, func(tx *gorm.DB) (*gen.ListTransactionAssignmentsResponse, error) {
		f := repository.NewFactory(tx, s.enforcer)
		repo := f.TransactionAssignment()
		accountRepo := f.Account()
		reservationRepo := f.Reservation()

		// Resolve "reservation" resource names in the filter to reservation
		// UUIDs (inside the transaction, since it requires lookups).
		c = cond.Transform(c, func(field string, value interface{}) (string, interface{}, bool) {
			if field != "reservation" {
				return field, value, true
			}
			resName, ok := value.(string)
			if !ok {
				return field, value, true
			}
			var rn gen.ReservationResourceName
			if err := rn.UnmarshalString(resName); err != nil {
				return field, value, false
			}
			res, err := reservationRepo.GetByOrgAndSegment(ctx, orgID, rn.Reservation)
			if err != nil {
				return field, value, false
			}
			return "reservation", res.ID.String(), true
		})

		// Batch-resolve account resource names -> UUID strings.
		accountUUIDByResourceName := make(map[string]string)
		if len(accountLookups) > 0 {
			accounts, err := accountRepo.BatchGetByResourceName(ctx, accountLookups)
			if err != nil {
				return nil, &ServerError{Err: err, Status: statusFailedListTransactionAssignments}
			}
			for i, l := range accountLookups {
				if accounts[i] != nil {
					rn := gen.AccountResourceName{
						Organization: l.OrganizationCustomID,
						Account:      l.AccountCustomID,
					}
					accountUUIDByResourceName[rn.String()] = accounts[i].ID.String()
				}
			}
		}

		// Transform the condition tree, replacing resource name values with
		// resolved UUIDs.
		// - account: resolved via the batch lookup above.
		// - transaction: the resource name segment is already the transaction
		//   UUID, so parse it directly and pass it through.
		c = cond.Transform(c, func(field string, value interface{}) (string, interface{}, bool) {
			switch field {
			case "account":
				accountName, ok := value.(string)
				if !ok {
					return field, value, true
				}
				uid, found := accountUUIDByResourceName[accountName]
				if !found {
					return field, value, false
				}
				return "account", uid, true
			case "transaction":
				txName, ok := value.(string)
				if !ok {
					return field, value, true
				}
				var rn gen.TransactionResourceName
				if err := rn.UnmarshalString(txName); err != nil {
					return field, value, false
				}
				if _, err := uuid.Parse(rn.Transaction); err != nil {
					return field, value, false
				}
				return "transaction", rn.Transaction, true
			default:
				return field, value, true
			}
		})

		offset, err := pagetoken.Decode(req.PageToken)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusInvalidPageToken}
		}

		pageSize := normalizePageSize(req.PageSize)

		// Parse order_by
		orderBy, err := ordering.ParseOrderBy(req)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusInvalidOrderBy}
		}

		orderExprs, _ := order.Resolve(orderBy, repository.TransactionAssignmentOrderFieldMapper)

		params := repository.ListTransactionAssignmentsParams{
			TransactionID:  transID,
			OrganizationID: orgID,
			Page:           int(offset/int64(pageSize)) + 1,
			PageSize:       pageSize,
			Cond:           c,
			OrderBy:        orderExprs,
		}

		ms, total, err := repo.List(ctx, params)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedListTransactionAssignments}
		}

		resp := &gen.ListTransactionAssignmentsResponse{TotalSize: total}

		// Batch-resolve the referenced accounts so the assignment's account
		// resource name uses the account custom ID, consistent with
		// Get/Create/UpdateTransactionAssignment.
		accountIDSet := make(map[uuid.UUID]struct{})
		for _, m := range ms {
			accountIDSet[m.AccountID] = struct{}{}
		}
		accountIDs := make([]uuid.UUID, 0, len(accountIDSet))
		for id := range accountIDSet {
			accountIDs = append(accountIDs, id)
		}
		accounts, err := accountRepo.GetByIDs(ctx, accountIDs)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedListTransactionAssignments}
		}
		accountByID := make(map[uuid.UUID]*model.Account, len(accounts))
		for _, a := range accounts {
			accountByID[a.ID] = a
		}

		for _, m := range ms {
			a, ok := accountByID[m.AccountID]
			if !ok {
				a = &model.Account{CustomID: m.AccountID.String()}
			}
			resName := reservationNameForAssignment(ctx, tx, pn.Organization, m)
			if isWildcard {
				txRN := gen.TransactionResourceName{
					Organization: pn.Organization,
					Transaction:  m.TransactionID.String(),
				}
				resp.Assignments = append(resp.Assignments, TransactionAssignmentToProto(txRN, m, a, resName))
			} else {
				resp.Assignments = append(resp.Assignments, TransactionAssignmentToProto(pn, m, a, resName))
			}
		}

		nextOffset := offset + int64(len(ms))
		if nextOffset < total {
			resp.NextPageToken = pagetoken.Encode(nextOffset)
		}

		return resp, nil
	})
}

// collectResourceNames walks a cond.Cond tree and calls fn for each FieldCond
// whose value is a string. This is used to pre-collect resource name values
// for batch resolution before cond.Transform.
func collectResourceNames(c cond.Cond, fn func(field, value string)) {
	if c == nil || c.IsEmpty() {
		return
	}
	switch cc := c.(type) {
	case cond.FieldCond:
		if s, ok := cc.Value.(string); ok {
			fn(cc.Field, s)
		}
	case cond.AndCond:
		for _, inner := range cc.Conds {
			collectResourceNames(inner, fn)
		}
	case cond.OrCond:
		for _, inner := range cc.Conds {
			collectResourceNames(inner, fn)
		}
	case cond.NotCond:
		collectResourceNames(cc.Inner, fn)
	}
}

func (s *transactionAssignmentServiceServer) CreateTransactionAssignment(ctx context.Context, req *gen.CreateTransactionAssignmentRequest) (*gen.TransactionAssignment, error) {
	var pn gen.TransactionResourceName

	if err := pn.UnmarshalString(req.Parent); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidParentTransaction}
	}

	if err := authz.CheckOrg(ctx, s.enforcer, authz.ResourceTransactions, authz.ActionCreate, authz.OrgDomain(pn.Organization)); err != nil {
		return nil, authError(err)
	}

	transID, err := uuid.Parse(pn.Transaction)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidParentTransaction}
	}

	if req.Assignment == nil {
		return nil, &ServerError{Status: statusTransactionAssignmentRequired}
	}

	var accountResourceName gen.AccountResourceName
	if err := accountResourceName.UnmarshalString(req.Assignment.Account); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidAccountID}
	}

	orgID, err := uuid.Parse(pn.Organization)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidParentTransaction}
	}

	return db.Transact(ctx, s.db, func(tx *gorm.DB) (*gen.TransactionAssignment, error) {
		f := repository.NewFactory(tx, s.enforcer)
		repo := f.TransactionAssignment()
		accountRepo := f.Account()
		organizationRepo := f.Organization()
		audits := newAuditWriter(tx)

		o, err := organizationRepo.GetByID(ctx, orgID)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusOrganizationNotFound}
		}

		a, err := accountRepo.GetByCustomID(ctx, o.ID, accountResourceName.Account)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusAccountNotFound}
		}

		reservationID := uuid.NullUUID{}
		reservationCanonicalName := ""
		if req.Assignment.Reservation != "" {
			ref, err := resolveReservationRef(ctx, tx, pn.Organization, o.ID, a.ID, req.Assignment.Reservation)
			if err != nil {
				if errors.Is(err, repository.ErrReservationNotFound) {
					return nil, &ServerError{Err: err, Status: statusReservationNotFound}
				}
				if errors.Is(err, errReservationAccountMismatch) {
					return nil, &ServerError{Err: err, Status: statusInvalidReservationReference}
				}
				return nil, &ServerError{Err: err, Status: statusInvalidReservationName}
			}
			reservationID = ref.id
			reservationCanonicalName = ref.name
		}

		m, err := repo.Create(ctx, repository.CreateTransactionAssignmentParams{
			OrganizationID: o.ID,
			TransactionID:  transID,
			AccountID:      a.ID,
			Value:          decimalProtoToApd(req.Assignment.Value),
			ReservationID:  reservationID,
		})
		if err != nil {
			if errors.Is(err, repository.ErrTransactionAssignmentAlreadyExists) {
				return nil, &ServerError{Err: err, Status: statusTransactionAssignmentAlreadyExists}
			}

			if errors.Is(err, repository.ErrTransactionNotFound) {
				return nil, &ServerError{Err: err, Status: statusTransactionNotFound}
			}

			return nil, &ServerError{Err: err, Status: statusFailedCreateTransactionAssignment}
		}

		if err := audits.Record(ctx, orgAuditSubject(
			pn.TransactionAssignmentResourceName(m.ID.String()).String(), o.ID, m.ID,
		), AuditActionCreate, nil, m); err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedRecordAudit}
		}

		return TransactionAssignmentToProto(pn, m, a, reservationCanonicalName), nil
	})
}

func (s *transactionAssignmentServiceServer) UpdateTransactionAssignment(ctx context.Context, req *gen.UpdateTransactionAssignmentRequest) (*gen.TransactionAssignment, error) {
	if req.Assignment == nil {
		return nil, &ServerError{Status: statusTransactionAssignmentRequired}
	}

	var n gen.TransactionAssignmentResourceName

	if err := n.UnmarshalString(req.Assignment.Name); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidTransactionAssignmentName}
	}

	if err := authz.CheckOrg(ctx, s.enforcer, authz.ResourceTransactions, authz.ActionUpdate, authz.OrgDomain(n.Organization)); err != nil {
		return nil, authError(err)
	}

	assignmentID, err := uuid.Parse(n.Assignment)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidTransactionAssignmentName}
	}

	return db.Transact(ctx, s.db, func(tx *gorm.DB) (*gen.TransactionAssignment, error) {
		f := repository.NewFactory(tx, s.enforcer)
		repo := f.TransactionAssignment()
		accountRepo := f.Account()
		organizationRepo := f.Organization()
		audits := newAuditWriter(tx)

		m, err := repo.GetByID(ctx, assignmentID)
		if err != nil {
			if errors.Is(err, repository.ErrTransactionAssignmentNotFound) {
				return nil, &ServerError{Err: err, Status: statusTransactionAssignmentNotFound}
			}

			return nil, &ServerError{Err: err, Status: statusFailedGetTransactionAssignment}
		}

		before := *m

		updateParams := repository.UpdateTransactionAssignmentParams{}

		// Determine which fields are in the update_mask. If no mask is provided,
		// grpc-gateway auto-generates one from the JSON body. For nested message
		// fields (e.g. the Decimal "value"), the auto-generated mask contains the
		// fully-qualified leaf path (e.g. "value.value") rather than the top-level
		// field name. We therefore treat a path as matching if it equals or is a
		// sub-path of the requested field.
		mask := req.UpdateMask
		maskContains := func(path string) bool {
			if mask == nil || len(mask.Paths) == 0 {
				return true
			}
			for _, p := range mask.Paths {
				if p == path || strings.HasPrefix(p, path+".") {
					return true
				}
			}
			return false
		}

		if maskContains("account") {
			var accountResourceName gen.AccountResourceName
			if err := accountResourceName.UnmarshalString(req.Assignment.Account); err != nil {
				return nil, &ServerError{Err: err, Status: statusInvalidAccountID}
			}

			orgID, err := uuid.Parse(n.Organization)
			if err != nil {
				return nil, &ServerError{Err: err, Status: statusInvalidParentTransaction}
			}

			o, err := organizationRepo.GetByID(ctx, orgID)
			if err != nil {
				return nil, &ServerError{Err: err, Status: statusOrganizationNotFound}
			}

			a, err := accountRepo.GetByCustomID(ctx, o.ID, accountResourceName.Account)
			if err != nil {
				return nil, &ServerError{Err: err, Status: statusAccountNotFound}
			}

			if a.IsContainer {
				return nil, &ServerError{Status: statusAccountIsContainer}
			}

			updateParams.AccountID = optional.From(a.ID)
		}

		if maskContains("value") && req.Assignment.Value != nil {
			v := decimalProtoToApd(req.Assignment.Value)
			if v.Sign() < 0 {
				return nil, &ServerError{Status: statusNegativeAssignmentValue}
			}
			updateParams.Value = optional.From(v)
		}

		if maskContains("reservation") {
			orgID, err := uuid.Parse(n.Organization)
			if err != nil {
				return nil, &ServerError{Err: err, Status: statusInvalidTransactionAssignmentName}
			}
			if req.Assignment.Reservation == "" {
				updateParams.ReservationID = optional.From(uuid.NullUUID{})
			} else {
				effectiveAccountID := m.AccountID
				if updateParams.AccountID.IsSet {
					effectiveAccountID = updateParams.AccountID.Value
				}
				ref, err := resolveReservationRef(ctx, tx, n.Organization, orgID, effectiveAccountID, req.Assignment.Reservation)
				if err != nil {
					if errors.Is(err, repository.ErrReservationNotFound) {
						return nil, &ServerError{Err: err, Status: statusReservationNotFound}
					}
					if errors.Is(err, errReservationAccountMismatch) {
						return nil, &ServerError{Err: err, Status: statusInvalidReservationReference}
					}
					return nil, &ServerError{Err: err, Status: statusInvalidReservationName}
				}
				updateParams.ReservationID = optional.From(ref.id)
			}
		}

		if err := repo.Update(ctx, m.ID, updateParams); err != nil {
			if errors.Is(err, repository.ErrTransactionAssignmentAlreadyExists) {
				return nil, &ServerError{Err: err, Status: statusTransactionAssignmentAlreadyExists}
			}

			return nil, &ServerError{Err: err, Status: statusFailedUpdateTransactionAssignment}
		}

		// Refresh the model after update.
		m, err = repo.GetByID(ctx, m.ID)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedUpdateTransactionAssignment}
		}

		a, err := accountRepo.GetByID(ctx, m.AccountID)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedUpdateTransactionAssignment}
		}

		orgID, err := uuid.Parse(n.Organization)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusInvalidTransactionAssignmentName}
		}

		if err := audits.Record(ctx, orgAuditSubject(
			n.String(), orgID, m.ID,
		), AuditActionUpdate, &before, m); err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedRecordAudit}
		}

		return TransactionAssignmentToProto(n.TransactionResourceName(), m, a, reservationNameForAssignment(ctx, tx, n.Organization, m)), nil
	})
}

func (s *transactionAssignmentServiceServer) DeleteTransactionAssignment(ctx context.Context, req *gen.DeleteTransactionAssignmentRequest) (*emptypb.Empty, error) {
	var n gen.TransactionAssignmentResourceName

	if err := n.UnmarshalString(req.Name); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidTransactionAssignmentName}
	}

	if err := authz.CheckOrg(ctx, s.enforcer, authz.ResourceTransactions, authz.ActionDelete, authz.OrgDomain(n.Organization)); err != nil {
		return nil, authError(err)
	}

	assignmentID, err := uuid.Parse(n.Assignment)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidTransactionAssignmentName}
	}

	return db.Transact(ctx, s.db, func(tx *gorm.DB) (*emptypb.Empty, error) {
		f := repository.NewFactory(tx, s.enforcer)
		repo := f.TransactionAssignment()
		audits := newAuditWriter(tx)

		m, err := repo.GetByID(ctx, assignmentID)
		if err != nil {
			if errors.Is(err, repository.ErrTransactionAssignmentNotFound) {
				return nil, &ServerError{Err: err, Status: statusTransactionAssignmentNotFound}
			}

			return nil, &ServerError{Err: err, Status: statusFailedGetTransactionAssignment}
		}

		if err := repo.Delete(ctx, assignmentID); err != nil {
			if errors.Is(err, repository.ErrTransactionAssignmentNotFound) {
				return nil, &ServerError{Err: err, Status: statusTransactionAssignmentNotFound}
			}

			return nil, &ServerError{Err: err, Status: statusFailedDeleteTransactionAssignment}
		}

		orgID, err := uuid.Parse(n.Organization)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusInvalidTransactionAssignmentName}
		}

		if err := audits.Record(ctx, orgAuditSubject(
			n.String(), orgID, m.ID,
		), AuditActionDelete, m, nil); err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedRecordAudit}
		}

		return &emptypb.Empty{}, nil
	})
}

// decimalProtoToApd converts a gen.Decimal to apd.Decimal
func decimalProtoToApd(d *gen.Decimal) apd.Decimal {
	if d == nil {
		return apd.Decimal{}
	}
	var result apd.Decimal
	result.SetString(d.Value)
	return result
}
