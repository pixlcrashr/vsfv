package journalimport

import (
	"context"
	"errors"
	"fmt"
	"mime/multipart"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/cockroachdb/apd/v3"
	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"
	"github.com/pixlcrashr/vsfv/pkg/api/humax"
	"github.com/pixlcrashr/vsfv/pkg/audit"
	"github.com/pixlcrashr/vsfv/pkg/authz"
	"github.com/pixlcrashr/vsfv/pkg/db"
	"github.com/pixlcrashr/vsfv/pkg/db/model"
	"github.com/pixlcrashr/vsfv/pkg/db/model/dao"
	"github.com/pixlcrashr/vsfv/pkg/db/repository"
	"gorm.io/gorm"
)

// maxCSVSize bounds journal export uploads (32 MiB, matching the Fiber body
// limit used for XML imports).
const maxCSVSize = 32 << 20

// chunkSize is the maximum number of journal keys per IN query when looking
// up existing transactions (keeps SQLite's variable limit happy).
const chunkSize = 500

// journalDateLayout is the date-only wire format exchanged with the SPA.
const journalDateLayout = "2006-01-02"

// Import types accepted in the multipart "type" field.
const (
	typeLexware = "lexware"
	typeDatev   = "datev"
)

// Deps bundles everything the journal import endpoints need.
type Deps struct {
	Auth     *humax.AuthDeps
	Enforcer *authz.Enforcer
}

// RegisterRoutes wires the journal import endpoints onto the given Huma API.
// The routes must be registered before the grpc-gateway's /api/v1/* catch-all
// (api.Server does so).
func RegisterRoutes(api huma.API, db *gorm.DB, deps *Deps) {
	h := &handlers{
		db:       db,
		auth:     deps.Auth,
		enforcer: deps.Enforcer,
	}

	huma.Register(api, huma.Operation{
		OperationID:  "preview-journal-import",
		Method:       http.MethodPost,
		Path:         "/api/v1/organizations/{organization_id}/transactions:preview-import",
		Summary:      "Preview a journal import",
		Description:  "Parses an uploaded Lexware Buchhaltung or DATEV journal export (multipart fields \"file\" and \"type\") and returns the transactions that do not exist in the database yet. Nothing is persisted.",
		Tags:         []string{"Journal Import"},
		MaxBodyBytes: maxCSVSize,
	}, h.preview)

	huma.Register(api, huma.Operation{
		OperationID:   "import-journal-transaction",
		Method:        http.MethodPost,
		Path:          "/api/v1/organizations/{organization_id}/transactions:import",
		Summary:       "Import a single journal transaction",
		Description:   "Creates one transaction from a previously previewed journal row together with its budget-account assignments. Missing ledger accounts are created implicitly; imports into closed ledger years are rejected.",
		Tags:          []string{"Journal Import"},
		DefaultStatus: http.StatusCreated,
	}, h.importTransaction)
}

type handlers struct {
	db       *gorm.DB
	auth     *humax.AuthDeps
	enforcer *authz.Enforcer
}

// ── preview endpoint ─────────────────────────────────────────────────────────

type previewInput struct {
	Authorization  string `header:"Authorization" doc:"Bearer access token"`
	OrganizationID string `path:"organization_id"`
	RawBody        multipart.Form
}

type previewTransaction struct {
	// JournalKey identifies the transaction for deduplication; echo it back
	// on import for reference (the server recomputes it from the fields).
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
}

type previewBody struct {
	Transactions []previewTransaction `json:"transactions"`
	// ClosedYearsCount counts parsed transactions omitted because their
	// document-date year is a closed ledger year.
	ClosedYearsCount int `json:"closed_years_count"`
}

type previewOutput struct {
	Body previewBody
}

