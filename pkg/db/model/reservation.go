package model

import (
	"database/sql"
	"time"

	"github.com/cockroachdb/apd/v3"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

type Reservation struct {
	ID                 uuid.UUID   `gorm:"type:uuid;primaryKey;uniqueIndex:idx_reservations_org_id,priority:1"`
	OrganizationID     uuid.UUID   `gorm:"type:uuid;not null;uniqueIndex:idx_reservations_org_id,priority:2;uniqueIndex:idx_reservations_custom_id,priority:1"`
	CustomID           string      `gorm:"not null;uniqueIndex:idx_reservations_custom_id,priority:2"`
	BudgetID           uuid.UUID   `gorm:"type:uuid;not null"`
	BudgetRevisionID   uuid.UUID   `gorm:"type:uuid;not null;index:idx_reservations_org_revision,priority:2"`
	AccountID          uuid.UUID   `gorm:"type:uuid;not null;index:idx_reservations_org_revision,priority:3"`
	DisplayName        string      `gorm:"not null;default:''"`
	DisplayDescription string      `gorm:"not null;default:''"`
	Value              apd.Decimal `gorm:"type:decimal;not null"`
	DecayTime          sql.NullTime
	Owners             []string `gorm:"type:jsonb;serializer:json"`
	ApprovedAt         sql.NullTime
	ApprovedBy         string    `gorm:"not null;default:''"`
	ApprovedWhere      string    `gorm:"not null;default:''"`
	UpdatedAt          time.Time `gorm:"not null;default:CURRENT_TIMESTAMP"`
	CreatedAt          time.Time `gorm:"not null;default:CURRENT_TIMESTAMP"`

	// Relations
	Organization   Organization   `gorm:"foreignKey:OrganizationID"`
	Budget         Budget         `gorm:"foreignKey:BudgetID"`
	BudgetRevision BudgetRevision `gorm:"foreignKey:BudgetRevisionID"`
	Account        Account        `gorm:"foreignKey:AccountID"`
}

func (Reservation) TableName() string { return "reservations" }

func (m *Reservation) BeforeCreate(tx *gorm.DB) error {
	if m.ID == uuid.Nil {
		m.ID = uuid.New()
	}

	if m.CustomID == "" {
		m.CustomID = m.ID.String()
	}

	return nil
}

func (m *Reservation) Exists() bool {
	return m != nil && m.ID != uuid.Nil
}
