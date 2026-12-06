package journalimport

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"os"
	"testing"
	"time"

	"github.com/cockroachdb/apd/v3"
	"github.com/danielgtaylor/huma/v2/humatest"
	"github.com/google/uuid"
	"github.com/ory/fosite"
	"github.com/stretchr/testify/require"
	"golang.org/x/text/encoding/charmap"

	"github.com/pixlcrashr/vsfv/pkg/api/humax"
	"github.com/pixlcrashr/vsfv/pkg/auth"
	"github.com/pixlcrashr/vsfv/pkg/authz"
	"github.com/pixlcrashr/vsfv/pkg/db"
	"github.com/pixlcrashr/vsfv/pkg/db/model"
	"github.com/pixlcrashr/vsfv/pkg/db/repository"
	"gorm.io/gorm"
)

// stubOAuth2 satisfies the auth plumbing with a fixed subject so the endpoint
// chain can be exercised without a running OAuth2 server. Every presented
// token authenticates as subject.
type stubOAuth2 struct {
	fosite.OAuth2Provider

	subject uuid.UUID
}

func (s *stubOAuth2) IntrospectToken(ctx context.Context, token string, tokenUse fosite.TokenType, session fosite.Session, scopes ...string) (fosite.TokenUse, fosite.AccessRequester, error) {
	if token == "" {
		return "", nil, fosite.ErrInactiveToken
	}
	session = auth.NewSession(&model.User{ID: s.subject})
	ar := fosite.NewAccessRequest(session)
	for _, scope := range authz.AllAPIScopes {
		ar.GrantScope(scope)
	}
	return fosite.AccessToken, ar, nil
}

// fixture bundles the seeded test environment for one test case.
type fixture struct {
	gormDB   *gorm.DB
	enforcer *authz.Enforcer
	org      *model.Organization
	userID   uuid.UUID
	auth     string // Authorization header value
}

// setup seeds a throwaway SQLite database with a system user (all
// permissions), an organization, and registers the routes on a humatest API.
func setup(t *testing.T) (*fixture, humatest.TestAPI) {
	t.Helper()

	f, err := os.CreateTemp("", "vsfv-journalimport-*.sqlite")
	require.NoError(t, err)
	require.NoError(t, f.Close())
	t.Cleanup(func() { _ = os.Remove(f.Name()) })

	gormDB, err := db.ConnectSilent("sqlite://" + f.Name())
	require.NoError(t, err)
	sqlDB, err := gormDB.DB()
	require.NoError(t, err)
	t.Cleanup(func() { _ = sqlDB.Close() })
	require.NoError(t, db.Run(sqlDB))

	enforcer, err := authz.NewEnforcer(gormDB)
	require.NoError(t, err)
	require.NoError(t, authz.SeedSystemGroup(context.Background(), gormDB, enforcer))

	userID := uuid.New()
	var systemGroup model.UserGroup
	require.NoError(t, gormDB.Where("custom_id = ?", authz.SystemGroupCustomID).First(&systemGroup).Error)
	_, err = enforcer.AddGlobalGroupingPolicy(userID.String(), systemGroup.ID.String())
	require.NoError(t, err)

	org := &model.Organization{CustomID: "import-org", DisplayName: "Import Org"}
	require.NoError(t, gormDB.Create(org).Error)

	_, api := humatest.New(t)
	RegisterRoutes(api, gormDB, &Deps{
		Auth: &humax.AuthDeps{
			OAuth2:         &stubOAuth2{subject: userID},
			SessionFactory: func() fosite.Session { return auth.NewSession(nil) },
		},
		Enforcer: enforcer,
	})

	return &fixture{
		gormDB:   gormDB,
		enforcer: enforcer,
		org:      org,
		userID:   userID,
		auth:     "Bearer stub-token",
	}, api
}

