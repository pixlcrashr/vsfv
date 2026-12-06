import { parseDateInput } from '../../../shared/utils';
import type { JournalEntry } from './journal-list.data-service';

/**
 * How a filter condition is linked to the conditions before it. The list is
 * evaluated from left to right, so `a AND b OR c` means `(a AND b) OR c`. The
 * link of the first condition has no effect.
 */
export type JournalLogic = 'and' | 'or';

export type JournalComparator = 'eq' | 'ne' | 'lt' | 'lte' | 'gt' | 'gte' | 'contains';

export type JournalSortDirection = 'asc' | 'desc';

/** Fields the API can order journal entries by. */
export type JournalSortField =
  | 'document_date'
  | 'booked_at'
  | 'amount'
  | 'description'
  | 'reference'
  | 'create_time';

export type JournalFilterField =
  | 'document_date'
  | 'booked_at'
  | 'amount'
  | 'description'
  | 'reference'
  | 'debit_account'
  | 'credit_account'
  | 'assignment_status';

export type JournalFilterValueType = 'date' | 'number' | 'text' | 'account' | 'status';

export interface JournalFilterFieldDef {
  id: JournalFilterField;
  valueType: JournalFilterValueType;
  /** Comparators offered for the field, in display order. */
  comparators: readonly JournalComparator[];
  /**
   * The field's name in the filter of the transactions API, if the API can
   * filter on it. Conditions on the other fields only narrow the loaded pages.
   */
  apiField?: string;
}

/**
 * Filterable journal fields. The value type decides which input the field
 * takes; its value is a calendar day (`YYYY-MM-DD`), a number, text, a ledger
 * account code or an assignment status.
 */
export const JOURNAL_FILTER_FIELDS: readonly JournalFilterFieldDef[] = [
  { id: 'document_date', valueType: 'date', comparators: ['eq', 'ne', 'lt', 'lte', 'gt', 'gte'] },
  {
    id: 'booked_at',
    valueType: 'date',
    comparators: ['eq', 'ne', 'lt', 'lte', 'gt', 'gte'],
    apiField: 'booked_at',
  },
  { id: 'amount', valueType: 'number', comparators: ['eq', 'ne', 'lt', 'lte', 'gt', 'gte'] },
  { id: 'description', valueType: 'text', comparators: ['contains', 'eq', 'ne'] },
  { id: 'reference', valueType: 'text', comparators: ['contains', 'eq', 'ne'] },
  {
    id: 'debit_account',
    valueType: 'account',
    comparators: ['eq', 'ne', 'contains'],
    apiField: 'debit_ledger_account',
  },
  {
    id: 'credit_account',
    valueType: 'account',
    comparators: ['eq', 'ne', 'contains'],
    apiField: 'credit_ledger_account',
  },
  // The API only evaluates assignment_status correctly as an equality.
  {
    id: 'assignment_status',
    valueType: 'status',
    comparators: ['eq'],
    apiField: 'assignment_status',
  },
];

const FILTER_FIELDS = new Map(JOURNAL_FILTER_FIELDS.map((field) => [field.id, field]));

export function journalFilterField(field: JournalFilterField): JournalFilterFieldDef {
  return FILTER_FIELDS.get(field)!;
}

export interface JournalFilterCondition {
  /** Identifies the condition in the UI; it is not part of what the condition means. */
  id: string;
  /** Ignored on the first condition. */
  logic: JournalLogic;
  field: JournalFilterField;
  comparator: JournalComparator;
  /** The raw input of the value field. */
  value: string;
}

export interface JournalOrderField {
  /** Identifies the order field in the UI; it is not part of what the field means. */
  id: string;
  field: JournalSortField;
  direction: JournalSortDirection;
}

export interface JournalQuery {
  /** Ordered filter conditions, evaluated as described in {@link JournalLogic}. */
  filters: JournalFilterCondition[];
  /** Ordered sort fields; an earlier field takes precedence over a later one. */
  orderBy: JournalOrderField[];
}

export const EMPTY_JOURNAL_QUERY: JournalQuery = { filters: [], orderBy: [] };

/**
 * A condition without a usable value (empty text, an incomplete date, ...) is
 * left out of the query instead of matching nothing.
 */
export function isJournalConditionComplete(condition: JournalFilterCondition): boolean {
  const value = condition.value.trim();
  if (!value) {
    return false;
  }
  if (condition.field === 'document_date' || condition.field === 'booked_at') {
    return parseDateInput(value) !== null;
  }
  if (condition.field === 'amount') {
    return Number.isFinite(parseFloat(value.replace(',', '.')));
  }
  if (condition.field === 'assignment_status') {
    return ['ignored', 'assigned', 'partial', 'open'].includes(value);
  }
  return true;
}

export function activeJournalConditions(
  conditions: readonly JournalFilterCondition[],
): JournalFilterCondition[] {
  return conditions.filter(isJournalConditionComplete);
}

