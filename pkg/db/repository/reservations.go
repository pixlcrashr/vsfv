package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/cockroachdb/apd/v3"
	"github.com/google/uuid"
	"github.com/pixlcrashr/vsfv/pkg/db/model"
	"github.com/pixlcrashr/vsfv/pkg/db/model/dao"
	"github.com/pixlcrashr/vsfv/pkg/query/cond"
	"github.com/pixlcrashr/vsfv/pkg/query/order"
	"github.com/theater-improrama/go-utils/optional"
	"gorm.io/gen/field"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

var (
	ErrReservationNotFound      = errors.New("reservation not found")
	ErrReservationAlreadyExists = errors.New("reservation already exists")
)

// ReservationOrderFieldMapper maps API order_by field names to database column names.
var ReservationOrderFieldMapper = order.FieldMapper{
	"createTime": "created_at",
	"updateTime": "updated_at",
	"value":      "value",
}

// ListReservationsParams drives the List query.
type ListReservationsParams struct {
	// BudgetRevisionID filters to a single budget revision. When uuid.Nil,
	// all revisions within OrganizationID are returned (wildcard parent).
	BudgetRevisionID uuid.UUID
	// OrganizationID filters by organization. Required when BudgetRevisionID
	// is uuid.Nil; ignored otherwise (BudgetRevisionID already implies the org).
	OrganizationID uuid.UUID
	// Cond is an optional abstract condition chain (AND/OR/NOT support).
	Cond cond.Cond
	// OrderBy specifies the sort field and direction as SQL expressions.
	OrderBy []order.Expr
	// Page number (1-indexed).
	Page int
	// PageSize caps the number of rows returned.
	PageSize int
}

// reservationColumnMapper maps filter field names to database column names.
func reservationColumnMapper(field string) (string, bool) {
	switch field {
	case "account":
		return "account_id", true
	case "revision":
		return "budget_revision_id", true
	default:
		return "", false
	}
}

type ReservationRepository struct {
	db *gorm.DB
	q  *dao.Query
}

func NewReservationRepository(db *gorm.DB) *ReservationRepository {
	return &ReservationRepository{db: db, q: dao.Use(db)}
}

func (r *ReservationRepository) List(ctx context.Context, params ListReservationsParams) ([]*model.Reservation, int64, error) {
	if params.PageSize <= 0 {
		params.PageSize = 20
	}
	if params.Page <= 0 {
		params.Page = 1
	}

	db := r.db.WithContext(ctx).Table("reservations")

	if params.BudgetRevisionID != uuid.Nil {
		db = db.Where("budget_revision_id = ?", params.BudgetRevisionID)
	} else if params.OrganizationID != uuid.Nil {
		db = db.Where("organization_id = ?", params.OrganizationID)
	} else {
		return nil, 0, fmt.Errorf("list reservations: either BudgetRevisionID or OrganizationID must be set")
	}

	// Apply abstract condition chain
	db = cond.Apply(db, params.Cond, reservationColumnMapper)

	var total int64
	if err := db.Count(&total).Error; err != nil {
		return nil, 0, fmt.Errorf("count reservations budget_revision_id=%s: %w", params.BudgetRevisionID, err)
	}

	if len(params.OrderBy) > 0 {
		for _, expr := range params.OrderBy {
			db = db.Order(expr.String())
		}
	} else {
		db = db.Order("created_at DESC")
	}

	offset := (params.Page - 1) * params.PageSize
	if offset > 0 {
		db = db.Offset(offset)
	}
	db = db.Limit(params.PageSize)

	var ms []*model.Reservation
	if err := db.Find(&ms).Error; err != nil {
		return nil, 0, fmt.Errorf("list reservations budget_revision_id=%s: %w", params.BudgetRevisionID, err)
	}

	return ms, total, nil
}

func (r *ReservationRepository) GetByID(ctx context.Context, id uuid.UUID) (*model.Reservation, error) {
	m, err := r.q.Reservation.WithContext(ctx).Where(r.q.Reservation.ID.Eq(id)).First()
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, errors.Join(ErrReservationNotFound, fmt.Errorf("id=%s: %w", id, err))
		}
		return nil, fmt.Errorf("get reservation id=%s: %w", id, err)
	}
	return m, nil
}

// GetByCustomID returns the reservation with the given custom ID within the
// organization.
func (r *ReservationRepository) GetByCustomID(ctx context.Context, orgID uuid.UUID, customID string) (*model.Reservation, error) {
	m, err := r.q.Reservation.WithContext(ctx).
		Where(r.q.Reservation.OrganizationID.Eq(orgID)).
		Where(r.q.Reservation.CustomID.Eq(customID)).
		First()
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, errors.Join(ErrReservationNotFound, fmt.Errorf("organization_id=%s custom_id=%s: %w", orgID, customID, err))
		}
		return nil, fmt.Errorf("get reservation custom_id=%s: %w", customID, err)
	}
	return m, nil
}