func (h *handlers) preview(ctx context.Context, input *previewInput) (*previewOutput, error) {
	authed, err := humax.Auth(ctx, h.auth, input.Authorization)
	if err != nil {
		return nil, err
	}
	orgID, err := h.authorize(authed, input.OrganizationID)
	if err != nil {
		return nil, err
	}

	headers := input.RawBody.File["file"]
	if len(headers) == 0 {
		return nil, humax.NewError(http.StatusBadRequest, "missing file field")
	}
	file, err := headers[0].Open()
	if err != nil {
		return nil, humax.NewError(http.StatusBadRequest, "cannot read uploaded file")
	}
	defer file.Close()

	data, err := readUpload(file, maxCSVSize)
	if err != nil {
		return nil, humax.NewError(http.StatusUnprocessableEntity, err.Error())
	}

	importType := ""
	if vs, ok := input.RawBody.Value["type"]; ok && len(vs) > 0 {
		importType = strings.TrimSpace(vs[0])
	}
	var ts []ParsedTransaction
	switch importType {
	case typeLexware:
		ts, err = ParseLexwareTransactions(data)
	case typeDatev:
		ts, err = ParseDatevTransactions(data)
	default:
		return nil, humax.NewError(http.StatusUnprocessableEntity,
			fmt.Sprintf("unsupported import type %q (expected %q or %q)", importType, typeLexware, typeDatev))
	}
	if err != nil {
		return nil, humax.NewError(http.StatusUnprocessableEntity, err.Error())
	}

	return db.Transact(ctx, h.db, func(tx *gorm.DB) (*previewOutput, error) {
		body, err := h.buildPreview(ctx, tx, orgID, input.OrganizationID, ts)
		if err != nil {
			return nil, err
		}
		return &previewOutput{Body: body}, nil
	})
}

// buildPreview filters parsed transactions to those not yet present in the
// database (by journal key) and not in closed ledger years, and assembles the
// response. Read-only; nothing is persisted.
func (h *handlers) buildPreview(ctx context.Context, tx *gorm.DB, orgID uuid.UUID, orgSegment string, ts []ParsedTransaction) (previewBody, error) {
	// Ledger accounts of the organization, keyed by code, for display names
	// (unknown codes are created implicitly on import).
	ledgerAccounts, err := ledgerAccountsByCode(ctx, tx, orgID, nil)
	if err != nil {
		return previewBody{}, humax.NewError(http.StatusInternalServerError, "internal error")
	}

	// Closed ledger years keyed by year.
	closedYears, err := closedLedgerYears(ctx, tx, orgID)
	if err != nil {
		return previewBody{}, humax.NewError(http.StatusInternalServerError, "internal error")
	}

	// Journal keys of all parsed transactions (including duplicates within
	// the file), then the subset already present in the database.
	keys := make([]string, 0, len(ts))
	keyOf := func(t *ParsedTransaction) string {
		return model.ComputeTransactionJournalKey(
			t.BookedAt, t.ReceiptFrom,
			t.CreditAccount, t.DebitAccount,
			t.Amount, t.Reference(), t.Description,
		)
	}
	for i := range ts {
		keys = append(keys, keyOf(&ts[i]))
	}
	existing, err := existingJournalKeys(ctx, tx, orgID, keys)
	if err != nil {
		return previewBody{}, humax.NewError(http.StatusInternalServerError, "internal error")
	}

	body := previewBody{Transactions: []previewTransaction{}}
	seen := make(map[string]struct{}, len(ts))
	closedYearsCount := 0
	for i := range ts {
		t := &ts[i]
		key := keys[i]

		if _, ok := existing[key]; ok {
			continue
		}
		if _, ok := closedYears[t.ReceiptFrom.Year()]; ok {
			closedYearsCount++
			continue
		}
		// Two identical rows within one file are the same booking; only the
		// first is offered (importing the second would fail on the unique
		// journal key anyway).
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}

		debitLA := ledgerAccounts[t.DebitAccount]
		creditLA := ledgerAccounts[t.CreditAccount]
		body.Transactions = append(body.Transactions, previewTransaction{
			JournalKey:        key,
			ReceiptFrom:       t.ReceiptFrom.Format(journalDateLayout),
			BookedAt:          t.BookedAt.Format(journalDateLayout),
			Reference:         t.Reference(),
			Description:       t.Description,
			Amount:            t.Amount.String(),
			DebitAccount:      t.DebitAccount,
			DebitAccountName:  ledgerAccountName(debitLA),
			CreditAccount:     t.CreditAccount,
			CreditAccountName: ledgerAccountName(creditLA),
		})
	}
	body.ClosedYearsCount = closedYearsCount

	sort.SliceStable(body.Transactions, func(i, j int) bool {
		a, b := body.Transactions[i], body.Transactions[j]
		if a.ReceiptFrom != b.ReceiptFrom {
			return a.ReceiptFrom < b.ReceiptFrom
		}
		return a.JournalKey < b.JournalKey
	})

	return body, nil
}