// postPreview uploads a CSV as the given type and returns the response.
func postPreview(t *testing.T, api humatest.TestAPI, base string, auth string, importType string, csv string) *httptest.ResponseRecorder {
	var body bytes.Buffer
	w := multipart.NewWriter(&body)
	require.NoError(t, w.WriteField("type", importType))
	partHeader := textproto.MIMEHeader{}
	partHeader.Set("Content-Disposition", fmt.Sprintf(`form-data; name="file"; filename="%s.csv"`, importType))
	partHeader.Set("Content-Type", "text/csv")
	fh, err := w.CreatePart(partHeader)
	require.NoError(t, err)
	encoded, err := charmap.Windows1252.NewEncoder().Bytes([]byte(csv))
	require.NoError(t, err)
	_, err = fh.Write(encoded)
	require.NoError(t, err)
	require.NoError(t, w.Close())

	return api.Post(base+"/transactions:preview-import", bytes.NewReader(body.Bytes()),
		"Content-Type: "+w.FormDataContentType(),
		"Authorization: "+auth)
}

// lexwareUpload mirrors the parser fixture, reduced to two distinct rows.
const lexwareUpload = "Belegdatum;Buchungsdatum;Belegnummernkreis;Belegnummer;Buchungstext;Sollkonto;Habenkonto;Buchungsbetrag\n" +
	"15.01.2024;15.01.2024;;RE-42;Spende Müller;10000;7000;1.234,56\n" +
	"20.01.2024;21.01.2024;;RE-43;Miete Jänner;6000;10000;100,00\n"

type previewResponse struct {
	Transactions []struct {
		JournalKey        string `json:"journal_key"`
		ReceiptFrom       string `json:"receipt_from"`
		BookedAt          string `json:"booked_at"`
		Reference         string `json:"reference"`
		Description       string `json:"description"`
		Amount            string `json:"amount"`
		DebitAccount      string `json:"debit_account"`
		DebitAccountName  string `json:"debit_account_name"`
		CreditAccount     string `json:"credit_account"`
		CreditAccountName string `json:"credit_account_name"`
	} `json:"transactions"`
	ClosedYearsCount int `json:"closed_years_count"`
}

func TestPreviewExcludesExistingTransactions(t *testing.T) {
	f, api := setup(t)
	base := "/api/v1/organizations/" + f.org.ID.String()

	// Ledger accounts for display names and journal keys.
	orgID := f.org.ID
	ledgerRepo := repository.NewLedgerAccountRepository(f.gormDB)
	bankLA, err := ledgerRepo.Create(context.Background(),
		repository.CreateLedgerAccountParams{OrganizationID: orgID, Code: "10000", DisplayName: "Bank"})
	require.NoError(t, err)
	donationsLA, err := ledgerRepo.Create(context.Background(),
		repository.CreateLedgerAccountParams{OrganizationID: orgID, Code: "7000", DisplayName: "Spenden"})
	require.NoError(t, err)

	// One of the two uploaded transactions already exists in the database
	// (created through the regular transaction path, i.e. with a computed
	// journal key): Spende Müller, Soll 10000 → Haben 7000.
	docDate := time.Date(2024, 1, 15, 0, 0, 0, 0, time.UTC)
	_, err = repository.NewTransactionRepository(f.gormDB).Create(context.Background(),
		repository.CreateTransactionParams{
			OrganizationID:        orgID,
			CreditLedgerAccountID: donationsLA.ID,
			DebitLedgerAccountID:  bankLA.ID,
			Amount:                *apd.New(123456, -2),
			Description:           "Spende Müller",
			Reference:             "RE-42",
			BookedAt:              docDate,
			DocumentDate:          docDate,
		})
	require.NoError(t, err)

	resp := postPreview(t, api, base, f.auth, "lexware", lexwareUpload)
	require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())

	var body previewResponse
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &body))
	require.Len(t, body.Transactions, 1)
	require.Equal(t, "Miete Jänner", body.Transactions[0].Description)
	require.Equal(t, "2024-01-20", body.Transactions[0].ReceiptFrom)
	require.Equal(t, "2024-01-21", body.Transactions[0].BookedAt)
	require.Equal(t, "100.00", body.Transactions[0].Amount)
	require.Equal(t, "Bank", body.Transactions[0].CreditAccountName)
	require.Equal(t, 0, body.ClosedYearsCount)
}

