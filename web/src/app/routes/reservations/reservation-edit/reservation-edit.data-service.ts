import { Observable } from 'rxjs';
import { Reservation } from '../../../shared/models';

export interface ReservationDetail {
  reservation: Reservation;
  accountLabel: string;
  revisionLabel: string;
}

export interface UpdateReservationPayload {
  displayName: string;
  displayDescription: string;
  value: string;
  /** ISO timestamp or null to clear. */
  decayTime: string | null;
  owners: string[];
  /** Null clears the approval. */
  approval: { date: Date | null; by: string; where: string } | null;
  etag: string;
}

export abstract class ReservationEditDataService {
  abstract getReservation(organizationId: string, uid: string): Observable<ReservationDetail>;
  abstract updateReservation(organizationId: string, uid: string, payload: UpdateReservationPayload): Observable<Reservation>;
  abstract deleteReservation(organizationId: string, uid: string): Observable<void>;
}