// ── single import endpoint ───────────────────────────────────────────────────

type assignmentBody struct {
	AccountID string `json:"account_id"`
	Value     string `json:"value"`
	// ReservationID optionally references the reservation (by UID) covering
	// this assignment; it must belong to the assignment's account.
	ReservationID string `json:"reservation_id,omitempty"`
}

type importSingleBody struct {
	ReceiptFrom        string           `json:"receipt_from"`
	BookedAt           string           `json:"booked_at"`
	Amount             string           `json:"amount"`
	Description        string           `json:"description"`
	Reference          string           `json:"reference"`
	DebitAccount       string           `json:"debit_account"`
	CreditAccount      string           `json:"credit_account"`
	AccountAssignments []assignmentBody `json:"account_assignments,omitempty"`
}

type importSingleInput struct {
	Authorization  string `header:"Authorization" doc:"Bearer access token"`
	OrganizationID string `path:"organization_id"`
	Body           importSingleBody
}

type importedTransactionBody struct {
	Name string `json:"name"`
	UID  string `json:"uid"`
}

type importSingleOutput struct {
	Body importedTransactionBody
}

func (h *handlers) importTransaction(ctx context.Context, input *importSingleInput) (*importSingleOutput, error) {
	authed, err := humax.Auth(ctx, h.auth, input.Authorization)
	if err != nil {
		return nil, err
	}
	orgID, err := h.authorize(authed, input.OrganizationID)
	if err != nil {
		return nil, err
	}

	body := input.Body

	receiptFrom, err := parseDateOnly(body.ReceiptFrom, "receipt_from")
	if err != nil {
		return nil, err
	}
	bookedAt, err := parseDateOnly(body.BookedAt, "booked_at")
	if err != nil {
		return nil, err
	}
	if body.CreditAccount == "" || body.DebitAccount == "" {
		return nil, humax.NewError(http.StatusUnprocessableEntity, "credit_account and debit_account are required")
	}

	amount, err := parseDecimal(body.Amount)
	if err != nil {
		return nil, humax.NewError(http.StatusUnprocessableEntity, err.Error())
	}

	assignments, err := validateAssignments(body.AccountAssignments, &amount)
	if err != nil {
		return nil, err
	}

	created := &importedTransactionBody{}
	if err := db.TransactVoid(ctx, h.db, func(tx *gorm.DB) error {
		f := repository.NewFactory(tx, h.enforcer)
		transactionRepo := f.Transaction()
		assignmentRepo := f.TransactionAssignment()
		accountRepo := f.Account()
		reservationRepo := f.Reservation()
		audits := audit.NewWriter(tx)

		// Closed ledger years reject imports (the ledger-year equivalent of
		// the legacy import-source periods). A year without a ledger-year
		// row is open.
		year, err := ledgerYearFor(ctx, tx, orgID, receiptFrom.Year())
		if err != nil {
			return err
		}
		if year != nil && year.IsClosed {
			return humax.NewError(http.StatusUnprocessableEntity,
				fmt.Sprintf("ledger year %d is closed for imports", receiptFrom.Year()))
		}

		// Resolve or create the ledger accounts for the booking-side codes.
		creditID, err := resolveLedgerAccount(ctx, tx, audits, orgID, input.OrganizationID, body.CreditAccount)
		if err != nil {
			return err
		}
		debitID, err := resolveLedgerAccount(ctx, tx, audits, orgID, input.OrganizationID, body.DebitAccount)
		if err != nil {
			return err
		}

		m, err := transactionRepo.Create(ctx, repository.CreateTransactionParams{
			OrganizationID:        orgID,
			CreditLedgerAccountID: creditID,
			DebitLedgerAccountID:  debitID,
			Amount:                amount,
			Description:           body.Description,
			Reference:             body.Reference,
			BookedAt:              bookedAt,
			DocumentDate:          receiptFrom,
		})
		if err != nil {
			if errors.Is(err, repository.ErrTransactionAlreadyExists) {
				return humax.NewError(http.StatusConflict, "transaction already exists")
			}
			if errors.Is(err, repository.ErrLedgerAccountNotFound) {
				return humax.NewError(http.StatusUnprocessableEntity, "ledger account not found")
			}
			return humax.NewError(http.StatusInternalServerError, "internal error")
		}

		if err := audits.Record(ctx, audit.Subject{
			ResourceName:   fmt.Sprintf("organizations/%s/transactions/%s", input.OrganizationID, m.ID),
			ResourceID:     m.ID,
			OrganizationID: uuid.NullUUID{UUID: orgID, Valid: true},
		}, audit.ActionCreate, nil, m); err != nil {
			return humax.NewError(http.StatusInternalServerError, "internal error")
		}

		for _, a := range assignments {
			account, err := resolveAccount(ctx, accountRepo, orgID, a.accountID)
			if err != nil {
				return err
			}

			reservationID := uuid.NullUUID{}
			if a.reservationID != "" {
				resID, err := uuid.Parse(a.reservationID)
				if err != nil {
					return humax.NewError(http.StatusUnprocessableEntity, "invalid reservation_id")
				}
				res, err := reservationRepo.GetByID(ctx, resID)
				if err != nil {
					if errors.Is(err, repository.ErrReservationNotFound) {
						return humax.NewError(http.StatusNotFound, "reservation not found")
					}
					return humax.NewError(http.StatusInternalServerError, "internal error")
				}
				if res.OrganizationID != orgID {
					return humax.NewError(http.StatusNotFound, "reservation not found")
				}
				if res.AccountID != account.ID {
					return humax.NewError(http.StatusUnprocessableEntity,
						"reservation does not belong to the assignment's account")
				}
				reservationID = uuid.NullUUID{UUID: res.ID, Valid: true}
			}

			ta, err := assignmentRepo.Create(ctx, repository.CreateTransactionAssignmentParams{
				OrganizationID: orgID,
				TransactionID:  m.ID,
				AccountID:      account.ID,
				Value:          a.value,
				ReservationID:  reservationID,
			})
			if err != nil {
				if errors.Is(err, repository.ErrTransactionAssignmentAlreadyExists) {
					return humax.NewError(http.StatusConflict,
						"duplicate assignment for the same account")
				}
				return humax.NewError(http.StatusInternalServerError, "internal error")
			}

			if err := audits.Record(ctx, audit.Subject{
				ResourceName: fmt.Sprintf("organizations/%s/transactions/%s/assignments/%s",
					input.OrganizationID, m.ID, ta.ID),
				ResourceID:     ta.ID,
				OrganizationID: uuid.NullUUID{UUID: orgID, Valid: true},
			}, audit.ActionCreate, nil, ta); err != nil {
				return humax.NewError(http.StatusInternalServerError, "internal error")
			}
		}

		created.Name = fmt.Sprintf("organizations/%s/transactions/%s", input.OrganizationID, m.ID)
		created.UID = m.ID.String()
		return nil
	}); err != nil {
		return nil, err
	}

	return &importSingleOutput{Body: *created}, nil
}