func TestPreviewCountsClosedYears(t *testing.T) {
	f, api := setup(t)
	base := "/api/v1/organizations/" + f.org.ID.String()

	require.NoError(t, f.gormDB.Create(&model.LedgerYear{
		OrganizationID: f.org.ID,
		Year:           2024,
		IsClosed:       true,
	}).Error)

	resp := postPreview(t, api, base, f.auth, "lexware", lexwareUpload)
	require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())

	var body previewResponse
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &body))
	// Both rows are from 2024 (document date) and closed-year years are
	// excluded from the result.
	require.Empty(t, body.Transactions)
	require.Equal(t, 2, body.ClosedYearsCount)
}

func TestPreviewRejectsUnknownTypeAndBadFiles(t *testing.T) {
	f, api := setup(t)
	base := "/api/v1/organizations/" + f.org.ID.String()

	resp := postPreview(t, api, base, f.auth, "quickbooks", lexwareUpload)
	require.Equal(t, http.StatusUnprocessableEntity, resp.Code)

	resp = postPreview(t, api, base, f.auth, "lexware", "Belegdatum;Buchungsdatum;Buchungstext;Sollkonto;Habenkonto;Buchungsbetrag\nfoo;;x;1;2;3\n")
	require.Equal(t, http.StatusUnprocessableEntity, resp.Code)
	require.Contains(t, resp.Body.String(), "error")
}

func TestPreviewRequiresAuth(t *testing.T) {
	f, api := setup(t)
	base := "/api/v1/organizations/" + f.org.ID.String()

	resp := postPreview(t, api, base, "", "lexware", lexwareUpload)
	require.Equal(t, http.StatusUnauthorized, resp.Code)
}

func TestPreviewUnknownOrganization(t *testing.T) {
	f, api := setup(t)
	base := "/api/v1/organizations/" + uuid.New().String()

	resp := postPreview(t, api, base, f.auth, "lexware", lexwareUpload)
	require.Equal(t, http.StatusNotFound, resp.Code)
}

// importRequest builds the JSON body for the import endpoint.
func importRequest(t *testing.T, reference, amount, accountID string, reservationID string) string {
	b := map[string]any{
		"receipt_from":   "2024-01-20",
		"booked_at":      "2024-01-21",
		"amount":         amount,
		"description":    "Miete Jänner",
		"reference":      reference,
		"debit_account":  "6000",
		"credit_account": "10000",
		"account_assignments": []map[string]string{
			{"account_id": accountID, "value": amount},
		},
	}
	if reservationID != "" {
		b["account_assignments"] = []map[string]string{
			{"account_id": accountID, "value": amount, "reservation_id": reservationID},
		}
	}
	data, err := json.Marshal(b)
	require.NoError(t, err)
	return string(data)
}

