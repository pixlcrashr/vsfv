import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { EMPTY, Observable, combineLatest, expand, map, toArray } from 'rxjs';
import { AccountGroupServiceService } from '../../api/services/account-group-service.service';
import { AccountGroupAssignmentServiceService } from '../../api/services/account-group-assignment-service.service';
import { AccountServiceService } from '../../api/services/account-service.service';
import { BudgetServiceService } from '../../api/services/budget-service.service';
import { BudgetRevisionServiceService } from '../../api/services/budget-revision-service.service';
import { BudgetAccountValueServiceService } from '../../api/services/budget-account-value-service.service';
import { AccountGroupStats, Budget, BudgetTag } from '../../../app/shared/models';
import { AccountGroupStatsDataService } from '../../../app/routes/account-groups/account-group-stats/account-group-stats.data-service';
import { extractUidFromResourceName, mapApiAccountGroupAssignment, mapApiBudget, mapApiBudgetTag } from './_mappers';
import { naturalCompare } from '../../../app/shared/utils/account-sort.utils';

/** A per-account monetary value map: account UUID → value string. */
type AccountValues = Map<string, string>;

@Injectable()
export class HttpAccountGroupStatsDataService extends AccountGroupStatsDataService {
  private readonly http = inject(HttpClient);
  private readonly groupSvc = inject(AccountGroupServiceService);
  private readonly assignmentSvc = inject(AccountGroupAssignmentServiceService);
  private readonly accountSvc = inject(AccountServiceService);
  private readonly budgetSvc = inject(BudgetServiceService);
  private readonly revisionSvc = inject(BudgetRevisionServiceService);
  private readonly budgetValueSvc = inject(BudgetAccountValueServiceService);

  private groupName(organizationId: string, uid: string): string {
    return `organizations/${organizationId}/accountGroups/${uid}`;
  }

  listBudgets(organizationId: string): Observable<Budget[]> {
    return this.budgetSvc.BudgetServiceListBudgets({ parent: `organizations/${organizationId}`, pageSize: 100 }).pipe(
      map((resp) => (resp.budgets ?? []).map(mapApiBudget)),
    );
  }

  listBudgetRevisions(organizationId: string, budgetId: string): Observable<BudgetTag[]> {
    return this.revisionSvc.BudgetRevisionServiceListBudgetRevisions({
      parent: `organizations/${organizationId}/budgets/${budgetId}`,
      pageSize: 100, // server maximum; anything larger is clamped
      orderBy: 'date desc',
    }).pipe(
      map((resp) => (resp.revisions ?? []).map(mapApiBudgetTag)),
    );
  }

  getGroupStats(organizationId: string, groupId: string, budgetId: string): Observable<AccountGroupStats> {
    return this.fetchStats(organizationId, groupId, budgetId, '');
  }

  getGroupStatsByRevision(organizationId: string, groupId: string, budgetId: string, budgetRevisionId: string): Observable<AccountGroupStats> {
    return this.fetchStats(organizationId, groupId, budgetId, budgetRevisionId);
  }

  /**
   * Builds the group stats from the group's assignments plus the account
   * values of the given budget revision. Without a revision id the current
   * (live) budget account values are used.
   */
  private fetchStats(organizationId: string, groupId: string, budgetId: string, revisionId: string): Observable<AccountGroupStats> {
    const groupName = this.groupName(organizationId, groupId);
    const budgetName = `organizations/${organizationId}/budgets/${budgetId}`;

    return combineLatest([
      this.groupSvc.AccountGroupServiceGetAccountGroup(groupName),
      this.assignmentSvc.AccountGroupAssignmentServiceListAccountGroupAssignments({ parent: groupName, pageSize: 100 }),
      this.accountSvc.AccountServiceListAccounts({ parent: `organizations/${organizationId}`, pageSize: 100, showDeleted: false }),
      revisionId
        ? this.listRevisionAccountValues(organizationId, budgetId, revisionId)
        : this.listBudgetAccountValues(budgetName),
      this.listBudgetActualAccountValues(organizationId, budgetId),
    ]).pipe(
      map(([group, assignmentsResp, accountsResp, targets, actuals]) => {
        const accountsMap = new Map(
          (accountsResp.accounts ?? []).map((a) => [a.uid ?? '', a]),
        );
        const accounts = (assignmentsResp.assignments ?? []).map((a) => {
          const acct = accountsMap.get(a.account_id);
          const assignment = mapApiAccountGroupAssignment(
            a,
            acct?.display_name ?? '',
            acct?.display_code ?? '',
          );
          return {
            ...assignment,
            targetValue: targets.get(a.account_id) ?? '0',
            actualValue: actuals.get(a.account_id) ?? '0',
          };
        });
        accounts.sort((a, b) => naturalCompare(a.accountCode, b.accountCode));

        // Soll (S) assignments reduce the group totals; additions and
        // informational accounts count positively.
        const signOf = (operation: string): number => (operation === 'S' ? -1 : 1);
        const targetValue = accounts.reduce((sum, a) => sum + signOf(a.operation) * parseFloat(a.targetValue), 0).toFixed(2);
        const actualValue = accounts.reduce((sum, a) => sum + signOf(a.operation) * parseFloat(a.actualValue), 0).toFixed(2);

        return {
          id: group.uid ?? '',
          name: group.display_name,
          targetValue,
          actualValue,
          transactionCount: 0,
          accounts,
        };
      }),
    );
  }