// GetByOrgAndSegment resolves a resource name segment that is either the
// reservation UUID or its "YYYY-XX" custom ID.
func (r *ReservationRepository) GetByOrgAndSegment(ctx context.Context, orgID uuid.UUID, segment string) (*model.Reservation, error) {
	if id, err := uuid.Parse(segment); err == nil {
		m, errByID := r.GetByID(ctx, id)
		if errByID == nil {
			return m, nil
		}
	}
	return r.GetByCustomID(ctx, orgID, segment)
}

// CreateReservationParams holds the fields required to create a reservation.
// The "YYYY-XX" custom ID is always allocated by the repository.
type CreateReservationParams struct {
	OrganizationID     uuid.UUID
	BudgetID           uuid.UUID
	BudgetRevisionID   uuid.UUID
	AccountID          uuid.UUID
	DisplayName        string
	DisplayDescription string
	Value              apd.Decimal
	DecayTime          *time.Time
	Owners             []string
	ApprovedAt         *time.Time
	ApprovedBy         string
	ApprovedWhere      string
}

// Create inserts a new reservation with a server-allocated "YYYY-XX" name:
// YYYY is the creation year, XX a per-organization, per-year counter backed
// by the reservation_sequences table. Concurrent creates that draw the same
// counter value are serialised by the unique index on custom_id and retried
// with the next value.
func (r *ReservationRepository) Create(ctx context.Context, params CreateReservationParams) (*model.Reservation, error) {
	revCount, err := r.q.BudgetRevision.WithContext(ctx).Where(r.q.BudgetRevision.ID.Eq(params.BudgetRevisionID)).Count()
	if err != nil {
		return nil, fmt.Errorf("create reservation: check budget revision id=%s: %w", params.BudgetRevisionID, err)
	}
	if revCount == 0 {
		return nil, errors.Join(ErrBudgetRevisionNotFound, fmt.Errorf("budget_revision_id=%s: %w", params.BudgetRevisionID, gorm.ErrRecordNotFound))
	}

	m := &model.Reservation{
		OrganizationID:     params.OrganizationID,
		BudgetID:           params.BudgetID,
		BudgetRevisionID:   params.BudgetRevisionID,
		AccountID:          params.AccountID,
		DisplayName:        params.DisplayName,
		DisplayDescription: params.DisplayDescription,
		Value:              params.Value,
		Owners:             params.Owners,
		ApprovedBy:         params.ApprovedBy,
		ApprovedWhere:      params.ApprovedWhere,
	}
	if params.DecayTime != nil {
		m.DecayTime = sql.NullTime{Time: *params.DecayTime, Valid: true}
	}
	if params.ApprovedAt != nil {
		m.ApprovedAt = sql.NullTime{Time: *params.ApprovedAt, Valid: true}
	}

	const maxAttempts = 5
	for attempt := 0; ; attempt++ {
		year := time.Now().Year()
		next, err := r.nextSequenceValue(ctx, params.OrganizationID, year)
		if err != nil {
			return nil, fmt.Errorf("create reservation: allocate name: %w", err)
		}
		m.CustomID = fmt.Sprintf("%d-%02d", year, next)

		err = r.q.Reservation.WithContext(ctx).Create(m)
		if err == nil {
			return m, nil
		}
		if errors.Is(err, gorm.ErrDuplicatedKey) && attempt < maxAttempts-1 {
			continue
		}
		if errors.Is(err, gorm.ErrDuplicatedKey) {
			return nil, errors.Join(ErrReservationAlreadyExists, fmt.Errorf("organization_id=%s custom_id=%s: %w", params.OrganizationID, m.CustomID, err))
		}
		return nil, fmt.Errorf("create reservation custom_id=%s: %w", m.CustomID, err)
	}
}

