/* tslint:disable */
import { V1ReservationApproval } from './v1reservation-approval';
import { V1Decimal } from './v1decimal';

/**
 * Reservation reserves an amount of a budget revision's account for internal
 * purposes (e.g. planned expenses that have been approved but not yet spent).
 * A reservation is informational: it does not constrain any budget value.
 * A reservation becomes decayed once its decay_time is in the past; decay is
 * computed at read time and never persisted.
 *
 * Reservations are named "YYYY-XX" within their organization, where YYYY is
 * the year of creation and XX is a per-organization, per-year counter
 * assigned by the server.
 */
export interface V1Reservation {
  account: string;

  /**
   * Approval information for this reservation. Unset while unapproved.
   */
  approval?: V1ReservationApproval;
  budget_revision: string;

  /**
   * Creation timestamp.
   */
  create_time?: string;

  /**
   * Point in time after which the reservation counts as decayed. When unset,
   * the reservation never decays.
   */
  decay_time?: string;

  /**
   * Optional free-text description for this reservation.
   */
  display_description?: string;

  /**
   * Human-readable name for this reservation.
   */
  display_name: string;

  /**
   * Entity tag for optimistic concurrency control.
   */
  etag?: string;

  /**
   * Whether the reservation is decayed, i.e. decay_time is set and lies in
   * the past at read time. Computed by the server; never persisted.
   */
  is_decayed?: boolean;
  name?: string;

  /**
   * Arbitrary free-text owner labels the reservation belongs to (for internal
   * bookkeeping).
   */
  owners?: Array<string>;

  /**
   * The UUID of the reservation.
   */
  uid?: string;

  /**
   * Last modification timestamp.
   */
  update_time?: string;

  /**
   * The reserved amount.
   */
  value: V1Decimal;
}
