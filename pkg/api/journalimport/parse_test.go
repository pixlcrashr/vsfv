package journalimport

import (
	"strings"
	"testing"
	"time"

	"github.com/cockroachdb/apd/v3"
	"github.com/stretchr/testify/require"
	"golang.org/x/text/encoding/charmap"
)

// encode1252 encodes s as Windows-1252, the encoding Lexware and DATEV use.
func encode1252(t *testing.T, s string) []byte {
	t.Helper()
	b, err := charmap.Windows1252.NewEncoder().Bytes([]byte(s))
	require.NoError(t, err)
	return b
}

func mustAmount(t *testing.T, s string) apd.Decimal {
	t.Helper()
	d, _, err := apd.NewFromString(s)
	require.NoError(t, err)
	return *d
}

// requireAmountEq asserts that d equals the German decimal want.
func requireAmountEq(t *testing.T, d apd.Decimal, want string) {
	t.Helper()
	w := mustAmount(t, want)
	require.Equal(t, 0, d.Cmp(&w), "amount %s should equal %s", d.String(), want)
}

// lexwareFixture is a minimal Lexware Buchhaltung journal export: header,
// two single bookings (one with German thousands separator and umlauts) and a
// group booking (Sammelbuchung) with two split rows (empty date columns —
// dates come from the group header), plus a trailing orphan group header.
const lexwareFixture = "Buchungsnr.;Belegdatum;Buchungsdatum;Belegnummernkreis;Belegnummer;Buchungstext;Sollkonto;Habenkonto;Buchungsbetrag;Steuerschlüssel;Kostenstelle 1;Kostenstelle 2;Zusatzangaben\n" +
	"1;15.01.2024;15.01.2024;;RE-42;Spende Müller;10000;7000;1.234,56;;10;;\n" +
	"2;20.01.2024;21.01.2024;;RE-43;Miete Jänner;6000;10000;100,00;;20;Büro;\n" +
	"3;01.02.2024;01.02.2024;;SB-1;Sammelbuchung;0;10000;300,00;;30;;\n" +
	";;;;;Nebenkosten;6200;;7;;;;\n" +
	";;;;;Reinigung;6300;;8;;;;\n" +
	"4;05.02.2024;05.02.2024;;RE-44;Einzelbuchung nach Gruppe;7000;10000;50,00;;10;;\n" +
	"5;10.02.2024;10.02.2024;;SB-2;Leere Gruppe;0;10000;10,00;;30;;\n"

func TestParseLexwareTransactions(t *testing.T) {
	ts, err := ParseLexwareTransactions(encode1252(t, lexwareFixture))
	require.NoError(t, err)

	// The group header and its two split rows collapse into two transactions;
	// the trailing orphan group header is dropped.
	require.Len(t, ts, 5)

	first := ts[0]
	require.Equal(t, time.Date(2024, 1, 15, 0, 0, 0, 0, time.UTC), first.BookedAt)
	require.Equal(t, time.Date(2024, 1, 15, 0, 0, 0, 0, time.UTC), first.ReceiptFrom)
	require.Equal(t, "RE-42", first.ReceiptNumber)
	require.Equal(t, "RE-42", first.Reference())
	require.Equal(t, "Spende Müller", first.Description)
	require.Equal(t, "10000", first.DebitAccount)
	require.Equal(t, "7000", first.CreditAccount)
	requireAmountEq(t, first.Amount, "1234.56")
	require.Equal(t, "10", first.CostCategory1)

	second := ts[1]
	require.Equal(t, "Miete Jänner", second.Description)
	require.Equal(t, "Büro", second.CostCategory2)
	requireAmountEq(t, second.Amount, "100.00")

	// Group booking splits: dates and reference come from the header row,
	// description/amount/account from the split row (blank side inherited
	// from the header).
	split1 := ts[2]
	require.Equal(t, time.Date(2024, 2, 1, 0, 0, 0, 0, time.UTC), split1.BookedAt)
	require.Equal(t, time.Date(2024, 2, 1, 0, 0, 0, 0, time.UTC), split1.ReceiptFrom)
	require.Equal(t, "", split1.ReceiptNumberGroup)
	require.Equal(t, "SB-1", split1.ReceiptNumber)
	require.Equal(t, "SB-1", split1.Reference())
	require.Equal(t, "Nebenkosten", split1.Description)
	require.Equal(t, "6200", split1.DebitAccount)
	require.Equal(t, "10000", split1.CreditAccount)
	requireAmountEq(t, split1.Amount, "7")
	// Cost categories come from the split row itself, not the header.
	require.Empty(t, split1.CostCategory1)

	split2 := ts[3]
	require.Equal(t, "Reinigung", split2.Description)
	require.Equal(t, "6300", split2.DebitAccount)
	require.Equal(t, "10000", split2.CreditAccount)
	requireAmountEq(t, split2.Amount, "8")

	fourth := ts[4]
	require.Equal(t, "Einzelbuchung nach Gruppe", fourth.Description)
	require.Equal(t, "7000", fourth.DebitAccount)
}

