import { Injectable, inject } from '@angular/core';
import { Observable, EMPTY, combineLatest, forkJoin, map, of, switchMap, expand, reduce, catchError, from, concatMap } from 'rxjs';
import { TransactionServiceService } from '../../api/services/transaction-service.service';
import { TransactionAssignmentServiceService } from '../../api/services/transaction-assignment-service.service';
import { LedgerAccountServiceService } from '../../api/services/ledger-account-service.service';
import { AccountServiceService } from '../../api/services/account-service.service';
import { V1Transaction } from '../../api/models/v1transaction';
import { V1TransactionAssignment } from '../../api/models/v1transaction-assignment';
import { V1LedgerAccount } from '../../api/models/v1ledger-account';
import { V1Account } from '../../api/models/v1account';
import {
  JournalListDataService,
  JournalEntry,
  JournalAssignmentStatus,
  JournalAccountAssignment,
} from '../../../app/routes/journal/journal-list/journal-list.data-service';
import {
  EMPTY_JOURNAL_QUERY,
  JournalExpression,
  JournalFilterCondition,
  JournalQuery,
  activeJournalConditions,
  buildJournalExpression,
  journalFilterField,
  matchesJournalExpression,
  type JournalFilterFieldDef,
} from '../../../app/routes/journal/journal-list/journal-list.query';
import { parseDateInput } from '../../../app/shared/utils';
import { extractUidFromResourceName } from './_mappers';

/**
 * Number of assignment-list requests issued in parallel. Each request is for a
 * single transaction, so this controls the maximum concurrent HTTP connections
 * open while loading assignments for a journal page.
 */
const ASSIGNMENT_BATCH_SIZE = 20;

/**
 * Maximum number of ledger-account resource names sent in a single batchGet
 * request. The server enforces a limit on the number of names per request;
 * chunking keeps the client within that bound.
 */
const LEDGER_ACCOUNT_BATCH_SIZE = 20;

/** One node of the AIP-160 filter expression sent to the API. */
export type JournalApiExpression =
  | { kind: 'comparison'; field: string; operator: '=' | '!=' | '<' | '>='; value: string }
  | { kind: 'and' | 'or'; parts: JournalApiExpression[] };

/** Looks up the resource name of a ledger account by its code; `undefined` if the API knows none. */
export type LedgerAccountNameResolver = (code: string) => string | undefined;

/**
 * The API's filter parser rejects expressions in which AND and OR alternate
 * on more than three levels.
 */
const MAX_API_FILTER_NESTING = 3;

const ALL: JournalExpression = { kind: 'all' };

type QueryBranch = {
  /** What is left to evaluate on the client once `api` was applied. */
  residual: JournalExpression;
  /** The branch as a client-side expression, for when an enclosing OR drops `api`. */
  whole: JournalExpression;
} & (
  | {
      /** The most restrictive expression the API evaluates correctly for the branch. */
      api: JournalApiExpression;
      /** Whether `api` means the same as the branch: always, or only while AND-linked to the top. */
      exact: 'yes' | 'and';
    }
  | { api?: JournalApiExpression; exact: 'no' }
);

function comparison(
  field: string,
  operator: '=' | '!=' | '<' | '>=',
  value: string,
): JournalApiExpression {
  return { kind: 'comparison', field, operator, value };
}

/**
 * The API expression for one condition, or `undefined` if the API cannot
 * evaluate it; {@link JournalFilterFieldDef.apiField} says which it can.
 */
function apiExpressionFor(
  condition: JournalFilterCondition,
  resolveLedgerAccountName: LedgerAccountNameResolver,
): JournalApiExpression | undefined {
  const { apiField, valueType } = journalFilterField(condition.field);
  if (!apiField) {
    return undefined;
  }
  const value = condition.value.trim();

  switch (valueType) {
    case 'date': {
      // The API compares dates as timestamps, so a calendar day becomes the half-open range around it.
      const day = parseDateInput(value);
      if (!day) {
        return undefined;
      }
      const start = day.toISOString();
      const end = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).toISOString();
      switch (condition.comparator) {
        case 'eq':
          return { kind: 'and', parts: [comparison(apiField, '>=', start), comparison(apiField, '<', end)] };
        case 'ne':
          return { kind: 'or', parts: [comparison(apiField, '<', start), comparison(apiField, '>=', end)] };
        case 'lt':
          return comparison(apiField, '<', start);
        case 'lte':
          return comparison(apiField, '<', end);
        case 'gt':
          return comparison(apiField, '>=', end);
        case 'gte':
          return comparison(apiField, '>=', start);
        default:
          return undefined;
      }
    }
    case 'account': {
      // The API matches accounts by ledger account resource name; a code alone means nothing to it.
      if (condition.comparator === 'contains') {
        return undefined;
      }
      const name = resolveLedgerAccountName(value);
      if (!name) {
        return undefined;
      }
      return comparison(apiField, condition.comparator === 'eq' ? '=' : '!=', name);
    }
    case 'status':
      return condition.comparator === 'eq' ? comparison(apiField, '=', value) : undefined;
    default:
      return undefined;
  }
}