// ── shared helpers ───────────────────────────────────────────────────────────

// parsedAssignment is an assignmentBody with its value parsed.
type parsedAssignment struct {
	accountID     string
	value         apd.Decimal
	reservationID string
}

// validateAssignments parses the assignment values and verifies that they do
// not over-assign the transaction: the total may stay below the amount
// (partial assignment) or be zero (no assignment at all), but must never
// exceed it, and values must not be negative. The comparison uses absolute
// values so signed amounts (DATEV imports) behave symmetrically.
func validateAssignments(raw []assignmentBody, amount *apd.Decimal) ([]parsedAssignment, error) {
	assignments := make([]parsedAssignment, 0, len(raw))
	sum := apd.New(0, 0)
	addCtx := apd.BaseContext.WithPrecision(28)
	for _, a := range raw {
		if strings.TrimSpace(a.AccountID) == "" {
			return nil, humax.NewError(http.StatusUnprocessableEntity, "assignment account_id is required")
		}
		v, err := parseDecimal(a.Value)
		if err != nil {
			return nil, err
		}
		if v.Sign() < 0 {
			return nil, humax.NewError(http.StatusUnprocessableEntity, "assignment values must not be negative")
		}
		assignments = append(assignments, parsedAssignment{
			accountID:     strings.TrimSpace(a.AccountID),
			value:         v,
			reservationID: strings.TrimSpace(a.ReservationID),
		})
		if _, err := addCtx.Add(sum, sum, &v); err != nil {
			return nil, humax.NewError(http.StatusUnprocessableEntity, "invalid assignment value")
		}
	}
	sumAbs := new(apd.Decimal).Abs(sum)
	amountAbs := new(apd.Decimal).Abs(amount)
	if cmp := sumAbs.Cmp(amountAbs); cmp > 0 {
		return nil, humax.NewError(http.StatusUnprocessableEntity,
			fmt.Sprintf("assignment values must not exceed the transaction amount (%s > %s)", sum.String(), amount.String()))
	}
	return assignments, nil
}