func TestParseLexwareNegativeSwapsAccounts(t *testing.T) {
	csv := "Belegdatum;Buchungsdatum;Buchungstext;Sollkonto;Habenkonto;Buchungsbetrag\n" +
		"01.03.2024;01.03.2024;Storno;10000;7000;-25,50\n"
	ts, err := ParseLexwareTransactions(encode1252(t, csv))
	require.NoError(t, err)
	require.Len(t, ts, 1)

	// Negative amount: Soll/Haben swap, absolute amount.
	require.Equal(t, "7000", ts[0].DebitAccount)
	require.Equal(t, "10000", ts[0].CreditAccount)
	requireAmountEq(t, ts[0].Amount, "25.50")
}

func TestParseLexwareInvalidDateErrors(t *testing.T) {
	csv := "Belegdatum;Buchungsdatum;Buchungstext;Sollkonto;Habenkonto;Buchungsbetrag\n" +
		"kein datum;01.03.2024;x;10000;7000;5\n"
	_, err := ParseLexwareTransactions(encode1252(t, csv))
	require.Error(t, err)
	require.Contains(t, err.Error(), "row 2")
	require.Contains(t, err.Error(), "Belegdatum")
}

func TestParseLexwareMissingDateErrors(t *testing.T) {
	// A single transaction without dates would previously have been imported
	// with "today" as its dates (breaking dedup); it must fail instead.
	csv := "Belegdatum;Buchungsdatum;Buchungstext;Sollkonto;Habenkonto;Buchungsbetrag\n" +
		";;x;10000;7000;5\n"
	_, err := ParseLexwareTransactions(encode1252(t, csv))
	require.Error(t, err)
	require.Contains(t, err.Error(), "row 2")
	require.Contains(t, err.Error(), "missing Buchungsdatum/Belegdatum")
}

func TestParseLexwareGroupRowWithoutDatesIsAllowed(t *testing.T) {
	// Split rows carry empty dates by design; only the group header needs
	// them.
	csv := "Belegdatum;Buchungsdatum;Buchungstext;Sollkonto;Habenkonto;Buchungsbetrag\n" +
		"01.02.2024;01.02.2024;Sammelbuchung;0;10000;300,00\n" +
		";;;6200;;7\n"
	ts, err := ParseLexwareTransactions(encode1252(t, csv))
	require.NoError(t, err)
	require.Len(t, ts, 1)
	require.Equal(t, "6200", ts[0].DebitAccount)
	require.Equal(t, "10000", ts[0].CreditAccount)
}

// A group header row without dates must fail instead of silently producing
// "today"-dated transactions.
func TestParseLexwareGroupHeaderWithoutDatesErrors(t *testing.T) {
	csv := "Belegdatum;Buchungsdatum;Buchungstext;Sollkonto;Habenkonto;Buchungsbetrag\n" +
		";;Sammelbuchung;0;10000;300,00\n" +
		";;;6200;;7\n"
	_, err := ParseLexwareTransactions(encode1252(t, csv))
	require.Error(t, err)
	require.Contains(t, err.Error(), "missing Buchungsdatum/Belegdatum")
}

func TestParseLexwareStripsBOM(t *testing.T) {
	// A file starting with a UTF-8 BOM would decode its bytes to "ï»¿" in
	// Windows-1252; the header must still be recognized.
	csv := "ï»¿Belegdatum;Buchungsdatum;Buchungstext;Sollkonto;Habenkonto;Buchungsbetrag\n" +
		"01.03.2024;01.03.2024;x;10000;7000;5\n"
	ts, err := ParseLexwareTransactions(encode1252(t, csv))
	require.NoError(t, err)
	require.Len(t, ts, 1)
}

