import { Observable } from 'rxjs';
import type { JournalQuery } from './journal-list.query';

export type JournalAssignmentStatus = 'ignored' | 'assigned' | 'partial' | 'open';

export interface JournalAccountAssignment {
  id: string;
  accountId: string;
  accountCode: string;
  /**
   * Dash-joined ancestor code chain from the root account down to the account
   * itself (e.g. "A-1-2-3-4"), provided by the API's full_code field.
   */
  accountFullCode: string;
  accountName: string;
  value: string;
}

export interface JournalEntry {
  id: string;
  documentDate: Date;
  bookedAt: Date;
  amount: string;
  reference: string;
  debitAccountCode: string;
  debitAccountName: string;
  creditAccountCode: string;
  creditAccountName: string;
  description: string;
  assignmentStatus: JournalAssignmentStatus;
  accountAssignments: JournalAccountAssignment[];
}

export abstract class JournalListDataService {
  /**
   * Lists transactions for an organization, each fully populated with its
   * account assignments (see {@link JournalEntry.accountAssignments}) and
   * derived {@link JournalEntry.assignmentStatus}.
   *
   * The query narrows the result with its filters and sorts it by its order
   * fields; without order fields the document date is descending.
   *
   * Implementations are responsible for bulk-loading the assignments for all
   * returned transactions so that callers do not need to issue per-row
   * requests.
   */
  abstract listTransactions(
    organizationId: string,
    pageSize: number,
    pageToken: string | undefined,
    query?: JournalQuery,
  ): Observable<{ entries: JournalEntry[]; total: number; nextPageToken?: string }>;
}
