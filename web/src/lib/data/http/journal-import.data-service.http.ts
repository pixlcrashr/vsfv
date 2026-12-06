import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { EMPTY, Observable, expand, map, reduce, toArray } from 'rxjs';
import { AccountServiceService } from '../../api/services/account-service.service';
import { ReservationServiceService } from '../../api/services/reservation-service.service';
import { V1Account } from '../../api/models/v1account';
import { environment } from '../../../environments/environment';
import {
  JournalImportDataService,
  JournalImportType,
  ImportSingleTransactionRequest,
  AccountOption,
  UploadResult,
  JournalImportReservation,
} from '../../../app/routes/journal/journal-import/journal-import.data-service';
import { extractUidFromResourceName } from './_mappers';

interface PreviewTransactionResponse {
  journal_key: string;
  receipt_from: string;
  booked_at: string;
  reference: string;
  description: string;
  amount: string;
  debit_account: string;
  debit_account_name: string;
  credit_account: string;
  credit_account_name: string;
}

interface PreviewResponse {
  transactions: PreviewTransactionResponse[];
  closed_years_count: number;
}

interface ImportTransactionResponse {
  name: string;
  uid: string;
}

@Injectable()
export class HttpJournalImportDataService extends JournalImportDataService {
  private readonly http = inject(HttpClient);
  private readonly accountSvc = inject(AccountServiceService);
  private readonly reservationSvc = inject(ReservationServiceService);

  /** Huma exception endpoint origin (the generated clients cannot express multipart uploads). */
  private get apiOrigin(): string {
    return environment.apiBaseUrl.replace(/\/api\/?$/, '');
  }

  private previewUrl(organizationId: string): string {
    return `${this.apiOrigin}/api/v1/organizations/${organizationId}/transactions:preview-import`;
  }

  private importUrl(organizationId: string): string {
    return `${this.apiOrigin}/api/v1/organizations/${organizationId}/transactions:import`;
  }

  getAvailableAccounts(organizationId: string): Observable<AccountOption[]> {
    // Paged manually: the server clamps page_size to its maximum, so one
    // large request would silently drop accounts beyond the first page.
    const parent = `organizations/${organizationId}`;
    const pageSize = 100;

    const fetchPage = (pageToken?: string) =>
      this.accountSvc.AccountServiceListAccounts({
        parent,
        pageSize,
        pageToken,
        showDeleted: false,
      });

    return fetchPage(undefined).pipe(
      expand((resp) => (resp.next_page_token ? fetchPage(resp.next_page_token) : EMPTY)),
      reduce((all: V1Account[], resp) => all.concat(resp.accounts ?? []), []),
      map((accounts) =>
        accounts.map((a) => ({
          id: a.uid ?? '',
          // Mirror the legacy import labels: "full code | full name".
          name:
            a.display_full_code || a.display_full_name
              ? `${a.display_full_code ?? a.display_code} | ${a.display_full_name ?? a.display_name}`
              : a.display_name,
          isArchived: a.is_archived ?? false,
          isContainer: a.is_container ?? false,
        })),
      ),
    );
  }

  getReservations(organizationId: string): Observable<JournalImportReservation[]> {
    // The URL is built manually because the generated client URL-encodes the
    // slashes in the parent resource name, which breaks grpc-gateway routing.
    const baseUrl = this.reservationSvc.rootUrl;
    const pageSize = 200;

    const fetchPage = (pageToken?: string) => {
      let params = new HttpParams().set('page_size', pageSize.toString());
      if (pageToken) {
        params = params.set('page_token', pageToken);
      }
      return this.http.get<{
        reservations?: Array<{
          name?: string;
          uid?: string;
          budget_revision?: string;
          account?: string;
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
      map((pages) => {
        // The revision label is the revision's own name segment; fetching
        // full budget/revision display names for each would require extra
        // lookups the import preview does not need.
        return pages.flat().map((r) => {
          const revisionName = r.budget_revision ?? '';
          const segments = revisionName.split('/');
          return {
            uid: r.uid ?? '',
            displayName: r.display_name ?? '',
            revisionLabel: segments[segments.length - 1] ?? '',
            accountId: extractUidFromResourceName(r.account ?? ''),
            isDecayed: r.is_decayed ?? false,
          };
        });
      }),
    );
  }

  /**
   * Uploads a Lexware or DATEV journal export and returns the transactions
   * that do not exist in the database yet. The file's contents are never
   * persisted server-side.
   */
  uploadFile(organizationId: string, type: JournalImportType, file: File): Observable<UploadResult> {
    const formData = new FormData();
    formData.append('type', type);
    formData.append('file', file);

    return this.http.post<PreviewResponse>(this.previewUrl(organizationId), formData).pipe(
      map((body) => ({
        success: true,
        closedYearsCount: body.closed_years_count ?? 0,
        transactions: (body.transactions ?? []).map((t) => ({
          journalKey: t.journal_key,
          receiptFrom: t.receipt_from,
          bookedAt: t.booked_at,
          reference: t.reference,
          description: t.description,
          amount: t.amount,
          debitAccount: t.debit_account,
          debitAccountName: t.debit_account_name,
          creditAccount: t.credit_account,
          creditAccountName: t.credit_account_name,
        })),
      })),
    );
  }

  /**
   * Imports a single previewed transaction together with its budget-account
   * assignments. The server keeps everything atomic and rejects duplicates
   * or imports into closed ledger years with a `{"error": "..."}` body.
   */
  importTransaction(organizationId: string, request: ImportSingleTransactionRequest): Observable<{ success: boolean }> {
    const body = {
      receipt_from: request.receiptFrom,
      booked_at: request.bookedAt,
      amount: request.amount,
      description: request.description,
      reference: request.reference,
      debit_account: request.debitAccount,
      credit_account: request.creditAccount,
      account_assignments: request.accountAssignments.map((a) => ({
        account_id: a.accountId,
        value: a.value,
        ...(a.reservationId ? { reservation_id: a.reservationId } : {}),
      })),
    };

    return this.http
      .post<ImportTransactionResponse>(this.importUrl(organizationId), body)
      .pipe(map(() => ({ success: true })));
  }
}
