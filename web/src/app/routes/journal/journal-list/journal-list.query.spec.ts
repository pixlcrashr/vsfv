import type { JournalEntry } from './journal-list.data-service';
import {
  buildJournalExpression,
  isJournalConditionComplete,
  journalQueryKey,
  matchesJournalEntry,
  type JournalComparator,
  type JournalFilterCondition,
  type JournalFilterField,
  type JournalQuery,
} from './journal-list.query';

function condition(
  field: JournalFilterField,
  comparator: JournalComparator,
  value: string,
  logic: JournalFilterCondition['logic'] = 'and',
): JournalFilterCondition {
  return { id: '', logic, field, comparator, value };
}

function entry(changes: Partial<JournalEntry> = {}): JournalEntry {
  return {
    id: 'entry',
    documentDate: new Date(2025, 4, 15),
    // The same day as the document date, at another time.
    bookedAt: new Date(2025, 4, 15, 14, 30),
    amount: '120.50',
    reference: 'BN-2025-0042',
    debitAccountCode: '1100',
    debitAccountName: 'Bank',
    creditAccountCode: '2100',
    creditAccountName: 'Personalkosten',
    description: 'Büromaterial für die Veranstaltung',
    assignmentStatus: 'open',
    accountAssignments: [],
    ...changes,
  };
}

describe('isJournalConditionComplete', () => {
  it('accepts a value the field can use', () => {
    expect(isJournalConditionComplete(condition('document_date', 'eq', '2025-05-15'))).toBe(true);
    expect(isJournalConditionComplete(condition('amount', 'gt', '1.000,50'))).toBe(true);
    expect(isJournalConditionComplete(condition('description', 'contains', ' Büro '))).toBe(true);
    expect(isJournalConditionComplete(condition('assignment_status', 'eq', 'open'))).toBe(true);
  });

  it('rejects an empty or unusable value', () => {
    expect(isJournalConditionComplete(condition('document_date', 'eq', ''))).toBe(false);
    expect(isJournalConditionComplete(condition('document_date', 'eq', '   '))).toBe(false);
    expect(isJournalConditionComplete(condition('booked_at', 'lt', '2025-02-30'))).toBe(false);
    expect(isJournalConditionComplete(condition('booked_at', 'lt', '15.05.2025'))).toBe(false);
    expect(isJournalConditionComplete(condition('amount', 'gt', 'teuer'))).toBe(false);
    expect(isJournalConditionComplete(condition('assignment_status', 'eq', 'all'))).toBe(false);
  });
});

