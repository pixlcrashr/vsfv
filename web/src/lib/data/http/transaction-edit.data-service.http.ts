import { Injectable, inject } from '@angular/core';
import { Observable, EMPTY, combineLatest, map, switchMap, catchError, of, expand, reduce, toArray } from 'rxjs';
import { HttpClient, HttpParams } from '@angular/common/http';
import { TransactionServiceService } from '../../api/services/transaction-service.service';
import { TransactionAssignmentServiceService } from '../../api/services/transaction-assignment-service.service';
import { LedgerAccountServiceService } from '../../api/services/ledger-account-service.service';
import { LedgerYearServiceService } from '../../api/services/ledger-year-service.service';
import { AccountServiceService } from '../../api/services/account-service.service';
import { ReservationServiceService } from '../../api/services/reservation-service.service';
import { Transaction, Account, TransactionAssignment } from '../../../app/shared/models';
import { TransactionEditDataService, CreateAssignmentParams, UpdateAssignmentParams, TransactionReservationOption } from '../../../app/routes/transactions/transaction-edit/transaction-edit.data-service';
import { V1Account } from '../../api/models/v1account';
import { extractUidFromResourceName, mapApiAccount, mapApiTransaction, mapApiTransactionAssignment } from './_mappers';

@Injectable()
export class HttpTransactionEditDataService extends TransactionEditDataService {
  private readonly http = inject(HttpClient);
  private readonly txnSvc = inject(TransactionServiceService);
  private readonly assignmentSvc = inject(TransactionAssignmentServiceService);
  private readonly ledgerAccountSvc = inject(LedgerAccountServiceService);
  private readonly ledgerYearSvc = inject(LedgerYearServiceService);
  private readonly accountSvc = inject(AccountServiceService);
  private readonly reservationSvc = inject(ReservationServiceService);

  private txnName(organizationId: string, uid: string): string {
    return `organizations/${organizationId}/transactions/${uid}`;
  }

  getTransaction(organizationId: string, id: string): Observable<Transaction> {
    const txnName = this.txnName(organizationId, id);
    const parent = `organizations/${organizationId}`;

    return this.txnSvc.TransactionServiceGetTransaction(txnName).pipe(
      switchMap((txn) => {
        const bookedYear = new Date(txn.booked_at).getFullYear();

        return combineLatest([
          this.assignmentSvc.TransactionAssignmentServiceListTransactionAssignments({ parent1: txnName, pageSize: 100 }),
          this.ledgerAccountSvc.LedgerAccountServiceListLedgerAccounts({ parent, pageSize: 100 }),
          this.loadAllAccounts(parent),
          this.ledgerYearSvc.LedgerYearServiceListLedgerYears({ parent, pageSize: 2, filter: `year=${bookedYear}` }).pipe(
            catchError(() => of({ ledger_years: [] })),
          ),
        ]).pipe(
          map(([assignmentsResp, ledgerAccountsResp, accounts, ledgerYearsResp]) => {
            const ledgerAccountsMap = new Map(
              (ledgerAccountsResp.ledger_accounts ?? []).map((a) => [a.uid ?? '', a]),
            );
            const accountsMap = new Map(
              accounts.map((a) => [extractUidFromResourceName(a.name ?? '') || (a.uid ?? ''), a]),
            );

            const debitUid = txn.debit_ledger_account?.split('/').pop() ?? '';
            const creditUid = txn.credit_ledger_account?.split('/').pop() ?? '';

            const debitLedgerAccount = ledgerAccountsMap.get(debitUid);
            const creditLedgerAccount = ledgerAccountsMap.get(creditUid);

            const assignments = (assignmentsResp.assignments ?? []).map((a) => {
              const accountUid = a.account?.split('/').pop() ?? '';
              const acct = accountsMap.get(accountUid);
              return mapApiTransactionAssignment(
                a,
                acct?.display_code ?? '',
                acct?.display_name ?? '',
              );
            });

            const ledgerYear = ledgerYearsResp.ledger_years?.find((y) => y.year === bookedYear);
            const isLedgerClosed = ledgerYear?.is_closed ?? false;

            return mapApiTransaction(
              txn,
              debitLedgerAccount?.code ?? '',
              debitLedgerAccount?.display_name ?? '',
              creditLedgerAccount?.code ?? '',
              creditLedgerAccount?.display_name ?? '',
              assignments,
              isLedgerClosed,
            );
          }),
        );
      }),
    );
  }

