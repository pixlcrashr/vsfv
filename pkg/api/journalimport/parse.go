// Package journalimport implements the journal import endpoints: parsing
// Lexware Buchhaltung and DATEV journal export files (CSV) and previewing /
// persisting their transactions. The binary file upload deliberately lives
// outside the protobuf-generated API as a Huma exception endpoint.
//
// The parsers are a Go port of the legacy SPA parsers (src/lib/lexware/parser.ts
// and src/lib/datev/parser.ts on the main branch) with one difference: invalid
// dates fail with an error instead of silently falling back to "today", since
// the dates are part of the journal key used for deduplication.
package journalimport

import (
	"encoding/csv"
	"fmt"
	"io"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/cockroachdb/apd/v3"
	"golang.org/x/text/encoding/charmap"
)

// ParsedTransaction holds the fields of one journal row relevant for import.
// DebitAccount is the Sollkonto, CreditAccount the Habenkonto; Amount is
// always positive for Lexware and signed for DATEV (matching the legacy
// parsers). RowNum is the 1-based CSV row the entry came from (including the
// header row); split entries keep the number of their own row.
type ParsedTransaction struct {
	ReceiptFrom        time.Time // Belegdatum (document date)
	BookedAt           time.Time // Buchungsdatum (booking date)
	ReceiptNumberGroup string    // Belegnummernkreis / Belegfeld 1
	ReceiptNumber      string    // Belegnummer / Belegfeld 2
	Description        string    // Buchungstext
	Amount             apd.Decimal
	DebitAccount       string // Sollkonto
	CreditAccount      string // Habenkonto
	TaxKey             string // Steuerschlüssel / BU-Schlüssel
	CostCategory1      string // Kostenstelle 1 / KOST1
	CostCategory2      string // Kostenstelle 2 / KOST2
	Additional         string // Zusatzangaben / Zusatzinformation
	RowNum             int
}

// Reference returns the reference stored on the transaction: the receipt
// number group directly followed by the receipt number (legacy behavior).
func (t *ParsedTransaction) Reference() string {
	return t.ReceiptNumberGroup + t.ReceiptNumber
}

// germanDateRe matches DD.MM.YYYY (1–2 digit day/month) as exported by
// Lexware Buchhaltung.
var germanDateRe = regexp.MustCompile(`^(\d{1,2})\.(\d{1,2})\.(\d{4})$`)

// parseGermanDate parses a DD.MM.YYYY date into UTC midnight.
func parseGermanDate(s string) (time.Time, error) {
	m := germanDateRe.FindStringSubmatch(strings.TrimSpace(s))
	if m == nil {
		return time.Time{}, fmt.Errorf("invalid date %q (expected DD.MM.YYYY)", s)
	}
	day, _ := strconv.Atoi(m[1])
	month, _ := strconv.Atoi(m[2])
	year, _ := strconv.Atoi(m[3])
	return time.Date(year, time.Month(month), day, 0, 0, 0, 0, time.UTC), nil
}

// parseGermanDateLoose parses a DD.MM.YYYY date; an empty string yields the
// zero time without error (see the Lexware row parser for why).
func parseGermanDateLoose(s string) (time.Time, error) {
	if strings.TrimSpace(s) == "" {
		return time.Time{}, nil
	}
	return parseGermanDate(s)
}

// parseDatevDate parses a YYYYMMDD date as exported by DATEV.
func parseDatevDate(s string) (time.Time, error) {
	s = strings.TrimSpace(s)
	if len(s) < 8 {
		return time.Time{}, fmt.Errorf("invalid date %q (expected YYYYMMDD)", s)
	}
	year, err := strconv.Atoi(s[0:4])
	if err != nil {
		return time.Time{}, fmt.Errorf("invalid date %q: %w", s, err)
	}
	month, err := strconv.Atoi(s[4:6])
	if err != nil {
		return time.Time{}, fmt.Errorf("invalid date %q: %w", s, err)
	}
	day, err := strconv.Atoi(s[6:8])
	if err != nil {
		return time.Time{}, fmt.Errorf("invalid date %q: %w", s, err)
	}
	return time.Date(year, time.Month(month), day, 0, 0, 0, 0, time.UTC), nil
}