// authorize validates the organization segment, verifies the organization
// exists and checks the caller's journal import permission on it. ctx must be
// the authenticated context returned by humax.Auth. Returns the org UUID.
func (h *handlers) authorize(ctx context.Context, orgSegment string) (uuid.UUID, error) {
	orgID, err := uuid.Parse(orgSegment)
	if err != nil {
		return uuid.Nil, humax.NewError(http.StatusBadRequest, "invalid organization_id")
	}

	if err := authz.CheckOrg(ctx, h.enforcer, authz.ResourceJournal, authz.ActionImport, authz.OrgDomain(orgSegment)); err != nil {
		if errors.Is(err, authz.ErrUnauthenticated) {
			return uuid.Nil, humax.NewError(http.StatusUnauthorized, err.Error())
		}
		return uuid.Nil, humax.NewError(http.StatusForbidden, "permission denied")
	}

	if _, err := repository.NewOrganizationRepository(h.db).GetByID(ctx, orgID); err != nil {
		if errors.Is(err, repository.ErrOrganizationNotFound) {
			return uuid.Nil, humax.NewError(http.StatusNotFound, "organization not found")
		}
		return uuid.Nil, humax.NewError(http.StatusInternalServerError, "internal error")
	}
	return orgID, nil
}

// ledgerAccountsByCode returns the organization's ledger accounts keyed by
// code. codes limits the lookup when non-nil; nil returns all accounts.
func ledgerAccountsByCode(ctx context.Context, tx *gorm.DB, orgID uuid.UUID, codes []string) (map[string]*model.LedgerAccount, error) {
	q := dao.Use(tx).LedgerAccount.WithContext(ctx).Where(dao.Use(tx).LedgerAccount.OrganizationID.Eq(orgID))
	if codes != nil {
		q = q.Where(dao.Use(tx).LedgerAccount.Code.In(codes...))
	}
	ms, err := q.Find()
	if err != nil {
		return nil, fmt.Errorf("list ledger accounts organization_id=%s: %w", orgID, err)
	}
	m := make(map[string]*model.LedgerAccount, len(ms))
	for _, la := range ms {
		m[la.Code] = la
	}
	return m, nil
}

// closedLedgerYears returns the organization's closed ledger years keyed by
// year.
func closedLedgerYears(ctx context.Context, tx *gorm.DB, orgID uuid.UUID) (map[int]struct{}, error) {
	ms, err := dao.Use(tx).LedgerYear.WithContext(ctx).
		Where(dao.Use(tx).LedgerYear.OrganizationID.Eq(orgID)).
		Find()
	if err != nil {
		return nil, fmt.Errorf("list ledger years organization_id=%s: %w", orgID, err)
	}
	closed := make(map[int]struct{}, len(ms))
	for _, ly := range ms {
		if ly.IsClosed {
			closed[ly.Year] = struct{}{}
		}
	}
	return closed, nil
}

// ledgerYearFor returns the ledger year row of the given year, or nil when
// the organization has none.
func ledgerYearFor(ctx context.Context, tx *gorm.DB, orgID uuid.UUID, year int) (*model.LedgerYear, error) {
	m, err := dao.Use(tx).LedgerYear.WithContext(ctx).
		Where(
			dao.Use(tx).LedgerYear.OrganizationID.Eq(orgID),
			dao.Use(tx).LedgerYear.Year.Eq(year),
		).First()
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, humax.NewError(http.StatusInternalServerError, "internal error")
	}
	return m, nil
}