// nextSequenceValue returns the next counter value for the organization and
// year, advancing the stored sequence. The increment is relative
// (next_value = next_value + 1) so the sequence stays correct even when two
// concurrent transactions draw the same value; the duplicate then loses the
// custom_id race and Create retries with the following value.
func (r *ReservationRepository) nextSequenceValue(ctx context.Context, orgID uuid.UUID, year int) (int64, error) {
	seq, err := r.q.ReservationSequence.WithContext(ctx).
		Where(r.q.ReservationSequence.OrganizationID.Eq(orgID)).
		Where(r.q.ReservationSequence.Year.Eq(year)).
		First()
	if err == nil {
		// Advance the stored counter; the drawn value is this create's XX.
		if _, err := r.q.ReservationSequence.WithContext(ctx).
			Where(r.q.ReservationSequence.OrganizationID.Eq(orgID)).
			Where(r.q.ReservationSequence.Year.Eq(year)).
			UpdateSimple(r.q.ReservationSequence.NextValue.Add(1)); err != nil {
			return 0, fmt.Errorf("advance sequence organization_id=%s year=%d: %w", orgID, year, err)
		}
		return seq.NextValue, nil
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return 0, fmt.Errorf("read sequence organization_id=%s year=%d: %w", orgID, year, err)
	}

	// First reservation of this organization and year: insert the row with a
	// drawn value of 1. OnConflict DoNothing keeps concurrent first-creates
	// from failing; the loser re-reads the row inserted by the winner.
	if err := r.db.WithContext(ctx).Clauses(clause.OnConflict{DoNothing: true}).Create(&model.ReservationSequence{
		OrganizationID: orgID,
		Year:           year,
		NextValue:      1,
	}).Error; err != nil {
		return 0, fmt.Errorf("insert sequence organization_id=%s year=%d: %w", orgID, year, err)
	}
	seq, err = r.q.ReservationSequence.WithContext(ctx).
		Where(r.q.ReservationSequence.OrganizationID.Eq(orgID)).
		Where(r.q.ReservationSequence.Year.Eq(year)).
		First()
	if err != nil {
		return 0, fmt.Errorf("re-read sequence organization_id=%s year=%d: %w", orgID, year, err)
	}
	// The row may have been inserted by a concurrent create that already drew
	// 1; this create must draw the stored value and advance past it.
	drawn := seq.NextValue
	if _, err := r.q.ReservationSequence.WithContext(ctx).
		Where(r.q.ReservationSequence.OrganizationID.Eq(orgID)).
		Where(r.q.ReservationSequence.Year.Eq(year)).
		UpdateSimple(r.q.ReservationSequence.NextValue.Add(1)); err != nil {
		return 0, fmt.Errorf("advance sequence organization_id=%s year=%d: %w", orgID, year, err)
	}
	return drawn, nil
}

// UpdateReservationParams holds the fields that can be updated for a reservation.
type UpdateReservationParams struct {
	DisplayName        optional.Optional[string]
	DisplayDescription optional.Optional[string]
	Value              optional.Optional[apd.Decimal]
	DecayTime          optional.Optional[*time.Time]
	Owners             optional.Optional[[]string]
	ApprovedAt         optional.Optional[*time.Time]
	ApprovedBy         optional.Optional[string]
	ApprovedWhere      optional.Optional[string]
}

// Update updates fields of an existing reservation.
func (r *ReservationRepository) Update(ctx context.Context, id uuid.UUID, params UpdateReservationParams) error {
	var cols []field.AssignExpr

	if params.DisplayName.IsSet {
		cols = append(cols, r.q.Reservation.DisplayName.Value(params.DisplayName.Value))
	}

	if params.DisplayDescription.IsSet {
		cols = append(cols, r.q.Reservation.DisplayDescription.Value(params.DisplayDescription.Value))
	}

	if params.Value.IsSet {
		cols = append(cols, r.q.Reservation.Value.Value(params.Value.Value))
	}

	if params.DecayTime.IsSet {
		if params.DecayTime.Value == nil {
			cols = append(cols, r.q.Reservation.DecayTime.Value(sql.NullTime{}))
		} else {
			cols = append(cols, r.q.Reservation.DecayTime.Value(sql.NullTime{Time: *params.DecayTime.Value, Valid: true}))
		}
	}

	if params.ApprovedAt.IsSet {
		if params.ApprovedAt.Value == nil {
			cols = append(cols, r.q.Reservation.ApprovedAt.Value(sql.NullTime{}))
		} else {
			cols = append(cols, r.q.Reservation.ApprovedAt.Value(sql.NullTime{Time: *params.ApprovedAt.Value, Valid: true}))
		}
	}

	if params.ApprovedBy.IsSet {
		cols = append(cols, r.q.Reservation.ApprovedBy.Value(params.ApprovedBy.Value))
	}

	if params.ApprovedWhere.IsSet {
		cols = append(cols, r.q.Reservation.ApprovedWhere.Value(params.ApprovedWhere.Value))
	}

	if len(cols) > 0 {
		if _, err := r.q.Reservation.WithContext(ctx).Where(r.q.Reservation.ID.Eq(id)).UpdateSimple(cols...); err != nil {
			return fmt.Errorf("update reservation id=%s: %w", id, err)
		}
	}

	// Owners is a JSON-serialized column; it is written through a plain map
	// update so GORM applies the serializer.
	if params.Owners.IsSet {
		if err := r.db.WithContext(ctx).Model(&model.Reservation{}).Where("id = ?", id).Update("owners", params.Owners.Value).Error; err != nil {
			return fmt.Errorf("update reservation id=%s owners: %w", id, err)
		}
	}

	return nil
}

func (r *ReservationRepository) Delete(ctx context.Context, id uuid.UUID) error {
	result, err := r.q.Reservation.WithContext(ctx).Where(r.q.Reservation.ID.Eq(id)).Delete()
	if err != nil {
		return fmt.Errorf("delete reservation id=%s: %w", id, err)
	}
	if result.RowsAffected == 0 {
		return errors.Join(ErrReservationNotFound, fmt.Errorf("id=%s: %w", id, gorm.ErrRecordNotFound))
	}
	return nil
}
