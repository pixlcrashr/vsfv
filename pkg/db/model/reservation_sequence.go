package model

import (
	"github.com/google/uuid"
)

// ReservationSequence allocates the per-organization, per-year counter for
// reservation names ("YYYY-XX"). The next value is incremented transactionally
// on every reservation creation; the unique index on reservations.custom_id is
// the final guard against duplicates.
type ReservationSequence struct {
	OrganizationID uuid.UUID `gorm:"type:uuid;primaryKey"`
	Year           int       `gorm:"primaryKey;autoIncrement:false"`
	NextValue      int64     `gorm:"not null;default:1"`
}

func (ReservationSequence) TableName() string { return "reservation_sequences" }