func TestImportCreatesTransactionAndAssignments(t *testing.T) {
	f, api := setup(t)
	base := "/api/v1/organizations/" + f.org.ID.String()

	orgID := f.org.ID
	// Budget account (custom ID "konto-1") and a reservation on it.
	account := &model.Account{
		CustomID:       "konto-1",
		OrganizationID: orgID,
		DisplayName:    "Veranstaltungen",
	}
	require.NoError(t, f.gormDB.Create(account).Error)

	resp := api.Post(base+"/transactions:import", bytes.NewReader([]byte(importRequest(t, "RE-43", "100.00", account.CustomID, ""))),
		"Content-Type: application/json",
		"Authorization: "+f.auth)
	require.Equal(t, http.StatusCreated, resp.Code, resp.Body.String())

	var created struct {
		Name string `json:"name"`
		UID  string `json:"uid"`
	}
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &created))
	require.NotEmpty(t, created.UID)

	// Transaction exists with the expected fields and journal key.
	createdUUID, err := uuid.Parse(created.UID)
	require.NoError(t, err)
	txRepo := repository.NewTransactionRepository(f.gormDB)
	m, err := txRepo.GetByID(context.Background(), createdUUID)
	require.NoError(t, err)
	require.Equal(t, "Miete Jänner", m.Description)
	require.Equal(t, "RE-43", m.Reference)
	require.Equal(t, time.Date(2024, 1, 20, 0, 0, 0, 0, time.UTC), m.DocumentDate)
	require.Equal(t, time.Date(2024, 1, 21, 0, 0, 0, 0, time.UTC), m.BookedAt)
	require.True(t, m.Amount.Cmp(apd.New(100, 0)) == 0)

	// Ledger accounts for the booking-side codes were created implicitly.
	var creditLA model.LedgerAccount
	require.NoError(t, f.gormDB.Where("code = ? AND organization_id = ?", "10000", orgID).First(&creditLA).Error)
	require.Equal(t, creditLA.ID, m.CreditLedgerAccountID)

	// Assignment exists.
	var assignments []model.TransactionAssignment
	require.NoError(t, f.gormDB.Where("transaction_id = ?", m.ID).Find(&assignments).Error)
	require.Len(t, assignments, 1)
	require.Equal(t, account.ID, assignments[0].AccountID)

	// Audit entries for transaction, assignment and the implicit ledger
	// accounts were recorded.
	var auditCount int64
	require.NoError(t, f.gormDB.Model(&model.AuditLogEntry{}).
		Where("organization_id = ?", orgID).Count(&auditCount).Error)
	// 2 implicit ledger accounts + 1 transaction + 1 assignment.
	require.Equal(t, int64(4), auditCount)
}

func TestImportRejectsClosedLedgerYear(t *testing.T) {
	f, api := setup(t)
	base := "/api/v1/organizations/" + f.org.ID.String()

	account := &model.Account{CustomID: "konto-1", OrganizationID: f.org.ID, DisplayName: "Veranstaltungen"}
	require.NoError(t, f.gormDB.Create(account).Error)
	require.NoError(t, f.gormDB.Create(&model.LedgerYear{
		OrganizationID: f.org.ID,
		Year:           2024,
		IsClosed:       true,
	}).Error)

	resp := api.Post(base+"/transactions:import", bytes.NewReader([]byte(importRequest(t, "RE-43", "100.00", account.CustomID, ""))),
		"Content-Type: application/json",
		"Authorization: "+f.auth)
	require.Equal(t, http.StatusUnprocessableEntity, resp.Code, resp.Body.String())
	require.Contains(t, resp.Body.String(), "closed")
}

// importRequestWithAssignments builds a JSON import body with the given raw
// assignments (empty slice = no assignments).
func importRequestWithAssignments(t *testing.T, reference, amount string, assignments []map[string]string) string {
	b := map[string]any{
		"receipt_from":        "2024-01-20",
		"booked_at":           "2024-01-21",
		"amount":              amount,
		"description":         "Miete Jänner",
		"reference":           reference,
		"debit_account":       "6000",
		"credit_account":      "10000",
		"account_assignments": assignments,
	}
	data, err := json.Marshal(b)
	require.NoError(t, err)
	return string(data)
}

// Partial assignments (sum below the amount) are allowed.
func TestImportAllowsPartialAssignment(t *testing.T) {
	f, api := setup(t)
	base := "/api/v1/organizations/" + f.org.ID.String()

	account := &model.Account{CustomID: "konto-1", OrganizationID: f.org.ID, DisplayName: "Veranstaltungen"}
	otherAccount := &model.Account{CustomID: "konto-2", OrganizationID: f.org.ID, DisplayName: "Verwaltung"}
	require.NoError(t, f.gormDB.Create(account).Error)
	require.NoError(t, f.gormDB.Create(otherAccount).Error)

	// Two accounts, summing to 60 + 30 = 90 of the 100.00 amount.
	resp := api.Post(base+"/transactions:import", bytes.NewReader([]byte(importRequestWithAssignments(t, "RE-43", "100.00", []map[string]string{
		{"account_id": account.CustomID, "value": "60.00"},
		{"account_id": otherAccount.CustomID, "value": "30.00"},
	}))),
		"Content-Type: application/json",
		"Authorization: "+f.auth)
	require.Equal(t, http.StatusCreated, resp.Code, resp.Body.String())

	var created struct {
		UID string `json:"uid"`
	}
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &created))
	createdUUID, err := uuid.Parse(created.UID)
	require.NoError(t, err)

	var assignments []model.TransactionAssignment
	require.NoError(t, f.gormDB.Where("transaction_id = ?", createdUUID).Find(&assignments).Error)
	require.Len(t, assignments, 2)
}

