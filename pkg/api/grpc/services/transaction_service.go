package services

import (
	"context"
	"errors"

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
	statusTransactionRequired               = status.New(codes.InvalidArgument, "transaction is required")
	statusInvalidTransactionName            = status.New(codes.InvalidArgument, "invalid transaction name")
	statusInvalidCreditTransactionAccountID = status.New(codes.InvalidArgument, "invalid credit_transaction_account_id")
	statusInvalidDebitTransactionAccountID  = status.New(codes.InvalidArgument, "invalid debit_transaction_account_id")
	statusTransactionDescriptionImmutable   = status.New(codes.InvalidArgument, "transaction description cannot be updated")
	statusTransactionAlreadyExists          = status.New(codes.AlreadyExists, "transaction with this ID already exists")
	statusFailedGetTransaction              = status.New(codes.Internal, "failed to get transaction")
	statusFailedListTransactions            = status.New(codes.Internal, "failed to list transactions")
	statusFailedCreateTransaction           = status.New(codes.Internal, "failed to create transaction")
	statusFailedUpdateTransaction           = status.New(codes.Internal, "failed to update transaction")
	statusFailedDeleteTransaction           = status.New(codes.Internal, "failed to delete transaction")
)

type transactionServiceServer struct {
	gen.UnimplementedTransactionServiceServer
	db       *gorm.DB
	enforcer *authz.Enforcer
}

func newTransactionServiceServer(db *gorm.DB, enforcer *authz.Enforcer) gen.TransactionServiceServer {
	return &transactionServiceServer{db: db, enforcer: enforcer}
}

func (s *transactionServiceServer) GetTransaction(ctx context.Context, req *gen.GetTransactionRequest) (*gen.Transaction, error) {
	var n gen.TransactionResourceName

	if err := n.UnmarshalString(req.Name); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidTransactionName}
	}

	if err := authz.CheckOrg(ctx, s.enforcer, authz.ResourceTransactions, authz.ActionRead, authz.OrgDomain(n.Organization)); err != nil {
		return nil, authError(err)
	}

	id, err := uuid.Parse(n.Transaction)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidTransactionName}
	}

	return db.Transact(ctx, s.db, func(tx *gorm.DB) (*gen.Transaction, error) {
		f := repository.NewFactory(tx, s.enforcer)
		repo := f.Transaction()
		ledgerAccountRepo := f.LedgerAccount()

		m, err := repo.GetByID(ctx, id)
		if err != nil {
			if errors.Is(err, repository.ErrTransactionNotFound) {
				return nil, &ServerError{Err: err, Status: statusTransactionNotFound}
			}

			return nil, &ServerError{Err: err, Status: statusFailedGetTransaction}
		}

		creditLA, err := ledgerAccountRepo.GetByID(ctx, m.CreditLedgerAccountID)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedGetTransaction}
		}

		debitLA, err := ledgerAccountRepo.GetByID(ctx, m.DebitLedgerAccountID)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedGetTransaction}
		}

		return TransactionToProto(n.OrganizationResourceName(), m, creditLA, debitLA, reservationNameForTransaction(ctx, tx, n.Organization, m)), nil
	})
}

