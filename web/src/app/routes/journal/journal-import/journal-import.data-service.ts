import { Observable } from 'rxjs';

export type JournalImportType = 'lexware' | 'datev';

export interface ImportTransaction {
  /** Deterministic journal key the server uses for deduplication. */
  journalKey: string;
  /** Date-only (YYYY-MM-DD) strings as returned by the server. */
  receiptFrom: string;
  bookedAt: string;
  reference: string;
  description: string;
  amount: string;
  debitAccount: string;
  debitAccountName: string;
  creditAccount: string;
  creditAccountName: string;
}

export interface AccountAssignment {
  accountId: string;
  value: string;
  /** UID of the reservation covering this assignment, if any. */
  reservationId?: string;
}

export interface AccountOption {
  id: string;
  name: string;
  isArchived: boolean;
  /** Group (container) accounts cannot hold transaction assignments. */
  isContainer?: boolean;
}

/** Active reservations available for assignment during import. */
export interface JournalImportReservation {
  uid: string;
  displayName: string;
  revisionLabel: string;
  accountId: string;
  isDecayed: boolean;
}

export interface UploadResult {
  success: boolean;
  transactions: ImportTransaction[];
  closedYearsCount: number;
}

export interface ImportSingleTransactionRequest {
  receiptFrom: string;
  bookedAt: string;
  amount: string;
  description: string;
  reference: string;
  debitAccount: string;
  creditAccount: string;
  accountAssignments: AccountAssignment[];
}

export abstract class JournalImportDataService {
  abstract getAvailableAccounts(organizationId: string): Observable<AccountOption[]>;
  /** Lists active (non-decayed) reservations of the organization. */
  abstract getReservations(organizationId: string): Observable<JournalImportReservation[]>;
  abstract uploadFile(organizationId: string, type: JournalImportType, file: File): Observable<UploadResult>;
  abstract importTransaction(organizationId: string, request: ImportSingleTransactionRequest): Observable<{ success: boolean }>;
}
