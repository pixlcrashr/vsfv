package model

import (
	"time"

	"github.com/cockroachdb/apd/v3"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

type TransactionAssignment struct {
	ID             uuid.UUID     `gorm:"type:uuid;primaryKey;uniqueIndex:idx_transaction_assignments_org_id,priority:1"`
	OrganizationID uuid.UUID     `gorm:"type:uuid;not null;uniqueIndex:idx_transaction_assignments_org_id,priority:2"`
	TransactionID  uuid.UUID     `gorm:"type:uuid;not null;uniqueIndex:idx_transaction_assignments_transaction_account,priority:1"`
	AccountID      uuid.UUID     `gorm:"type:uuid;not null;uniqueIndex:idx_transaction_assignments_transaction_account,priority:2"`
	Value          apd.Decimal   `gorm:"type:decimal;not null"`
	ReservationID  uuid.NullUUID `gorm:"type:uuid"`
	UpdatedAt      time.Time     `gorm:"not null;default:CURRENT_TIMESTAMP"`
	CreatedAt      time.Time     `gorm:"not null;default:CURRENT_TIMESTAMP"`

	// Relations
	Organization Organization `gorm:"foreignKey:OrganizationID"`
	Transaction  Transaction_ `gorm:"foreignKey:TransactionID"`
	Account      Account      `gorm:"foreignKey:AccountID"`
	Reservation  Reservation  `gorm:"foreignKey:ReservationID;constraint:OnDelete:SET NULL"`
}

func (TransactionAssignment) TableName() string { return "transaction_assignments" }

func (m *TransactionAssignment) BeforeCreate(tx *gorm.DB) error {
	if m.ID == uuid.Nil {
		m.ID = uuid.New()
	}

	return nil
}

func (m *TransactionAssignment) Exists() bool {
	return m != nil && m.ID != uuid.Nil
}