func (s *transactionServiceServer) ListTransactions(ctx context.Context, req *gen.ListTransactionsRequest) (*gen.ListTransactionsResponse, error) {
	var pn gen.OrganizationResourceName

	if err := pn.UnmarshalString(req.Parent); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidParent}
	}

	if err := authz.CheckOrg(ctx, s.enforcer, authz.ResourceTransactions, authz.ActionRead, authz.OrgDomain(pn.Organization)); err != nil {
		return nil, authError(err)
	}

	c, err := svcfilter.ParseTransactionFilter(req.Filter)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidFilter}
	}

	// Resolve "credit_ledger_account" and "debit_ledger_account" resource names in the filter
	// to ledger account UUIDs. The filter fields are resource_references, but the DB columns
	// are "credit_ledger_account_id" and "debit_ledger_account_id" (UUIDs).
	orgID, err := uuid.Parse(pn.Organization)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidParent}
	}

	return db.Transact(ctx, s.db, func(tx *gorm.DB) (*gen.ListTransactionsResponse, error) {
		f := repository.NewFactory(tx, s.enforcer)
		repo := f.Transaction()
		ledgerAccountRepo := f.LedgerAccount()

		c = cond.Transform(c, func(field string, value interface{}) (string, interface{}, bool) {
			if field != "credit_ledger_account" && field != "debit_ledger_account" {
				return field, value, true
			}
			laName, ok := value.(string)
			if !ok {
				return field, value, true
			}
			var laRN gen.LedgerAccountResourceName
			if err := laRN.UnmarshalString(laName); err != nil {
				return field, value, false
			}
			la, err := ledgerAccountRepo.GetByCustomID(ctx, orgID, laRN.LedgerAccount)
			if err != nil {
				return field, value, false
			}
			return field, la.ID.String(), true
		})

		// Extract assignment_status from the cond chain; it is a derived field
		// handled separately by the repository via a subquery.
		var assignmentStatus string
		c = cond.Transform(c, func(field string, value interface{}) (string, interface{}, bool) {
			if field == "assignment_status" {
				if s, ok := value.(string); ok {
					assignmentStatus = s
				}
				return field, value, false
			}
			return field, value, true
		})

		pageSize := normalizePageSize(req.PageSize)

		orderBy, err := ordering.ParseOrderBy(req)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusInvalidOrderBy}
		}

		orderExprs, _ := order.Resolve(orderBy, repository.TransactionOrderFieldMapper)

		offset, err := pagetoken.Decode(req.PageToken)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusInvalidPageToken}
		}

		params := repository.ListTransactionsParams{
			PageSize:         pageSize,
			Offset:           int(offset),
			Cond:             c,
			OrderBy:          orderExprs,
			AssignmentStatus: assignmentStatus,
		}

		ms, err := repo.List(ctx, params)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedListTransactions}
		}

		total, err := repo.Count(ctx, params)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedListTransactions}
		}

		resp := &gen.ListTransactionsResponse{TotalSize: total}
		for _, m := range ms {
			creditLA, err := ledgerAccountRepo.GetByID(ctx, m.CreditLedgerAccountID)
			if err != nil {
				return nil, &ServerError{Err: err, Status: statusFailedListTransactions}
			}

			debitLA, err := ledgerAccountRepo.GetByID(ctx, m.DebitLedgerAccountID)
			if err != nil {
				return nil, &ServerError{Err: err, Status: statusFailedListTransactions}
			}

			resp.Transactions = append(resp.Transactions, TransactionToProto(pn, m, creditLA, debitLA, reservationNameForTransaction(ctx, tx, pn.Organization, m)))
		}

		if len(ms) == pageSize {
			resp.NextPageToken = pagetoken.Encode(offset + int64(len(ms)))
		}

		return resp, nil
	})
}

// resolveTransactionReservation resolves a reservation resource name from a
// transaction request into its ID. The reservation must belong to the given
// organization; unlike assignment references, the reservation's account is
// not checked (a transaction is only tracked against the reservation).
func resolveTransactionReservation(ctx context.Context, tx *gorm.DB, orgCustomID string, orgID uuid.UUID, reservationName string) (uuid.NullUUID, string, error) {
	var rn gen.ReservationResourceName
	if err := rn.UnmarshalString(reservationName); err != nil {
		return uuid.NullUUID{}, "", err
	}
	if rn.Organization != orgCustomID {
		return uuid.NullUUID{}, "", gorm.ErrRecordNotFound
	}
	f := repository.NewFactory(tx, nil)
	res, err := f.Reservation().GetByOrgAndSegment(ctx, orgID, rn.Reservation)
	if err != nil {
		return uuid.NullUUID{}, "", err
	}
	name := gen.ReservationResourceName{
		Organization: orgCustomID,
		Reservation:  res.CustomID,
	}.String()
	return uuid.NullUUID{UUID: res.ID, Valid: true}, name, nil
}