// parseGermanAmount parses a German-formatted decimal (thousands separator
// ".", decimal separator ",", e.g. "1.234,56") into an apd.Decimal. An empty
// string is parsed as zero, matching the legacy parsers.
func parseGermanAmount(s string) (apd.Decimal, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return *apd.New(0, 0), nil
	}
	normalized := strings.ReplaceAll(s, ".", "")
	normalized = strings.ReplaceAll(normalized, ",", ".")
	d, _, err := apd.NewFromString(normalized)
	if err != nil {
		return apd.Decimal{}, fmt.Errorf("invalid amount %q: %w", s, err)
	}
	return *d, nil
}

// decodeJournalFile decodes the raw export file. Lexware Buchhaltung and DATEV
// export CSVs in Windows-1252 encoding.
func decodeJournalFile(data []byte) (string, error) {
	decoded, err := charmap.Windows1252.NewDecoder().Bytes(data)
	if err != nil {
		return "", fmt.Errorf("decode windows-1252: %w", err)
	}
	text := string(decoded)
	// A UTF-8 BOM either survives as U+FEFF or decodes from its raw bytes to
	// "ï»¿" — both would corrupt the first column header name.
	text = strings.TrimPrefix(text, "\uFEFF")
	text = strings.TrimPrefix(text, "ï»¿")
	return text, nil
}

// parseSemicolonCSV parses the whole text as semicolon-separated CSV with the
// legacy parser's relaxations (lazy quotes, per-row field counts, trimmed
// cells, empty lines skipped).
func parseSemicolonCSV(text string) ([][]string, error) {
	r := csv.NewReader(strings.NewReader(text))
	r.Comma = ';'
	r.LazyQuotes = true
	r.FieldsPerRecord = -1
	r.TrimLeadingSpace = true

	records, err := r.ReadAll()
	if err != nil {
		return nil, fmt.Errorf("parse csv: %w", err)
	}
	// csv.Reader only trims leading space; the legacy parser trimmed both.
	for i, record := range records {
		for j, cell := range record {
			records[i][j] = strings.TrimSpace(cell)
		}
	}
	return records, nil
}

// columnIndex maps the header row's column names to their indexes.
func columnIndex(header []string) map[string]int {
	m := make(map[string]int, len(header))
	for i, name := range header {
		if _, ok := m[name]; !ok {
			m[name] = i
		}
	}
	return m
}

// cell returns the named column's value in the record, or "" when the column
// does not exist (matching the legacy `record[col] || undefined` lookups).
func cell(col map[string]int, record []string, name string) string {
	i, ok := col[name]
	if !ok || i >= len(record) {
		return ""
	}
	return record[i]
}

