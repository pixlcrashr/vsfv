import { Observable } from 'rxjs';
import { Transaction, Account, TransactionAssignment } from '../../../shared/models';

export interface CreateAssignmentParams {
  accountId: string;
  value: string;
}

export interface UpdateAssignmentParams {
  accountId: string;
  value: string;
}

/** A reservation selectable for a transaction (tracking-only link). */
export interface TransactionReservationOption {
  uid: string;
  label: string;
  isDecayed: boolean;
}

export abstract class TransactionEditDataService {
  abstract getTransaction(organizationId: string, id: string): Observable<Transaction>;
  abstract listAvailableAccounts(organizationId: string): Observable<Account[]>;
  /** Lists the organization's reservations for the tracking select. */
  abstract listReservations(organizationId: string): Observable<TransactionReservationOption[]>;
  /** Sets or clears the transaction's reservation link (null clears). */
  abstract updateReservation(organizationId: string, transactionId: string, reservationUid: string | null): Observable<void>;
  abstract createAssignment(organizationId: string, transactionId: string, params: CreateAssignmentParams): Observable<TransactionAssignment>;
  abstract updateAssignment(organizationId: string, transactionId: string, assignmentId: string, params: UpdateAssignmentParams): Observable<TransactionAssignment>;
  abstract deleteAssignment(organizationId: string, transactionId: string, assignmentId: string): Observable<void>;
}