// reservationNameForTransaction resolves the canonical resource name of the
// reservation referenced by m for mapper output; empty when unset or no
// longer resolvable.
func reservationNameForTransaction(ctx context.Context, tx *gorm.DB, orgCustomID string, m *model.Transaction_) string {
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

func (s *transactionServiceServer) CreateTransaction(ctx context.Context, req *gen.CreateTransactionRequest) (*gen.Transaction, error) {
	if req.Transaction == nil {
		return nil, &ServerError{Status: statusTransactionRequired}
	}

	var n gen.OrganizationResourceName

	if err := n.UnmarshalString(req.Parent); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidParent}
	}

	if err := authz.CheckOrg(ctx, s.enforcer, authz.ResourceTransactions, authz.ActionCreate, authz.OrgDomain(n.Organization)); err != nil {
		return nil, authError(err)
	}

	orgID, err := uuid.Parse(n.Organization)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidParent}
	}

	t := req.Transaction

	var creditResourceName gen.LedgerAccountResourceName
	if err := creditResourceName.UnmarshalString(t.CreditLedgerAccount); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidCreditLedgerAccountID}
	}
	creditID, err := uuid.Parse(creditResourceName.LedgerAccount)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidCreditLedgerAccountID}
	}

	var debitResourceName gen.LedgerAccountResourceName
	if err := debitResourceName.UnmarshalString(t.DebitLedgerAccount); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidDebitLedgerAccountID}
	}
	debitID, err := uuid.Parse(debitResourceName.LedgerAccount)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidDebitLedgerAccountID}
	}

	params := repository.CreateTransactionParams{
		OrganizationID:        orgID,
		CreditLedgerAccountID: creditID,
		DebitLedgerAccountID:  debitID,
		Description:           t.Description,
		Reference:             t.Reference,
	}
	if t.BookedAt != nil {
		params.BookedAt = t.BookedAt.AsTime()
	}

	if t.DocumentDate != nil {
		params.DocumentDate = t.DocumentDate.AsTime()
	}

	return db.Transact(ctx, s.db, func(tx *gorm.DB) (*gen.Transaction, error) {
		f := repository.NewFactory(tx, s.enforcer)
		repo := f.Transaction()
		ledgerAccountRepo := f.LedgerAccount()
		audits := newAuditWriter(tx)

		if t.Reservation != "" {
			id, _, err := resolveTransactionReservation(ctx, tx, n.Organization, orgID, t.Reservation)
			if err != nil {
				if errors.Is(err, repository.ErrReservationNotFound) {
					return nil, &ServerError{Err: err, Status: statusReservationNotFound}
				}
				return nil, &ServerError{Err: err, Status: statusInvalidReservationName}
			}
			params.ReservationID = id
		}

		m, err := repo.Create(ctx, params)
		if err != nil {
			if errors.Is(err, repository.ErrTransactionAlreadyExists) {
				return nil, &ServerError{Err: err, Status: statusTransactionAlreadyExists}
			}

			if errors.Is(err, repository.ErrLedgerAccountNotFound) {
				return nil, &ServerError{Err: err, Status: statusLedgerAccountNotFound}
			}

			return nil, &ServerError{Err: err, Status: statusFailedCreateTransaction}
		}

		creditLA, err := ledgerAccountRepo.GetByID(ctx, m.CreditLedgerAccountID)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedCreateTransaction}
		}

		debitLA, err := ledgerAccountRepo.GetByID(ctx, m.DebitLedgerAccountID)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedCreateTransaction}
		}

		if err := audits.Record(ctx, orgAuditSubject(
			n.TransactionResourceName(m.ID.String()).String(), orgID, m.ID,
		), AuditActionCreate, nil, m); err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedRecordAudit}
		}

		return TransactionToProto(n, m, creditLA, debitLA, reservationNameForTransaction(ctx, tx, n.Organization, m)), nil
	})
}