  listAvailableAccounts(organizationId: string): Observable<Account[]> {
    return this.loadAllAccounts(`organizations/${organizationId}`).pipe(
      map((accounts) => accounts.map(mapApiAccount)),
    );
  }

  listReservations(organizationId: string): Observable<TransactionReservationOption[]> {
    // The URL is built manually because the generated client URL-encodes the
    // slashes in the parent resource name, which breaks the grpc-gateway
    // routing (same as the matrix data service).
    const baseUrl = this.reservationSvc.rootUrl;
    const pageSize = 200;

    const fetchPage = (pageToken?: string) => {
      let params = new HttpParams().set('page_size', pageSize.toString());
      if (pageToken) {
        params = params.set('page_token', pageToken);
      }
      return this.http.get<{
        reservations?: Array<{
          uid?: string;
          budget_revision?: string;
          display_name?: string;
          is_decayed?: boolean;
        }>;
        next_page_token?: string;
      }>(`${baseUrl}/v1/organizations/${organizationId}/reservations`, { params });
    };

    return fetchPage(undefined).pipe(
      expand((resp) => {
        const next = resp.next_page_token;
        return next ? fetchPage(next) : EMPTY;
      }),
      map((resp) => resp.reservations ?? []),
      toArray(),
      map((pages) =>
        pages.flat().map((r) => ({
          uid: r.uid ?? '',
          label: `${r.budget_revision?.split('/').pop() ?? ''} · ${r.display_name ?? ''}`,
          isDecayed: r.is_decayed ?? false,
        })),
      ),
    );
  }

  updateReservation(organizationId: string, transactionId: string, reservationUid: string | null): Observable<void> {
    const name = this.txnName(organizationId, transactionId);
    return this.txnSvc.TransactionServiceGetTransaction(name).pipe(
      switchMap((txn) =>
        this.txnSvc.TransactionServiceUpdateTransaction({
          transactionName: name,
          transaction: {
            uid: txn.uid,
            credit_ledger_account: txn.credit_ledger_account ?? '',
            debit_ledger_account: txn.debit_ledger_account ?? '',
            amount: txn.amount ?? { value: '0' },
            description: txn.description,
            reference: txn.reference,
            booked_at: txn.booked_at,
            document_date: txn.document_date,
            document_id: txn.document_id,
            reservation: reservationUid
              ? `organizations/${organizationId}/reservations/${reservationUid}`
              : '',
          },
        }),
      ),
      map(() => undefined),
    );
  }

  private loadAllAccounts(parent: string): Observable<V1Account[]> {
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
    );
  }

  createAssignment(organizationId: string, transactionId: string, params: CreateAssignmentParams): Observable<TransactionAssignment> {
    const parent = this.txnName(organizationId, transactionId);
    const accountName = `organizations/${organizationId}/accounts/${params.accountId}`;
    return this.assignmentSvc.TransactionAssignmentServiceCreateTransactionAssignment({
      parent1: parent,
      assignment: {
        transaction: parent,
        account: accountName,
        value: { value: params.value },
      },
    }).pipe(
      map((a) => mapApiTransactionAssignment(a, '', '')),
    );
  }

  deleteAssignment(organizationId: string, transactionId: string, assignmentId: string): Observable<void> {
    const assignmentName = `organizations/${organizationId}/transactions/${transactionId}/assignments/${assignmentId}`;
    return this.assignmentSvc.TransactionAssignmentServiceDeleteTransactionAssignment(assignmentName).pipe(
      map(() => undefined),
    );
  }

  updateAssignment(organizationId: string, transactionId: string, assignmentId: string, params: UpdateAssignmentParams): Observable<TransactionAssignment> {
    const assignmentName = `organizations/${organizationId}/transactions/${transactionId}/assignments/${assignmentId}`;
    const parent = this.txnName(organizationId, transactionId);
    const accountName = `organizations/${organizationId}/accounts/${params.accountId}`;
    return this.assignmentSvc.TransactionAssignmentServiceUpdateTransactionAssignment({
      assignmentName1: assignmentName,
      assignment: {
        transaction: parent,
        account: accountName,
        value: { value: params.value },
      },
    }).pipe(
      map((a) => mapApiTransactionAssignment(a, '', '')),
    );
  }
}