// ParseLexwareTransactions parses a Lexware Buchhaltung journal export
// (semicolon-separated CSV, Windows-1252) into transactions, splitting group
// bookings (Sammelbuchungen, marked with account "0") into separate
// transactions.
func ParseLexwareTransactions(data []byte) ([]ParsedTransaction, error) {
	text, err := decodeJournalFile(data)
	if err != nil {
		return nil, err
	}
	records, err := parseSemicolonCSV(text)
	if err != nil {
		return nil, err
	}
	if len(records) < 1 {
		return nil, fmt.Errorf("lexware journal header not found")
	}
	col := columnIndex(records[0])
	rows := records[1:]

	// Parse each row into a ParsedTransaction first (legacy: ts array).
	// Dates parse loosely: group-bookings legitimately carry empty dates on
	// their split rows (the header row's dates are used for the split
	// transactions), so empty dates become the zero time and are validated
	// only where a row is actually emitted as a transaction or group header.
	ts := make([]ParsedTransaction, 0, len(rows))
	for i, record := range rows {
		rowNum := i + 2 // 1-based, plus the header row

		amount, err := parseGermanAmount(cell(col, record, "Buchungsbetrag"))
		if err != nil {
			return nil, fmt.Errorf("row %d: %w", rowNum, err)
		}
		bookedAt, err := parseGermanDateLoose(cell(col, record, "Buchungsdatum"))
		if err != nil {
			return nil, fmt.Errorf("row %d: Buchungsdatum: %w", rowNum, err)
		}
		receiptFrom, err := parseGermanDateLoose(cell(col, record, "Belegdatum"))
		if err != nil {
			return nil, fmt.Errorf("row %d: Belegdatum: %w", rowNum, err)
		}

		// Negative bookings swap Soll/Haben and store the absolute amount
		// (legacy behavior).
		isNegative := amount.Sign() < 0
		absolute := new(apd.Decimal).Abs(&amount)

		t := ParsedTransaction{
			ReceiptFrom:        receiptFrom,
			BookedAt:           bookedAt,
			ReceiptNumberGroup: cell(col, record, "Belegnummernkreis"),
			ReceiptNumber:      cell(col, record, "Belegnummer"),
			Description:        cell(col, record, "Buchungstext"),
			Amount:             *absolute,
			DebitAccount:       cell(col, record, "Sollkonto"),
			CreditAccount:      cell(col, record, "Habenkonto"),
			TaxKey:             cell(col, record, "Steuerschlüssel"),
			CostCategory1:      cell(col, record, "Kostenstelle 1"),
			CostCategory2:      cell(col, record, "Kostenstelle 2"),
			Additional:         cell(col, record, "Zusatzangaben"),
			RowNum:             rowNum,
		}
		if isNegative {
			t.DebitAccount, t.CreditAccount = t.CreditAccount, t.DebitAccount
		}
		ts = append(ts, t)
	}

	// Split group bookings into separate transactions (ported 1:1 from the
	// legacy parser): a header row has account "0" on one side and is
	// followed by split rows that fill exactly that side and leave the other
	// blank; the group ends at the first row with both accounts filled.
	results := make([]ParsedTransaction, 0, len(ts))
	i := 0
	for i < len(ts) {
		t := ts[i]

		if t.CreditAccount == "0" || t.DebitAccount == "0" {
			if err := requireDates(t); err != nil {
				return nil, err
			}
			// A trailing orphan header row without split rows is dropped.
			if i+1 >= len(ts) {
				i++
				continue
			}

			i++
			for i < len(ts) {
				nT := ts[i]

				// Stop when this record starts a new valid transaction pair.
				if nT.CreditAccount != "" && nT.DebitAccount != "" {
					break
				}

				results = append(results, ParsedTransaction{
					ReceiptFrom:        t.ReceiptFrom,
					BookedAt:           t.BookedAt,
					Description:        nT.Description,
					Additional:         nT.Additional,
					DebitAccount:       orEmpty(nT.DebitAccount, t.DebitAccount),
					CreditAccount:      orEmpty(nT.CreditAccount, t.CreditAccount),
					CostCategory1:      nT.CostCategory1,
					CostCategory2:      nT.CostCategory2,
					ReceiptNumber:      t.ReceiptNumber,
					ReceiptNumberGroup: t.ReceiptNumberGroup,
					Amount:             nT.Amount,
					TaxKey:             nT.TaxKey,
					RowNum:             nT.RowNum,
				})
				i++
			}
			continue
		}

		if err := requireDates(t); err != nil {
			return nil, err
		}
		results = append(results, t)
		i++
	}

	return results, nil
}

// requireDates verifies that a transaction row carries usable dates (a
// missing date would silently produce "today"-dated transactions in the
// legacy parser).
func requireDates(t ParsedTransaction) error {
	if t.BookedAt.IsZero() || t.ReceiptFrom.IsZero() {
		return fmt.Errorf("row %d: missing Buchungsdatum/Belegdatum", t.RowNum)
	}
	return nil
}

// orEmpty returns fallback when s is empty.
func orEmpty(s, fallback string) string {
	if s == "" {
		return fallback
	}
	return s
}