func TestParseLexwareUmlautsSurviveEncoding(t *testing.T) {
	csv := "Belegdatum;Buchungsdatum;Buchungstext;Steuerschlüssel;Sollkonto;Habenkonto;Buchungsbetrag\n" +
		"01.03.2024;01.03.2024;Zins- und Steuerabrechnung;3;10000;2760;1,00\n"
	ts, err := ParseLexwareTransactions(encode1252(t, csv))
	require.NoError(t, err)
	require.Len(t, ts, 1)
	require.Equal(t, "Zins- und Steuerabrechnung", ts[0].Description)
	require.Equal(t, "3", ts[0].TaxKey)
}

// datevFixture mirrors a DATEV Buchungsstapel export: two description lines
// before the actual header, then an S booking and an H booking.
const datevFixture = "DATEV Format: 188/19\n" +
	"Erzeugt von DATEV ...\n" +
	"Umsatz (ohne Soll/Haben-Kz);Soll/Haben-Kennzeichen;Belegdatum;Buchungstext;Belegfeld 1;Belegfeld 2;Konto;Gegenkonto (ohne BU-Schlüssel);BU-Schlüssel;KOST1 - Kostenstelle;KOST2 - Kostenstelle;Zusatzinformation- Inhalt 1\n" +
	"500,00;S;20240115;Spende;RE-1;4711;10000;7000;;10;;\n" +
	"-1.234,56;H;20240120;Rechnung;RE-2;;6200;10000;9;;Büro;\n"

func TestParseDatevTransactions(t *testing.T) {
	ts, err := ParseDatevTransactions(encode1252(t, datevFixture))
	require.NoError(t, err)
	require.Len(t, ts, 2)

	first := ts[0]
	require.Equal(t, time.Date(2024, 1, 15, 0, 0, 0, 0, time.UTC), first.BookedAt)
	require.Equal(t, time.Date(2024, 1, 15, 0, 0, 0, 0, time.UTC), first.ReceiptFrom)
	// 'S' books the Konto as debit.
	require.Equal(t, "10000", first.DebitAccount)
	require.Equal(t, "7000", first.CreditAccount)
	requireAmountEq(t, first.Amount, "500.00")
	require.Equal(t, "RE-14711", first.Reference())
	require.Equal(t, "10", first.CostCategory1)

	second := ts[1]
	// 'H' books the Gegenkonto as debit; the amount keeps its sign.
	require.Equal(t, "10000", second.DebitAccount)
	require.Equal(t, "6200", second.CreditAccount)
	requireAmountEq(t, second.Amount, "-1234.56")
	require.Equal(t, "Büro", second.CostCategory2)
	require.Equal(t, "RE-2", second.Reference())
}

func TestParseDatevHeaderNotFound(t *testing.T) {
	_, err := ParseDatevTransactions(encode1252(t, "Spalte A;Spalte B\n1;2\n"))
	require.Error(t, err)
	require.Contains(t, err.Error(), "DATEV header not found")
}

func TestParseGermanAmount(t *testing.T) {
	cases := map[string]string{
		"":           "0",
		"0":          "0",
		"1.234,56":   "1234.56",
		"12.345.678": "12345678",
		"100,00":     "100.00",
		"-25,5":      "-25.5",
		"  7 ":       "7",
	}
	for in, want := range cases {
		d, err := parseGermanAmount(in)
		require.NoError(t, err, "input %q", in)
		requireAmountEq(t, d, want)
	}

	_, err := parseGermanAmount("keine zahl")
	require.Error(t, err)
}

func TestParseDatevDate(t *testing.T) {
	d, err := parseDatevDate("20240229")
	require.NoError(t, err)
	require.Equal(t, time.Date(2024, 2, 29, 0, 0, 0, 0, time.UTC), d)

	_, err = parseDatevDate("2024")
	require.Error(t, err)

	_, err = parseDatevDate("2024ab29")
	require.Error(t, err)
}

// TestParseLexwareEmptyFileErrors guards the degenerate inputs.
func TestParseLexwareEmptyFileErrors(t *testing.T) {
	_, err := ParseLexwareTransactions(nil)
	require.Error(t, err)

	_, err = ParseLexwareTransactions([]byte(strings.Repeat("\n", 3)))
	require.Error(t, err) // blank lines are skipped: no header row at all

	// A header-only file parses to zero transactions.
	headerOnly := "Belegdatum;Buchungsdatum;Buchungstext;Sollkonto;Habenkonto;Buchungsbetrag\n"
	ts, err := ParseLexwareTransactions(encode1252(t, headerOnly))
	require.NoError(t, err)
	require.Empty(t, ts)
}