// Importing without any assignment is allowed; the transaction stays open.
func TestImportAllowsNoAssignment(t *testing.T) {
	f, api := setup(t)
	base := "/api/v1/organizations/" + f.org.ID.String()

	resp := api.Post(base+"/transactions:import", bytes.NewReader([]byte(importRequestWithAssignments(t, "RE-46", "100.00", nil))),
		"Content-Type: application/json",
		"Authorization: "+f.auth)
	require.Equal(t, http.StatusCreated, resp.Code, resp.Body.String())

	var created struct {
		UID string `json:"uid"`
	}
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &created))
	createdUUID, err := uuid.Parse(created.UID)
	require.NoError(t, err)

	var assignments []model.TransactionAssignment
	require.NoError(t, f.gormDB.Where("transaction_id = ?", createdUUID).Find(&assignments).Error)
	require.Empty(t, assignments)
}

// Assignments summing above the amount are rejected.
func TestImportRejectsOverAssignment(t *testing.T) {
	f, api := setup(t)
	base := "/api/v1/organizations/" + f.org.ID.String()

	account := &model.Account{CustomID: "konto-1", OrganizationID: f.org.ID, DisplayName: "Veranstaltungen"}
	require.NoError(t, f.gormDB.Create(account).Error)

	// 60 + 50 = 110 of 100.
	resp := api.Post(base+"/transactions:import", bytes.NewReader([]byte(importRequestWithAssignments(t, "RE-45", "100.00", []map[string]string{
		{"account_id": account.CustomID, "value": "60.00"},
		{"account_id": account.CustomID, "value": "50.00"},
	}))),
		"Content-Type: application/json",
		"Authorization: "+f.auth)
	require.Equal(t, http.StatusUnprocessableEntity, resp.Code, resp.Body.String())
	require.Contains(t, resp.Body.String(), "must not exceed")
}

// Negative assignment values are rejected.
func TestImportRejectsNegativeAssignmentValue(t *testing.T) {
	f, api := setup(t)
	base := "/api/v1/organizations/" + f.org.ID.String()

	account := &model.Account{CustomID: "konto-1", OrganizationID: f.org.ID, DisplayName: "Veranstaltungen"}
	require.NoError(t, f.gormDB.Create(account).Error)

	resp := api.Post(base+"/transactions:import", bytes.NewReader([]byte(importRequestWithAssignments(t, "RE-47", "100.00", []map[string]string{
		{"account_id": account.CustomID, "value": "-10.00"},
	}))),
		"Content-Type: application/json",
		"Authorization: "+f.auth)
	require.Equal(t, http.StatusUnprocessableEntity, resp.Code, resp.Body.String())
	require.Contains(t, resp.Body.String(), "must not be negative")
}