// datevHeaderMarkers identify the DATEV export header row: both strings must
// be contained in the line (legacy detection, tolerant to different DATEV
// format variants).
const (
	datevHeaderMarkerAmount = "Umsatz (ohne Soll/Haben-Kz)"
	datevHeaderMarkerSH     = "Soll/Haben-Kennzeichen"
)

// ParseDatevTransactions parses a DATEV Buchungsstapel export
// (semicolon-separated CSV, Windows-1252) into transactions. Only single
// bookings are supported; the header row is located by its marker columns so
// preceding format description lines are ignored.
func ParseDatevTransactions(data []byte) ([]ParsedTransaction, error) {
	text, err := decodeJournalFile(data)
	if err != nil {
		return nil, err
	}

	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	nonEmpty := make([]string, 0, len(lines))
	for _, line := range lines {
		if strings.TrimSpace(line) != "" {
			nonEmpty = append(nonEmpty, line)
		}
	}

	headerIdx := -1
	for i, line := range nonEmpty {
		if strings.Contains(line, datevHeaderMarkerAmount) && strings.Contains(line, datevHeaderMarkerSH) {
			headerIdx = i
			break
		}
	}
	if headerIdx == -1 {
		return nil, fmt.Errorf("DATEV header not found")
	}

	records, err := parseSemicolonCSV(strings.Join(nonEmpty[headerIdx:], "\n"))
	if err != nil {
		return nil, err
	}
	if len(records) < 1 {
		return nil, fmt.Errorf("DATEV header not found")
	}
	col := columnIndex(records[0])

	ts := make([]ParsedTransaction, 0, len(records)-1)
	for i, record := range records[1:] {
		rowNum := headerIdx + i + 2 // line number in the original file (1-based)

		// DATEV exports always carry the Belegdatum; a missing one would
		// produce a "today"-dated transaction, so reject it instead.
		dateRaw := strings.TrimSpace(cell(col, record, "Belegdatum"))
		if dateRaw == "" {
			return nil, fmt.Errorf("row %d: missing Belegdatum", rowNum)
		}
		documentDate, err := parseDatevDate(dateRaw)
		if err != nil {
			return nil, fmt.Errorf("row %d: Belegdatum: %w", rowNum, err)
		}

		// 'H' (Haben) books onto the account as credit; the Gegenkonto is the
		// debit side. Anything else (default 'S') is the reverse (legacy
		// behavior).
		t := ParsedTransaction{
			ReceiptFrom:        documentDate,
			BookedAt:           documentDate,
			ReceiptNumberGroup: cell(col, record, "Belegfeld 1"),
			ReceiptNumber:      cell(col, record, "Belegfeld 2"),
			Description:        cell(col, record, "Buchungstext"),
			DebitAccount:       cell(col, record, "Konto"),
			CreditAccount:      cell(col, record, "Gegenkonto (ohne BU-Schlüssel)"),
			TaxKey:             cell(col, record, "BU-Schlüssel"),
			CostCategory1:      cell(col, record, "KOST1 - Kostenstelle"),
			CostCategory2:      cell(col, record, "KOST2 - Kostenstelle"),
			Additional:         cell(col, record, "Zusatzinformation- Inhalt 1"),
			RowNum:             rowNum,
		}
		if cell(col, record, "Soll/Haben-Kennzeichen") == "H" {
			t.DebitAccount, t.CreditAccount = t.CreditAccount, t.DebitAccount
		}

		// DATEV keeps the amount signed (legacy behavior).
		amount, err := parseGermanAmount(cell(col, record, datevHeaderMarkerAmount))
		if err != nil {
			return nil, fmt.Errorf("row %d: %w", rowNum, err)
		}
		t.Amount = amount

		ts = append(ts, t)
	}

	return ts, nil
}

// readUpload reads the uploaded file, bounded by maxBytes.
func readUpload(f io.Reader, maxBytes int64) ([]byte, error) {
	data, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil {
		return nil, fmt.Errorf("read uploaded file: %w", err)
	}
	if int64(len(data)) > maxBytes {
		return nil, fmt.Errorf("file exceeds the %d MiB limit", maxBytes>>20)
	}
	return data, nil
}
