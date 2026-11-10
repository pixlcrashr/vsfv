/* tslint:disable */
import { TypeDate } from './type-date';

/**
 * ReservationApproval records when, by whom and where a reservation was
 * approved. All fields are free-form informational values.
 */
export interface V1ReservationApproval {

  /**
   * Who approved the reservation (free text).
   */
  by?: string;

  /**
   * The date the reservation was approved.
   */
  date?: TypeDate;

  /**
   * Where the reservation was approved, e.g. a meeting (free text).
   */
  where?: string;
}
