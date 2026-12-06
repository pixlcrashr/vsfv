import { Injectable, inject } from '@angular/core';
import { Observable, of } from 'rxjs';
import { tap } from 'rxjs/operators';
import {
  JournalListDataService,
  JournalEntry,
} from './journal-list.data-service';
import { EMPTY_JOURNAL_QUERY, JournalQuery, journalQueryKey } from './journal-list.query';

/**
 * Stateful wrapper around {@link JournalListDataService} that manages cursor
 * pagination for the journal list.
 *
 * The underlying data service is kept stateless; this service tracks the
 * current page token, query, and organization so that the component can keep
 * requesting pages by number while the API is called with the correct token.
 */
@Injectable()
export class JournalListQueryService {
  private readonly dataService = inject(JournalListDataService);

  private state?: {
    organizationId: string;
    query: JournalQuery;
    currentPage: number;
    nextPageToken?: string;
    total: number;
  };

  fetchPage(
    organizationId: string,
    page: number,
    pageSize: number,
    query: JournalQuery = EMPTY_JOURNAL_QUERY,
  ): Observable<{ entries: JournalEntry[]; total: number; nextPageToken?: string }> {
    // Reset pagination state when the organization or query change, or when
    // the caller restarts from page 0.
    if (
      page === 0 ||
      !this.state ||
      this.state.organizationId !== organizationId ||
      journalQueryKey(this.state.query) !== journalQueryKey(query)
    ) {
      this.state = {
        organizationId,
        query,
        currentPage: -1,
        nextPageToken: undefined,
        total: 0,
      };
    }

    const state = this.state;

    // The caller is expected to request pages sequentially. If a non-sequential
    // page is requested, return an empty result from the current state.
    if (page !== state.currentPage + 1) {
      return of({
        entries: [],
        total: state.total,
        nextPageToken: state.nextPageToken,
      });
    }

    return this.dataService
      .listTransactions(organizationId, pageSize, state.nextPageToken, query)
      .pipe(
        tap((result) => {
          // A response that arrived after the query changed belongs to the
          // state it was requested for, which has been replaced by now.
          if (this.state !== state) {
            return;
          }
          state.currentPage = page;
          state.nextPageToken = result.nextPageToken;
          state.total = result.total;
        }),
      );
  }
}