describe('matchesJournalEntry', () => {
  it('compares calendar days, whatever their time', () => {
    const days: [JournalComparator, string, boolean][] = [
      ['eq', '2025-05-15', true],
      ['eq', '2025-05-16', false],
      ['ne', '2025-05-15', false],
      ['ne', '2025-05-16', true],
      ['lt', '2025-05-15', false],
      ['lt', '2025-05-16', true],
      ['lte', '2025-05-15', true],
      ['lte', '2025-05-14', false],
      ['gt', '2025-05-15', false],
      ['gt', '2025-05-14', true],
      ['gte', '2025-05-15', true],
      ['gte', '2025-05-16', false],
    ];
    for (const [comparator, value, expected] of days) {
      expect(matchesJournalEntry(entry(), [condition('document_date', comparator, value)])).toBe(
        expected,
      );
      expect(matchesJournalEntry(entry(), [condition('booked_at', comparator, value)])).toBe(
        expected,
      );
    }
  });

  it('compares amounts as numbers, with comma or point as decimal separator', () => {
    expect(matchesJournalEntry(entry(), [condition('amount', 'eq', '120,50')])).toBe(true);
    expect(matchesJournalEntry(entry(), [condition('amount', 'eq', '120.50')])).toBe(true);
    expect(matchesJournalEntry(entry(), [condition('amount', 'ne', '120,50')])).toBe(false);
    expect(matchesJournalEntry(entry(), [condition('amount', 'gt', '100')])).toBe(true);
    expect(matchesJournalEntry(entry(), [condition('amount', 'gt', '120.50')])).toBe(false);
    expect(matchesJournalEntry(entry(), [condition('amount', 'gte', '120,50')])).toBe(true);
    expect(matchesJournalEntry(entry(), [condition('amount', 'lt', '100')])).toBe(false);
    expect(matchesJournalEntry(entry(), [condition('amount', 'lte', '120.5')])).toBe(true);
  });

  it('searches text without regard to case, but compares it exactly', () => {
    expect(matchesJournalEntry(entry(), [condition('description', 'contains', 'BÜRO')])).toBe(true);
    expect(matchesJournalEntry(entry(), [condition('description', 'contains', 'kasse')])).toBe(false);
    expect(matchesJournalEntry(entry(), [condition('description', 'eq', 'Büromaterial')])).toBe(false);
    expect(
      matchesJournalEntry(entry(), [
        condition('description', 'eq', 'Büromaterial für die Veranstaltung'),
      ]),
    ).toBe(true);
    expect(
      matchesJournalEntry(entry(), [
        condition('description', 'ne', 'Büromaterial für die Veranstaltung'),
      ]),
    ).toBe(false);
    expect(matchesJournalEntry(entry(), [condition('reference', 'contains', '0042')])).toBe(true);
  });

  it('matches an account by code, and for "contains" by name as well', () => {
    expect(matchesJournalEntry(entry(), [condition('debit_account', 'eq', '1100')])).toBe(true);
    expect(matchesJournalEntry(entry(), [condition('debit_account', 'eq', '1200')])).toBe(false);
    expect(matchesJournalEntry(entry(), [condition('debit_account', 'ne', '1200')])).toBe(true);
    expect(matchesJournalEntry(entry(), [condition('debit_account', 'contains', 'bank')])).toBe(true);
    expect(matchesJournalEntry(entry(), [condition('debit_account', 'contains', '110')])).toBe(true);
    expect(matchesJournalEntry(entry(), [condition('debit_account', 'contains', 'kasse')])).toBe(
      false,
    );
    expect(
      matchesJournalEntry(entry(), [condition('credit_account', 'contains', 'personalkosten')]),
    ).toBe(true);
    expect(matchesJournalEntry(entry(), [condition('credit_account', 'eq', '1100')])).toBe(false);
  });

  it('matches the assignment status', () => {
    expect(matchesJournalEntry(entry(), [condition('assignment_status', 'eq', 'open')])).toBe(true);
    expect(matchesJournalEntry(entry(), [condition('assignment_status', 'eq', 'partial')])).toBe(
      false,
    );
  });

  it('links each condition with the ones before it, from left to right', () => {
    const tooLarge = condition('amount', 'gt', '1000');
    const largeEnough = condition('amount', 'gt', '10');
    const missesText = condition('description', 'contains', 'xyz');

    expect(matchesJournalEntry(entry(), [tooLarge, largeEnough])).toBe(false);
    expect(matchesJournalEntry(entry(), [tooLarge, { ...largeEnough, logic: 'or' }])).toBe(true);
    // Read as "(large enough OR misses the text) AND too large", not as "large enough OR (...)".
    expect(
      matchesJournalEntry(entry(), [largeEnough, { ...missesText, logic: 'or' }, tooLarge]),
    ).toBe(false);
  });

  it('ignores the link of the first condition', () => {
    expect(
      matchesJournalEntry(entry(), [
        { ...condition('amount', 'gt', '1000'), logic: 'or' },
        condition('description', 'contains', 'xyz'),
      ]),
    ).toBe(false);
  });

  it('leaves out conditions without a usable value', () => {
    const blank = condition('amount', 'gt', '');
    const invalidDate = condition('booked_at', 'lt', '2025-02-30');
    const largeEnough = condition('amount', 'gt', '10');

    expect(isJournalConditionComplete(blank)).toBe(false);
    expect(matchesJournalEntry(entry(), [blank])).toBe(true);
    expect(buildJournalExpression([blank]).kind).toBe('all');
    // Without the blank one there is no OR: the remaining conditions are AND-linked.
    expect(
      matchesJournalEntry(entry(), [
        condition('amount', 'gt', '1000'),
        { ...blank, logic: 'or' },
        largeEnough,
      ]),
    ).toBe(false);
    expect(matchesJournalEntry(entry(), [invalidDate])).toBe(true);
  });
});

describe('journalQueryKey', () => {
  const amount = { ...condition('amount', 'gt', '100'), id: 'amount' };
  const orderBy = [{ id: 'order', field: 'amount', direction: 'desc' } as const];

  function query(changes: Partial<JournalQuery> = {}): JournalQuery {
    return { filters: [amount], orderBy, ...changes };
  }

  it('is the same for queries that mean the same', () => {
    expect(journalQueryKey(query({ filters: [{ ...amount, id: 'other', value: ' 100 ' }] }))).toBe(
      journalQueryKey(query()),
    );
  });

  it('ignores conditions without a usable value', () => {
    expect(journalQueryKey(query({ filters: [amount, condition('reference', 'contains', '')] }))).toBe(
      journalQueryKey(query()),
    );
  });

  it('differs for every part the query can mean something by', () => {
    const key = journalQueryKey(query());

    expect(journalQueryKey(query({ filters: [] }))).not.toBe(key);
    expect(journalQueryKey(query({ filters: [{ ...amount, logic: 'or' }] }))).not.toBe(key);
    expect(journalQueryKey(query({ filters: [{ ...amount, field: 'booked_at' }] }))).not.toBe(key);
    expect(journalQueryKey(query({ filters: [{ ...amount, comparator: 'lt' }] }))).not.toBe(key);
    expect(journalQueryKey(query({ filters: [{ ...amount, value: '200' }] }))).not.toBe(key);
    expect(journalQueryKey(query({ orderBy: [] }))).not.toBe(key);
    expect(
      journalQueryKey(query({ orderBy: [{ ...orderBy[0], field: 'reference' }] })),
    ).not.toBe(key);
    expect(
      journalQueryKey(query({ orderBy: [{ ...orderBy[0], direction: 'asc' }] })),
    ).not.toBe(key);
  });
});
