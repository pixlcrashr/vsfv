/* tslint:disable */
import { V1Reservation } from './v1reservation';
export interface V1ListReservationsResponse {

  /**
   * A token to retrieve the next page of results.
   */
  next_page_token?: string;

  /**
   * The reservations returned.
   */
  reservations?: Array<V1Reservation>;

  /**
   * Total number of reservations matching the filter.
   */
  total_size?: string;
}