/** A boolean expression over journal entries. */
export type JournalExpression =
  | { kind: 'all' }
  | { kind: 'condition'; condition: JournalFilterCondition }
  | { kind: 'and' | 'or'; left: JournalExpression; right: JournalExpression };

const ALL: JournalExpression = { kind: 'all' };

/** Folds the complete conditions into the left-to-right expression they describe. */
export function buildJournalExpression(
  conditions: readonly JournalFilterCondition[],
): JournalExpression {
  let expression = ALL;
  for (const condition of activeJournalConditions(conditions)) {
    const leaf: JournalExpression = { kind: 'condition', condition };
    expression = expression.kind === 'all' ? leaf : { kind: condition.logic, left: expression, right: leaf };
  }
  return expression;
}

export function matchesJournalExpression(
  entry: JournalEntry,
  expression: JournalExpression,
): boolean {
  switch (expression.kind) {
    case 'all':
      return true;
    case 'condition':
      return matchesCondition(entry, expression.condition);
    case 'and':
      return (
        matchesJournalExpression(entry, expression.left) &&
        matchesJournalExpression(entry, expression.right)
      );
    case 'or':
      return (
        matchesJournalExpression(entry, expression.left) ||
        matchesJournalExpression(entry, expression.right)
      );
  }
}

export function matchesJournalEntry(
  entry: JournalEntry,
  conditions: readonly JournalFilterCondition[],
): boolean {
  return matchesJournalExpression(entry, buildJournalExpression(conditions));
}

/**
 * Identifies what a query means, ignoring the ids of its conditions and order
 * fields. Queries with the same key return the same pages in the same order.
 */
export function journalQueryKey(query: JournalQuery): string {
  return JSON.stringify([
    activeJournalConditions(query.filters).map((condition) => [
      condition.logic,
      condition.field,
      condition.comparator,
      condition.value.trim(),
    ]),
    query.orderBy.map((orderField) => [orderField.field, orderField.direction]),
  ]);
}

function matchesCondition(entry: JournalEntry, condition: JournalFilterCondition): boolean {
  const value = condition.value.trim();
  switch (condition.field) {
    case 'document_date':
      return matchesDay(condition.comparator, entry.documentDate, value);
    case 'booked_at':
      return matchesDay(condition.comparator, entry.bookedAt, value);
    case 'amount':
      return matchesNumber(condition.comparator, parseFloat(entry.amount), value);
    case 'description':
      return matchesText(condition.comparator, entry.description, value);
    case 'reference':
      return matchesText(condition.comparator, entry.reference, value);
    case 'debit_account':
      return matchesAccount(
        condition.comparator,
        entry.debitAccountCode,
        entry.debitAccountName,
        value,
      );
    case 'credit_account':
      return matchesAccount(
        condition.comparator,
        entry.creditAccountCode,
        entry.creditAccountName,
        value,
      );
    case 'assignment_status':
      return entry.assignmentStatus === value;
  }
}

/** Compares the calendar day of `date` with the day given as `YYYY-MM-DD`. */
function matchesDay(comparator: JournalComparator, date: Date, value: string): boolean {
  const day = parseDateInput(value);
  if (!day) {
    return true;
  }
  // Days are taken in local time, like the dates shown in the list.
  const actual = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const expected = day.getTime();
  switch (comparator) {
    case 'eq':
      return actual === expected;
    case 'ne':
      return actual !== expected;
    case 'lt':
      return actual < expected;
    case 'lte':
      return actual <= expected;
    case 'gt':
      return actual > expected;
    case 'gte':
      return actual >= expected;
    default:
      return true;
  }
}

function matchesNumber(comparator: JournalComparator, actual: number, value: string): boolean {
  const expected = parseFloat(value.replace(',', '.'));
  switch (comparator) {
    case 'eq':
      return actual === expected;
    case 'ne':
      return actual !== expected;
    case 'lt':
      return actual < expected;
    case 'lte':
      return actual <= expected;
    case 'gt':
      return actual > expected;
    case 'gte':
      return actual >= expected;
    default:
      return true;
  }
}

/** `contains` ignores case; `eq` and `ne` compare the text exactly. */
function matchesText(comparator: JournalComparator, actual: string, value: string): boolean {
  switch (comparator) {
    case 'contains':
      return actual.toLowerCase().includes(value.toLowerCase());
    case 'eq':
      return actual === value;
    case 'ne':
      return actual !== value;
    default:
      return true;
  }
}

/** `eq` and `ne` compare the account code; `contains` searches code and name. */
function matchesAccount(
  comparator: JournalComparator,
  code: string,
  name: string,
  value: string,
): boolean {
  switch (comparator) {
    case 'contains':
      return `${code} ${name}`.toLowerCase().includes(value.toLowerCase());
    case 'eq':
      return code === value;
    case 'ne':
      return code !== value;
    default:
      return true;
  }
}
