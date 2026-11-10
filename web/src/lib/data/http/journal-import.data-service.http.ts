import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { EMPTY, Observable, expand, map, of, toArray } from 'rxjs';
import { AccountServiceService } from '../../api/services/account-service.service';
import { ReservationServiceService } from '../../api/services/reservation-service.service';
import {
  JournalImportDataService,
  JournalImportType,
  ImportSingleTransactionRequest,
  AccountOption,
  UploadResult,
  ImportTransaction,
  JournalImportReservation,
} from '../../../app/routes/journal/journal-import/journal-import.data-service';
import { extractUidFromResourceName } from './_mappers';

@Injectable()
export class HttpJournalImportDataService extends JournalImportDataService {
  private readonly http = inject(HttpClient);
  private readonly accountSvc = inject(AccountServiceService);
  private readonly reservationSvc = inject(ReservationServiceService);

  getAvailableAccounts(organizationId: string): Observable<AccountOption[]> {
    return this.accountSvc.AccountServiceListAccounts({ parent: `organizations/${organizationId}`, pageSize: 1000 }).pipe(
      map((resp) =>
        (resp.accounts ?? []).map((a) => ({
          id: a.uid ?? '',
          name: a.display_name ?? a.uid ?? '',
          isArchived: a.is_archived ?? false,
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

  uploadFile(_organizationId: string, type: JournalImportType, file: File): Observable<UploadResult> {
    // TODO: Implement file upload endpoint when available on server
    // For now, mock the response for testing purposes
    const mockTransactions: ImportTransaction[] = [
      {
        customId: '1',
        receiptFrom: '2024-01-15',
        bookedAt: '2024-01-15',
        reference: 'REF001',
        description: type === 'lexware' ? 'Lexware Import' : 'DATEV Import',
        amount: '100.00',
        debitAccount: '1000',
        debitAccountName: 'Bank',
        creditAccount: '7000',
        creditAccountName: 'Einnahmen',
      },
    ];

    return of({
      success: true,
      transactions: mockTransactions,
      closedYearsCount: 0,
    });
  }

  importTransaction(_organizationId: string, _request: ImportSingleTransactionRequest): Observable<{ success: boolean }> {
    // TODO: Implement when server endpoint is available
    // For now, mock success
    return of({ success: true });
  }
}