func TestImportRejectsReservationOfOtherAccount(t *testing.T) {
	f, api := setup(t)
	base := "/api/v1/organizations/" + f.org.ID.String()

	account := &model.Account{CustomID: "konto-1", OrganizationID: f.org.ID, DisplayName: "Veranstaltungen"}
	otherAccount := &model.Account{CustomID: "konto-2", OrganizationID: f.org.ID, DisplayName: "Verwaltung"}
	require.NoError(t, f.gormDB.Create(account).Error)
	require.NoError(t, f.gormDB.Create(otherAccount).Error)

	reservation := &model.Reservation{
		OrganizationID:   f.org.ID,
		CustomID:         "2024-01",
		BudgetID:         uuid.New(),
		BudgetRevisionID: uuid.New(),
		AccountID:        otherAccount.ID,
		DisplayName:      "Fremde Reservierung",
	}
	require.NoError(t, f.gormDB.Create(reservation).Error)

	resp := api.Post(base+"/transactions:import",
		bytes.NewReader([]byte(importRequest(t, "RE-43", "100.00", account.CustomID, reservation.ID.String()))),
		"Content-Type: application/json",
		"Authorization: "+f.auth)
	require.Equal(t, http.StatusUnprocessableEntity, resp.Code, resp.Body.String())
	require.Contains(t, resp.Body.String(), "reservation")
}

func TestImportConflictOnDuplicate(t *testing.T) {
	f, api := setup(t)
	base := "/api/v1/organizations/" + f.org.ID.String()

	account := &model.Account{CustomID: "konto-1", OrganizationID: f.org.ID, DisplayName: "Veranstaltungen"}
	require.NoError(t, f.gormDB.Create(account).Error)

	importBody := importRequest(t, "RE-43", "100.00", account.CustomID, "")
	resp := api.Post(base+"/transactions:import", bytes.NewReader([]byte(importBody)),
		"Content-Type: application/json",
		"Authorization: "+f.auth)
	require.Equal(t, http.StatusCreated, resp.Code, resp.Body.String())

	// The same journal row again (same journal key) conflicts.
	resp = api.Post(base+"/transactions:import", bytes.NewReader([]byte(importBody)),
		"Content-Type: application/json",
		"Authorization: "+f.auth)
	require.Equal(t, http.StatusConflict, resp.Code, resp.Body.String())
}

func TestImportValidatesAccountExistence(t *testing.T) {
	f, api := setup(t)
	base := "/api/v1/organizations/" + f.org.ID.String()

	resp := api.Post(base+"/transactions:import", bytes.NewReader([]byte(importRequest(t, "RE-43", "100.00", "missing-account", ""))),
		"Content-Type: application/json",
		"Authorization: "+f.auth)
	require.Equal(t, http.StatusNotFound, resp.Code, resp.Body.String())
}

// previewThenImport exercises the full round trip the SPA performs: upload a
// file, import one of the returned rows, re-upload and verify the imported
// row disappears from the preview.
func TestPreviewThenImportRoundTrip(t *testing.T) {
	f, api := setup(t)
	base := "/api/v1/organizations/" + f.org.ID.String()

	account := &model.Account{CustomID: "konto-1", OrganizationID: f.org.ID, DisplayName: "Veranstaltungen"}
	require.NoError(t, f.gormDB.Create(account).Error)

	resp := postPreview(t, api, base, f.auth, "lexware", lexwareUpload)
	require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
	var preview previewResponse
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &preview))
	require.Len(t, preview.Transactions, 2)

	first := preview.Transactions[0]
	importBody := map[string]any{
		"receipt_from":   first.ReceiptFrom,
		"booked_at":      first.BookedAt,
		"amount":         first.Amount,
		"description":    first.Description,
		"reference":      first.Reference,
		"debit_account":  first.DebitAccount,
		"credit_account": first.CreditAccount,
		"account_assignments": []map[string]string{
			{"account_id": account.CustomID, "value": first.Amount},
		},
	}
	data, err := json.Marshal(importBody)
	require.NoError(t, err)
	resp = api.Post(base+"/transactions:import", bytes.NewReader(data),
		"Content-Type: application/json",
		"Authorization: "+f.auth)
	require.Equal(t, http.StatusCreated, resp.Code, resp.Body.String())

	resp = postPreview(t, api, base, f.auth, "lexware", lexwareUpload)
	require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
	var after previewResponse
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &after))
	require.Len(t, after.Transactions, 1)
	require.NotEqual(t, first.JournalKey, after.Transactions[0].JournalKey)
}