func (s *transactionServiceServer) UpdateTransaction(ctx context.Context, req *gen.UpdateTransactionRequest) (*gen.Transaction, error) {
	if req.Transaction == nil {
		return nil, &ServerError{Status: statusTransactionRequired}
	}

	var n gen.TransactionResourceName

	if err := n.UnmarshalString(req.Transaction.Name); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidTransactionName}
	}

	if err := authz.CheckOrg(ctx, s.enforcer, authz.ResourceTransactions, authz.ActionUpdate, authz.OrgDomain(n.Organization)); err != nil {
		return nil, authError(err)
	}

	// The description is immutable after creation: reject update masks that
	// target it explicitly instead of silently ignoring it.
	for _, path := range req.GetUpdateMask().GetPaths() {
		if path == "description" {
			return nil, &ServerError{Status: statusTransactionDescriptionImmutable}
		}
	}

	id, err := uuid.Parse(n.Transaction)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidTransactionName}
	}

	return db.Transact(ctx, s.db, func(tx *gorm.DB) (*gen.Transaction, error) {
		f := repository.NewFactory(tx, s.enforcer)
		repo := f.Transaction()
		ledgerAccountRepo := f.LedgerAccount()
		audits := newAuditWriter(tx)

		m, err := repo.GetByID(ctx, id)
		if err != nil {
			if errors.Is(err, repository.ErrTransactionNotFound) {
				return nil, &ServerError{Err: err, Status: statusTransactionNotFound}
			}

			return nil, &ServerError{Err: err, Status: statusFailedGetTransaction}
		}

		before := *m

		t := req.Transaction
		// Description is deliberately not updatable (immutable after creation).
		updateParams := repository.UpdateTransactionParams{
			Reference: optional.From(t.Reference),
		}

		if t.BookedAt != nil {
			updateParams.BookedAt = optional.From(t.BookedAt.AsTime())
		}

		if t.DocumentDate != nil {
			updateParams.DocumentDate = optional.From(t.DocumentDate.AsTime())
		}

		// The reservation is only touched when the update names it: the
		// gateway derives the update mask from the JSON body keys, so bodies
		// without the field leave the stored reference alone.
		mask := req.GetUpdateMask().GetPaths()
		maskHas := func(path string) bool {
			if len(mask) == 0 {
				return true
			}
			for _, p := range mask {
				if p == path {
					return true
				}
			}
			return false
		}
		if maskHas("reservation") {
			orgID, err := uuid.Parse(n.Organization)
			if err != nil {
				return nil, &ServerError{Err: err, Status: statusInvalidTransactionName}
			}
			if t.Reservation == "" {
				updateParams.ReservationID = optional.From(uuid.NullUUID{})
			} else {
				id, _, err := resolveTransactionReservation(ctx, tx, n.Organization, orgID, t.Reservation)
				if err != nil {
					if errors.Is(err, repository.ErrReservationNotFound) {
						return nil, &ServerError{Err: err, Status: statusReservationNotFound}
					}
					return nil, &ServerError{Err: err, Status: statusInvalidReservationName}
				}
				updateParams.ReservationID = optional.From(id)
			}
		}

		if err := repo.Update(ctx, m.ID, updateParams); err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedUpdateTransaction}
		}

		// Refresh the model after update
		m, err = repo.GetByID(ctx, m.ID)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedUpdateTransaction}
		}

		orgID, err := uuid.Parse(n.Organization)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusInvalidTransactionName}
		}

		if err := audits.Record(ctx, orgAuditSubject(
			n.String(), orgID, m.ID,
		), AuditActionUpdate, &before, m); err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedRecordAudit}
		}

		creditLA, err := ledgerAccountRepo.GetByID(ctx, m.CreditLedgerAccountID)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedUpdateTransaction}
		}

		debitLA, err := ledgerAccountRepo.GetByID(ctx, m.DebitLedgerAccountID)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedUpdateTransaction}
		}

		return TransactionToProto(n.OrganizationResourceName(), m, creditLA, debitLA, reservationNameForTransaction(ctx, tx, n.Organization, m)), nil
	})
}

func (s *transactionServiceServer) DeleteTransaction(ctx context.Context, req *gen.DeleteTransactionRequest) (*emptypb.Empty, error) {
	var n gen.TransactionResourceName

	if err := n.UnmarshalString(req.Name); err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidTransactionName}
	}

	if err := authz.CheckOrg(ctx, s.enforcer, authz.ResourceTransactions, authz.ActionDelete, authz.OrgDomain(n.Organization)); err != nil {
		return nil, authError(err)
	}

	id, err := uuid.Parse(n.Transaction)
	if err != nil {
		return nil, &ServerError{Err: err, Status: statusInvalidTransactionName}
	}

	return db.Transact(ctx, s.db, func(tx *gorm.DB) (*emptypb.Empty, error) {
		f := repository.NewFactory(tx, s.enforcer)
		repo := f.Transaction()
		audits := newAuditWriter(tx)

		m, err := repo.GetByID(ctx, id)
		if err != nil {
			if errors.Is(err, repository.ErrTransactionNotFound) {
				return nil, &ServerError{Err: err, Status: statusTransactionNotFound}
			}

			return nil, &ServerError{Err: err, Status: statusFailedGetTransaction}
		}

		if err := repo.Delete(ctx, id); err != nil {
			if errors.Is(err, repository.ErrTransactionNotFound) {
				return nil, &ServerError{Err: err, Status: statusTransactionNotFound}
			}

			return nil, &ServerError{Err: err, Status: statusFailedDeleteTransaction}
		}

		orgID, err := uuid.Parse(n.Organization)
		if err != nil {
			return nil, &ServerError{Err: err, Status: statusInvalidTransactionName}
		}

		if err := audits.Record(ctx, orgAuditSubject(
			n.String(), orgID, m.ID,
		), AuditActionDelete, m, nil); err != nil {
			return nil, &ServerError{Err: err, Status: statusFailedRecordAudit}
		}

		return &emptypb.Empty{}, nil
	})
}