  /** Lists the current (live) account values of a budget, paged. */
  private listBudgetAccountValues(budgetName: string): Observable<AccountValues> {
    const pageSize = 500; // server maximum; anything larger is clamped

    const fetchPage = (pageToken?: string) =>
      this.budgetValueSvc.BudgetAccountValueServiceListBudgetAccountValues({ parent: budgetName, pageSize, pageToken });

    return fetchPage(undefined).pipe(
      expand((resp) => {
        const next = resp.next_page_token;
        return next ? fetchPage(next) : EMPTY;
      }),
      map((resp) => resp.account_values ?? []),
      toArray(),
      map((pages) => toAccountValues(pages.flat())),
    );
  }

  /**
   * Lists the account values captured in a budget revision, paged. The URL is
   * built manually because the generated client URL-encodes the slashes in
   * the parent resource name, which breaks the grpc-gateway routing (same as
   * the matrix target/actual value lists).
   */
  private listRevisionAccountValues(organizationId: string, budgetId: string, revisionId: string): Observable<AccountValues> {
    const parent = `organizations/${organizationId}/budgets/${budgetId}/revisions/${revisionId}`;
    const baseUrl = this.budgetValueSvc.rootUrl;

    return this.listAllPagedManual(`${baseUrl}/v1/${parent}/accountValues`, 'account_values').pipe(
      map((values) => toAccountValues(values as Array<{ account?: string; value?: { value?: string } }>)),
    );
  }

  /** Lists the actual (transaction-derived) account values of a budget, paged. */
  private listBudgetActualAccountValues(organizationId: string, budgetId: string): Observable<AccountValues> {
    const baseUrl = this.budgetValueSvc.rootUrl;

    return this.listAllPagedManual(`${baseUrl}/v1/organizations/${organizationId}/budgets/${budgetId}/actualAccountValues`, 'actual_account_values').pipe(
      map((values) => toAccountValues(values as Array<{ account?: string; value?: { value?: string } }>)),
    );
  }

  /**
   * Fetches all pages of a paged value listing behind a manually built URL.
   * The response key selects the entries field (account_values /
   * actual_account_values).
   */
  private listAllPagedManual(url: string, responseKey: string): Observable<unknown[]> {
    const pageSize = 500; // server maximum

    const fetchPage = (pageToken?: string) => {
      let params = new HttpParams().set('page_size', pageSize.toString());
      if (pageToken) {
        params = params.set('page_token', pageToken);
      }
      return this.http.get<Record<string, unknown>>(url, { params }).pipe(
        map((resp) => ({
          entries: (resp[responseKey] as unknown[] | undefined) ?? [],
          nextPageToken: resp['next_page_token'] as string | undefined,
        })),
      );
    };

    return fetchPage(undefined).pipe(
      expand((resp) => (resp.nextPageToken ? fetchPage(resp.nextPageToken) : EMPTY)),
      map((resp) => resp.entries),
      toArray(),
      map((pages) => pages.flat()),
    );
  }
}

/** Indexes value entries by account UUID. */
function toAccountValues(values: Array<{ account?: string; value?: { value?: string } }>): AccountValues {
  const result: AccountValues = new Map();
  for (const v of values) {
    const accountId = extractUidFromResourceName(v.account ?? '');
    if (accountId) {
      result.set(accountId, v.value?.value ?? '0');
    }
  }
  return result;
}
