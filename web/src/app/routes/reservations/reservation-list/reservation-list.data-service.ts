import { Observable } from 'rxjs';
import { Reservation } from '../../../shared/models';

/** Display reference for the budget revision a reservation belongs to. */
export interface ReservationRevisionRef {
  uid: string;
  budgetId: string;
  displayName: string;
  date: Date;
}

/** Approval data captured on creation; null while unapproved. */
export interface CreateReservationApproval {
  date: Date | null;
  by: string;
  where: string;
}

/** Parameters for creating a reservation from the create dialog. The
 * "YYYY-XX" name is assigned by the server. */
export interface CreateReservationParams {
  budgetId: string;
  revisionId: string;
  accountId: string;
  displayName: string;
  value: string;
  /** ISO timestamp or null for "never decays". */
  decayTime?: string | null;
  owners: string[];
  approval: CreateReservationApproval | null;
}

export abstract class ReservationListDataService {
  /** Lists all reservations of the organization. */
  abstract listReservations(organizationId: string): Observable<Reservation[]>;
  /** Lists active (non-archived) accounts for labels and the create dialog. */
  abstract listAccounts(organizationId: string): Observable<AccountRef[]>;
  /** Lists all budget revisions with their budget for labels and the create dialog. */
  abstract listRevisionRefs(organizationId: string): Observable<ReservationRevisionRef[]>;
  abstract createReservation(organizationId: string, params: CreateReservationParams): Observable<Reservation>;
  abstract deleteReservation(organizationId: string, uid: string): Observable<void>;
}

export interface AccountRef {
  id: string;
  name: string;
  code: string;
  isContainer: boolean;
  /** Parent account id; null for roots. Lets consumers build the hierarchy. */
  parentAccountId: string | null;
}