/** Joins two client-side expressions, leaving out sides that always match. */
function link(
  kind: 'and' | 'or',
  left: JournalExpression,
  right: JournalExpression,
): JournalExpression {
  if (left.kind === 'all') {
    return kind === 'and' ? right : ALL;
  }
  if (right.kind === 'all') {
    return kind === 'and' ? left : ALL;
  }
  return { kind, left, right };
}

/** Replaces the given conditions with a match-all expression and drops what that makes redundant. */
function without(
  expression: JournalExpression,
  pushed: Set<JournalFilterCondition>,
): JournalExpression {
  switch (expression.kind) {
    case 'all':
      return ALL;
    case 'condition':
      return pushed.has(expression.condition) ? ALL : expression;
    case 'and':
    case 'or':
      return link(expression.kind, without(expression.left, pushed), without(expression.right, pushed));
  }
}

/**
 * Divides an expression into what the API can evaluate and what the client
 * has to evaluate on the loaded pages in addition.
 *
 * The API must only ever receive an expression that is true for every entry
 * the whole expression is true for, otherwise entries would go missing. That
 * rules out an OR unless the API evaluates both of its sides exactly.
 */
function split(
  expression: JournalExpression,
  resolveLedgerAccountName: LedgerAccountNameResolver,
): QueryBranch {
  if (expression.kind === 'all') {
    return { exact: 'no', residual: ALL, whole: ALL };
  }
  if (expression.kind === 'condition') {
    const whole: JournalExpression = expression;
    const api = apiExpressionFor(expression.condition, resolveLedgerAccountName);
    if (!api) {
      return { exact: 'no', residual: whole, whole };
    }
    // The API takes assignment_status out of the expression and ANDs it at the top, whatever
    // surrounds it, so it only means the same thing while no OR encloses it.
    return {
      api,
      exact: expression.condition.field === 'assignment_status' ? 'and' : 'yes',
      residual: ALL,
      whole,
    };
  }

  const left = split(expression.left, resolveLedgerAccountName);
  const right = split(expression.right, resolveLedgerAccountName);
  const whole: JournalExpression = { kind: expression.kind, left: left.whole, right: right.whole };

  if (expression.kind === 'or') {
    if (left.exact === 'yes' && right.exact === 'yes') {
      return { api: { kind: 'or', parts: [left.api, right.api] }, exact: 'yes', residual: ALL, whole };
    }
    // Sending one side alone would drop the entries that only the other side matches, so the
    // client evaluates the whole OR.
    return { exact: 'no', residual: whole, whole };
  }

  const residual = link('and', left.residual, right.residual);
  if (left.exact === 'no' || right.exact === 'no') {
    const apis = [left.api, right.api].filter((api): api is JournalApiExpression => api !== undefined);
    return {
      exact: 'no',
      api: apis.length === 0 ? undefined : apis.length === 1 ? apis[0] : { kind: 'and', parts: apis },
      residual,
      whole,
    };
  }
  return {
    api: { kind: 'and', parts: [left.api, right.api] },
    exact: left.exact === 'and' || right.exact === 'and' ? 'and' : 'yes',
    residual,
    whole,
  };
}

/**
 * Fallback for expressions nested too deeply for the API: only the run of
 * conditions at the end of the list that are AND-linked all the way up is
 * sent, which is always a flat conjunction.
 */
function splitTrailingConjunction(
  conditions: readonly JournalFilterCondition[],
  resolveLedgerAccountName: LedgerAccountNameResolver,
): { filter?: string; residual: JournalExpression } {
  const active = activeJournalConditions(conditions);
  const pushed = new Set<JournalFilterCondition>();
  const parts: JournalApiExpression[] = [];
  for (let i = active.length - 1; i >= 0 && (i === 0 || active[i].logic === 'and'); i--) {
    const api = apiExpressionFor(active[i], resolveLedgerAccountName);
    if (api) {
      parts.unshift(api);
      pushed.add(active[i]);
    }
  }
  return {
    filter: parts.length === 0 ? undefined : render({ kind: 'and', parts }),
    residual: without(buildJournalExpression(active), pushed),
  };
}