// existingJournalKeys returns the set of keys from candidates that already
// exist as transactions of the organization.
func existingJournalKeys(ctx context.Context, tx *gorm.DB, orgID uuid.UUID, candidates []string) (map[string]struct{}, error) {
	existing := make(map[string]struct{}, len(candidates))
	for i := 0; i < len(candidates); i += chunkSize {
		end := i + chunkSize
		if end > len(candidates) {
			end = len(candidates)
		}
		chunk := candidates[i:end]
		var found []string
		if err := tx.WithContext(ctx).Model(&model.Transaction_{}).
			Where("organization_id = ?", orgID).
			Where("journal_key IN ?", chunk).
			Pluck("journal_key", &found).Error; err != nil {
			return nil, fmt.Errorf("query existing journal keys: %w", err)
		}
		for _, k := range found {
			existing[k] = struct{}{}
		}
	}
	return existing, nil
}

// ledgerAccountName returns the display name of la, or "" when nil.
func ledgerAccountName(la *model.LedgerAccount) string {
	if la == nil {
		return ""
	}
	return la.DisplayName
}

// resolveLedgerAccount returns the ID of the ledger account with the given
// code, creating a minimal account when the organization has none. Implicit
// creations are audited.
func resolveLedgerAccount(ctx context.Context, tx *gorm.DB, audits *audit.Writer, orgID uuid.UUID, orgSegment, code string) (uuid.UUID, error) {
	accounts, err := ledgerAccountsByCode(ctx, tx, orgID, []string{code})
	if err != nil {
		return uuid.Nil, humax.NewError(http.StatusInternalServerError, "internal error")
	}
	if la, ok := accounts[code]; ok {
		return la.ID, nil
	}

	// The legacy import created missing transaction accounts with empty
	// display names; mirror that so journal files referencing unknown codes
	// still import.
	m := &model.LedgerAccount{
		OrganizationID:     orgID,
		Code:               code,
		DisplayName:        "",
		DisplayDescription: "",
	}
	if err := dao.Use(tx).LedgerAccount.WithContext(ctx).Create(m); err != nil {
		return uuid.Nil, humax.NewError(http.StatusInternalServerError, "internal error")
	}
	if err := audits.Record(ctx, audit.Subject{
		ResourceName:   fmt.Sprintf("organizations/%s/ledgerAccounts/%s", orgSegment, m.CustomID),
		ResourceID:     m.ID,
		OrganizationID: uuid.NullUUID{UUID: orgID, Valid: true},
	}, audit.ActionCreate, nil, m); err != nil {
		return uuid.Nil, humax.NewError(http.StatusInternalServerError, "internal error")
	}
	return m.ID, nil
}

// resolveAccount resolves an assignment's account reference, which may be the
// account UUID or its custom ID, within the organization.
func resolveAccount(ctx context.Context, repo *repository.AccountRepository, orgID uuid.UUID, accountID string) (*model.Account, error) {
	if id, err := uuid.Parse(accountID); err == nil {
		a, err := repo.GetByID(ctx, id)
		if err != nil {
			if errors.Is(err, repository.ErrAccountNotFound) {
				return nil, humax.NewError(http.StatusNotFound, "account not found")
			}
			return nil, humax.NewError(http.StatusInternalServerError, "internal error")
		}
		if a.OrganizationID != orgID {
			return nil, humax.NewError(http.StatusNotFound, "account not found")
		}
		return a, nil
	}

	a, err := repo.GetByCustomID(ctx, orgID, accountID)
	if err != nil {
		if errors.Is(err, repository.ErrAccountNotFound) {
			return nil, humax.NewError(http.StatusNotFound, "account not found")
		}
		return nil, humax.NewError(http.StatusInternalServerError, "internal error")
	}
	return a, nil
}

// parseDateOnly parses a YYYY-MM-DD wire date.
func parseDateOnly(s, field string) (time.Time, error) {
	t, err := time.Parse(journalDateLayout, s)
	if err != nil {
		return time.Time{}, humax.NewError(http.StatusUnprocessableEntity,
			fmt.Sprintf("invalid %s %q (expected YYYY-MM-DD)", field, s))
	}
	return t, nil
}

// parseDecimal parses a decimal string.
func parseDecimal(s string) (apd.Decimal, error) {
	d, _, err := apd.NewFromString(strings.TrimSpace(s))
	if err != nil {
		return apd.Decimal{}, humax.NewError(http.StatusUnprocessableEntity,
			fmt.Sprintf("invalid amount %q", s))
	}
	return *d, nil
}