/** Level of the most deeply nested node, counted the way the API's filter parser counts it. */
function deepestNesting(
  expression: JournalApiExpression,
  level: number,
  parent?: 'and' | 'or',
): number {
  if (expression.kind === 'comparison') {
    return level;
  }
  // Nested AND/OR chains of one kind are flattened without counting as nesting.
  const childLevel = expression.kind === parent ? level : level + 1;
  return Math.max(
    level,
    ...expression.parts.map((part) => deepestNesting(part, childLevel, expression.kind)),
  );
}

function render(expression: JournalApiExpression, parent?: 'and' | 'or'): string {
  if (expression.kind === 'comparison') {
    return `${expression.field} ${expression.operator} ${quoteAip160(expression.value)}`;
  }
  const text = expression.parts.map((part) => render(part, expression.kind)).join(expression.kind === 'and' ? ' AND ' : ' OR ');
  // Parentheses keep the left-to-right meaning of the condition list, whatever the API's
  // precedence; they are only needed around a group of the other kind.
  return parent !== undefined && parent !== expression.kind ? `(${text})` : text;
}

function quoteAip160(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * Maps a query onto the parameters of the transactions list call.
 *
 * `filter` only contains what the API evaluates correctly: the other
 * conditions are returned as `residual`, which narrows each loaded page on
 * the client. Entries the API returns but the residual drops make pages
 * shorter than `pageSize` and leave `total` counting more entries than are
 * shown.
 */
export function buildTransactionListParams(
  query: JournalQuery,
  resolveLedgerAccountName: LedgerAccountNameResolver,
): { filter?: string; orderBy?: string; residual: JournalExpression } {
  const expression = buildJournalExpression(query.filters);
  let params: { filter?: string; residual: JournalExpression };

  const branch = split(expression, resolveLedgerAccountName);
  if (branch.api && deepestNesting(branch.api, 0) <= MAX_API_FILTER_NESTING) {
    params = { filter: render(branch.api), residual: branch.residual };
  } else {
    params = splitTrailingConjunction(query.filters, resolveLedgerAccountName);
  }

  return {
    ...params,
    // Without order fields the API defaults to document date descending.
    orderBy: query.orderBy.length === 0 ? undefined : query.orderBy.map((orderField) => `${orderField.field} ${orderField.direction}`).join(', '),
  };
}

/** Codes of the conditions the API filters by ledger account resource name. */
function ledgerAccountCodesToResolve(conditions: readonly JournalFilterCondition[]): string[] {
  const codes = new Set<string>();
  for (const condition of activeJournalConditions(conditions)) {
    if (
      journalFilterField(condition.field).valueType === 'account' &&
      condition.comparator !== 'contains'
    ) {
      codes.add(condition.value.trim());
    }
  }
  return [...codes];
}

@Injectable()
export class HttpJournalListDataService extends JournalListDataService {
  private readonly txnSvc = inject(TransactionServiceService);
  private readonly assignmentSvc = inject(TransactionAssignmentServiceService);
  private readonly ledgerAccountSvc = inject(LedgerAccountServiceService);
  private readonly accountSvc = inject(AccountServiceService);

  listTransactions(
    organizationId: string,
    pageSize: number,
    pageToken: string | undefined,
    query: JournalQuery = EMPTY_JOURNAL_QUERY,
  ): Observable<{ entries: JournalEntry[]; total: number; nextPageToken?: string }> {
    const parent = `organizations/${organizationId}`;

    return this.resolveLedgerAccountNames(parent, query.filters).pipe(
      switchMap((accountNames) => {
        const params = buildTransactionListParams(
          query,
          (code) => accountNames.get(code),
        );

        // The sort order must stay stable across pages for the cursor pagination.
        return this.loadPage(parent, pageSize, pageToken, params);
      }),
    );
  }

  private resolveLedgerAccountNames(
    parent: string,
    conditions: readonly JournalFilterCondition[],
  ): Observable<Map<string, string | undefined>> {
    const codes = ledgerAccountCodesToResolve(conditions);
    if (codes.length === 0) {
      return of(new Map());
    }
    // forkJoin completes without a result for an empty list, hence the case above.
    return forkJoin(
      codes.map((code) =>
        this.ledgerAccountName(parent, code).pipe(map((name) => [code, name] as const)),
      ),
    ).pipe(map((entries) => new Map(entries)));
  }

  private ledgerAccountName(parent: string, code: string): Observable<string | undefined> {
    return this.ledgerAccountSvc
      .LedgerAccountServiceListLedgerAccounts({ parent, pageSize: 1, filter: `code=${quoteAip160(code)}` })
      .pipe(
        map((response) => response.ledger_accounts?.[0]?.name),
        // An unknown or unreachable ledger account leaves its condition to the client.
        catchError(() => of(undefined)),
      );
  }

  private loadPage(
    parent: string,
    pageSize: number,
    pageToken: string | undefined,
    params: { filter?: string; orderBy?: string; residual: JournalExpression },
  ): Observable<{ entries: JournalEntry[]; total: number; nextPageToken?: string }> {
    return this.txnSvc
      .TransactionServiceListTransactions({
        parent,
        pageSize,
        pageToken,
        orderBy: params.orderBy,
        filter: params.filter,
      })
      .pipe(
        switchMap((txnResp) => {
          const transactions = txnResp.transactions ?? [];
          const total = Number(txnResp.total_size ?? 0);
          const nextPageToken = txnResp.next_page_token;

          if (transactions.length === 0) {
            return of({
              transactions,
              ledgerAccountsMap: new Map<string, V1LedgerAccount>(),
              accountsMap: new Map<string, V1Account>(),
              assignmentsByTxn: new Map<string, V1TransactionAssignment[]>(),
              total,
              nextPageToken,
            });
          }

          const ledgerAccountNames = this.collectLedgerAccountNames(transactions);

          // Chunk the ledger-account names into groups of at most
          // LEDGER_ACCOUNT_BATCH_SIZE to stay within the server's per-request
          // name limit.
          const ledgerAccountChunks: string[][] = [];
          for (let i = 0; i < ledgerAccountNames.length; i += LEDGER_ACCOUNT_BATCH_SIZE) {
            ledgerAccountChunks.push(ledgerAccountNames.slice(i, i + LEDGER_ACCOUNT_BATCH_SIZE));
          }

          return combineLatest([
            of(transactions),
            ledgerAccountChunks.length > 0
              ? combineLatest(
                  ledgerAccountChunks.map((chunk) =>
                    this.ledgerAccountSvc.LedgerAccountServiceBatchGetLedgerAccounts({
                      parent,
                      names: chunk,
                    }).pipe(
                      map((resp) => resp.ledger_accounts ?? []),
                      catchError(() => of<V1LedgerAccount[]>([])),
                    ),
                  ),
                ).pipe(
                  map((chunks) => {
                    const map = new Map<string, V1LedgerAccount>();
                    for (const accounts of chunks) {
                      for (const a of accounts) {
                        const uid = a.uid ?? '';
                        if (uid) {
                          map.set(uid, a);
                        }
                      }
                    }
                    return map;
                  }),
                )
              : of(new Map<string, V1LedgerAccount>()),
            this.loadAllAccounts(parent),
            this.loadAssignmentsForTransactions(transactions),
          ]).pipe(
            map(([transactions, ledgerAccountsMap, accountsMap, assignmentsByTxn]) => ({
              transactions,
              ledgerAccountsMap,
              accountsMap,
              assignmentsByTxn,
              total,
              nextPageToken,
            })),
          );
        }),
        map(({ transactions, ledgerAccountsMap, accountsMap, assignmentsByTxn, total, nextPageToken }) => {
          const entries: JournalEntry[] = transactions.map((t) => {
            const debitUid = t.debit_ledger_account?.split('/').pop() ?? '';
            const creditUid = t.credit_ledger_account?.split('/').pop() ?? '';
            const debitAcct = ledgerAccountsMap.get(debitUid);
            const creditAcct = ledgerAccountsMap.get(creditUid);

            const rawAssignments = assignmentsByTxn.get(t.name ?? '') ?? [];
            const amount = t.amount?.value ?? '';

            const assignments: JournalAccountAssignment[] = rawAssignments.map((a) => {
              const accountUid = extractUidFromResourceName(a.account ?? '');
              const acct = accountsMap.get(accountUid);
              return {
                id: a.uid ?? '',
                accountId: accountUid,
                accountCode: acct?.display_code ?? '',
                accountFullCode: acct?.display_full_code ?? acct?.display_code ?? '',
                accountName: acct?.display_name ?? '',
                value: a.value?.value ?? '',
              };
            });

            return {
              id: t.uid ?? '',
              documentDate: new Date(t.document_date),
              bookedAt: new Date(t.booked_at),
              amount,
              reference: t.reference ?? '',
              debitAccountCode: debitAcct?.code ?? '',
              debitAccountName: debitAcct?.display_name ?? '',
              creditAccountCode: creditAcct?.code ?? '',
              creditAccountName: creditAcct?.display_name ?? '',
              description: t.description ?? '',
              assignmentStatus: this.deriveAssignmentStatus(amount, assignments),
              accountAssignments: assignments,
            };
          });

          // The API evaluates everything in `filter`; what it could not is
          // evaluated here, on the loaded page only.
          let filtered = entries;
          if (params.residual.kind !== 'all') {
            filtered = filtered.filter((entry) => matchesJournalExpression(entry, params.residual));
          }

          return {
            entries: filtered,
            total,
            nextPageToken,
          };
        }),
      );
  }

  private collectLedgerAccountNames(transactions: V1Transaction[]): string[] {
    const seen = new Set<string>();
    const names: string[] = [];
    for (const t of transactions) {
      for (const name of [t.debit_ledger_account, t.credit_ledger_account]) {
        if (name && !seen.has(name)) {
          seen.add(name);
          names.push(name);
        }
      }
    }
    return names;
  }

  private loadAllAccounts(parent: string): Observable<Map<string, V1Account>> {
    return this.accountSvc.AccountServiceListAccounts({ parent, pageSize: 100, showDeleted: false }).pipe(
      expand((resp) =>
        resp.next_page_token
          ? this.accountSvc.AccountServiceListAccounts({
              parent,
              pageSize: 100,
              pageToken: resp.next_page_token,
              showDeleted: false,
            })
          : EMPTY,
      ),
      reduce((all: V1Account[], resp) => all.concat(resp.accounts ?? []), []),
      map((accounts) => {
        const map = new Map<string, V1Account>();
        for (const a of accounts) {
          const uid = a.uid ?? '';
          if (uid) {
            map.set(uid, a);
          }
        }
        return map;
      }),
      catchError(() => of(new Map<string, V1Account>())),
    );
  }

  private loadAssignmentsForTransactions(
    transactions: V1Transaction[],
  ): Observable<Map<string, V1TransactionAssignment[]>> {
    if (transactions.length === 0) {
      return of(new Map<string, V1TransactionAssignment[]>());
    }

    const txnNames = transactions.map((t) => t.name ?? '').filter((n) => n.length > 0);

    // One request per transaction. They are chunked and processed sequentially
    // so the browser does not open too many parallel HTTP connections.
    const chunks: string[][] = [];
    for (let i = 0; i < txnNames.length; i += ASSIGNMENT_BATCH_SIZE) {
      chunks.push(txnNames.slice(i, i + ASSIGNMENT_BATCH_SIZE));
    }

    if (chunks.length === 0) {
      return of(new Map<string, V1TransactionAssignment[]>());
    }

    const loadAssignmentsForTxn = (txnName: string) =>
      this.assignmentSvc
        .TransactionAssignmentServiceListTransactionAssignments({
          parent1: txnName,
          pageSize: 100,
        })
        .pipe(
          expand((resp) =>
            resp.next_page_token
              ? this.assignmentSvc.TransactionAssignmentServiceListTransactionAssignments({
                  parent1: txnName,
                  pageSize: 100,
                  pageToken: resp.next_page_token,
                })
              : EMPTY,
          ),
          reduce((all: V1TransactionAssignment[], resp) => all.concat(resp.assignments ?? []), []),
          catchError(() => of<V1TransactionAssignment[]>([])),
        );

    return from(chunks).pipe(
      concatMap((chunk) =>
        combineLatest(chunk.map((txnName) => loadAssignmentsForTxn(txnName))).pipe(
          map((chunkResults) => chunkResults.flat()),
        ),
      ),
      reduce((all: V1TransactionAssignment[], chunkAssignments) => all.concat(chunkAssignments), []),
      map((assignments) => {
        const result = new Map<string, V1TransactionAssignment[]>();
        for (const a of assignments) {
          const txnName = a.transaction ?? '';
          const list = result.get(txnName) ?? [];
          list.push(a);
          result.set(txnName, list);
        }
        return result;
      }),
    );
  }

  private deriveAssignmentStatus(
    amount: string,
    assignments: JournalAccountAssignment[],
  ): JournalAssignmentStatus {
    if (assignments.length === 0) {
      return 'open';
    }
    const total = parseFloat(amount);
    const assigned = assignments.reduce(
      (sum, a) => sum + parseFloat(a.value || '0'),
      0,
    );
    if (total > 0 && Math.abs(assigned - total) < 0.01) {
      return 'assigned';
    }
    return 'partial';
  }
}
