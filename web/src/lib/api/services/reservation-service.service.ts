/* tslint:disable */
import { Injectable } from '@angular/core';
import { HttpClient, HttpRequest, HttpResponse, HttpHeaders } from '@angular/common/http';
import { BaseService as __BaseService } from '../base-service';
import { ApiConfiguration as __Configuration } from '../api-configuration';
import { StrictHttpResponse as __StrictHttpResponse } from '../strict-http-response';
import { Observable as __Observable } from 'rxjs';
import { map as __map, filter as __filter } from 'rxjs/operators';

import { V1Reservation } from '../models/v1reservation';
import { V1ListReservationsResponse } from '../models/v1list-reservations-response';
import { V1Decimal } from '../models/v1decimal';
import { V1ReservationApproval } from '../models/v1reservation-approval';

/**
 * ReservationService manages reservations of budget revision account amounts.
 */
@Injectable({
  providedIn: 'root',
})
class ReservationServiceService extends __BaseService {
  static readonly ReservationServiceDeleteReservationPath = '/v1/{name_13}';
  static readonly ReservationServiceGetReservationPath = '/v1/{name_19}';
  static readonly ReservationServiceListReservationsPath = '/v1/{parent}/reservations';
  static readonly ReservationServiceCreateReservationPath = '/v1/{parent}/reservations';
  static readonly ReservationServiceUpdateReservationPath = '/v1/{reservation.name}';

  constructor(
    config: __Configuration,
    http: HttpClient
  ) {
    super(config, http);
  }

  /**
   * Deletes a reservation. Transaction assignments referencing the
   * reservation keep their values; the reference is cleared.
   * Authorization:
   *   Scope: reservations:write
   *   Permission: reservations:delete
   *   Domain: organization-scoped
   * @param name_13 The resource name of the reservation.
   * Format: organizations/{organization}/reservations/{reservation}
   * @return A successful response.
   */
  ReservationServiceDeleteReservationResponse(name13: string): __Observable<__StrictHttpResponse<{}>> {
    let __params = this.newParams();
    let __headers = new HttpHeaders();
    let __body: any = null;

    let req = new HttpRequest<any>(
      'DELETE',
      this.rootUrl + `/v1/${encodeURIComponent(String(name13))}`,
      __body,
      {
        headers: __headers,
        params: __params,
        responseType: 'json'
      });

    return this.http.request<any>(req).pipe(
      __filter(_r => _r instanceof HttpResponse),
      __map((_r) => {
        return _r as __StrictHttpResponse<{}>;
      })
    );
  }
  /**
   * Deletes a reservation. Transaction assignments referencing the
   * reservation keep their values; the reference is cleared.
   * Authorization:
   *   Scope: reservations:write
   *   Permission: reservations:delete
   *   Domain: organization-scoped
   * @param name_13 The resource name of the reservation.
   * Format: organizations/{organization}/reservations/{reservation}
   * @return A successful response.
   */
  ReservationServiceDeleteReservation(name13: string): __Observable<{}> {
    return this.ReservationServiceDeleteReservationResponse(name13).pipe(
      __map(_r => _r.body as {})
    );
  }

  /**
   * Gets a single reservation by resource name.
   * Authorization:
   *   Scope: reservations:read
   *   Permission: reservations:read
   *   Domain: organization-scoped
   * @param name_19 The resource name of the reservation.
   * Format: organizations/{organization}/reservations/{reservation}
   * @return A successful response.
   */
  ReservationServiceGetReservationResponse(name19: string): __Observable<__StrictHttpResponse<V1Reservation>> {
    let __params = this.newParams();
    let __headers = new HttpHeaders();
    let __body: any = null;

    let req = new HttpRequest<any>(
      'GET',
      this.rootUrl + `/v1/${encodeURIComponent(String(name19))}`,
      __body,
      {
        headers: __headers,
        params: __params,
        responseType: 'json'
      });

    return this.http.request<any>(req).pipe(
      __filter(_r => _r instanceof HttpResponse),
      __map((_r) => {
        return _r as __StrictHttpResponse<V1Reservation>;
      })
    );
  }
  /**
   * Gets a single reservation by resource name.
   * Authorization:
   *   Scope: reservations:read
   *   Permission: reservations:read
   *   Domain: organization-scoped
   * @param name_19 The resource name of the reservation.
   * Format: organizations/{organization}/reservations/{reservation}
   * @return A successful response.
   */
  ReservationServiceGetReservation(name19: string): __Observable<V1Reservation> {
    return this.ReservationServiceGetReservationResponse(name19).pipe(
      __map(_r => _r.body as V1Reservation)
    );
  }

  /**
   * Lists all reservations of the organization.
   * Authorization:
   *   Scope: reservations:read
   *   Permission: reservations:read
   *   Domain: organization-scoped
   * @param params The `ReservationServiceService.ReservationServiceListReservationsParams` containing the following parameters:
   *
   * - `parent`: The parent organization resource name.
   *   Format: organizations/{organization}
   *
   * - `page_token`: A page token from a previous ListReservations call.
   *
   * - `page_size`: Maximum number of reservations to return. The service may return fewer.
   *   If unspecified, at most 20 are returned. Maximum value is 100.
   *
   * - `order_by`: Order by expression (e.g. "value desc", "create_time").
   *
   * - `filter`: Filter expression conforming to AIP-160.
   *   Supported fields: account, revision.
   *   Example: account="organizations/{organization}/accounts/{account}".
   *
   * @return A successful response.
   */
  ReservationServiceListReservationsResponse(params: ReservationServiceService.ReservationServiceListReservationsParams): __Observable<__StrictHttpResponse<V1ListReservationsResponse>> {
    let __params = this.newParams();
    let __headers = new HttpHeaders();
    let __body: any = null;

    if (params.pageToken != null) __params = __params.set('page_token', params.pageToken.toString());
    if (params.pageSize != null) __params = __params.set('page_size', params.pageSize.toString());
    if (params.orderBy != null) __params = __params.set('order_by', params.orderBy.toString());
    if (params.filter != null) __params = __params.set('filter', params.filter.toString());
    let req = new HttpRequest<any>(
      'GET',
      this.rootUrl + `/v1/${encodeURIComponent(String(params.parent))}/reservations`,
      __body,
      {
        headers: __headers,
        params: __params,
        responseType: 'json'
      });

    return this.http.request<any>(req).pipe(
      __filter(_r => _r instanceof HttpResponse),
      __map((_r) => {
        return _r as __StrictHttpResponse<V1ListReservationsResponse>;
      })
    );
  }
  /**
   * Lists all reservations of the organization.
   * Authorization:
   *   Scope: reservations:read
   *   Permission: reservations:read
   *   Domain: organization-scoped
   * @param params The `ReservationServiceService.ReservationServiceListReservationsParams` containing the following parameters:
   *
   * - `parent`: The parent organization resource name.
   *   Format: organizations/{organization}
   *
   * - `page_token`: A page token from a previous ListReservations call.
   *
   * - `page_size`: Maximum number of reservations to return. The service may return fewer.
   *   If unspecified, at most 20 are returned. Maximum value is 100.
   *
   * - `order_by`: Order by expression (e.g. "value desc", "create_time").
   *
   * - `filter`: Filter expression conforming to AIP-160.
   *   Supported fields: account, revision.
   *   Example: account="organizations/{organization}/accounts/{account}".
   *
   * @return A successful response.
   */
  ReservationServiceListReservations(params: ReservationServiceService.ReservationServiceListReservationsParams): __Observable<V1ListReservationsResponse> {
    return this.ReservationServiceListReservationsResponse(params).pipe(
      __map(_r => _r.body as V1ListReservationsResponse)
    );
  }

  /**
   * Creates a new reservation. The "YYYY-XX" resource name is assigned by the
   * server: YYYY is the year of creation, XX is a per-organization,
   * per-year counter that guarantees unique names.
   * Authorization:
   *   Scope: reservations:write
   *   Permission: reservations:create
   *   Domain: organization-scoped
   * @param params The `ReservationServiceService.ReservationServiceCreateReservationParams` containing the following parameters:
   *
   * - `reservation`: The reservation to create. The server assigns the "YYYY-XX" name; user
   *   supplied IDs are not accepted.
   *
   * - `parent`: The parent organization resource name.
   *   Format: organizations/{organization}
   *
   * @return A successful response.
   */
  ReservationServiceCreateReservationResponse(params: ReservationServiceService.ReservationServiceCreateReservationParams): __Observable<__StrictHttpResponse<V1Reservation>> {
    let __params = this.newParams();
    let __headers = new HttpHeaders();
    let __body: any = null;
    __body = params.reservation;

    let req = new HttpRequest<any>(
      'POST',
      this.rootUrl + `/v1/${encodeURIComponent(String(params.parent))}/reservations`,
      __body,
      {
        headers: __headers,
        params: __params,
        responseType: 'json'
      });

    return this.http.request<any>(req).pipe(
      __filter(_r => _r instanceof HttpResponse),
      __map((_r) => {
        return _r as __StrictHttpResponse<V1Reservation>;
      })
    );
  }
  /**
   * Creates a new reservation. The "YYYY-XX" resource name is assigned by the
   * server: YYYY is the year of creation, XX is a per-organization,
   * per-year counter that guarantees unique names.
   * Authorization:
   *   Scope: reservations:write
   *   Permission: reservations:create
   *   Domain: organization-scoped
   * @param params The `ReservationServiceService.ReservationServiceCreateReservationParams` containing the following parameters:
   *
   * - `reservation`: The reservation to create. The server assigns the "YYYY-XX" name; user
   *   supplied IDs are not accepted.
   *
   * - `parent`: The parent organization resource name.
   *   Format: organizations/{organization}
   *
   * @return A successful response.
   */
  ReservationServiceCreateReservation(params: ReservationServiceService.ReservationServiceCreateReservationParams): __Observable<V1Reservation> {
    return this.ReservationServiceCreateReservationResponse(params).pipe(
      __map(_r => _r.body as V1Reservation)
    );
  }

  /**
   * Updates an existing reservation. The account and budget revision are
   * immutable.
   * Authorization:
   *   Scope: reservations:write
   *   Permission: reservations:update
   *   Domain: organization-scoped
   * @param params The `ReservationServiceService.ReservationServiceUpdateReservationParams` containing the following parameters:
   *
   * - `reservation.name`: The resource name of the reservation.
   *   Format: organizations/{organization}/reservations/{reservation}
   *
   * - `reservation`: The reservation to update.
   *
   * @return A successful response.
   */
  ReservationServiceUpdateReservationResponse(params: ReservationServiceService.ReservationServiceUpdateReservationParams): __Observable<__StrictHttpResponse<V1Reservation>> {
    let __params = this.newParams();
    let __headers = new HttpHeaders();
    let __body: any = null;

    __body = params.reservation;
    let req = new HttpRequest<any>(
      'PATCH',
      this.rootUrl + `/v1/${encodeURIComponent(String(params.reservationName))}`,
      __body,
      {
        headers: __headers,
        params: __params,
        responseType: 'json'
      });

    return this.http.request<any>(req).pipe(
      __filter(_r => _r instanceof HttpResponse),
      __map((_r) => {
        return _r as __StrictHttpResponse<V1Reservation>;
      })
    );
  }
  /**
   * Updates an existing reservation. The account and budget revision are
   * immutable.
   * Authorization:
   *   Scope: reservations:write
   *   Permission: reservations:update
   *   Domain: organization-scoped
   * @param params The `ReservationServiceService.ReservationServiceUpdateReservationParams` containing the following parameters:
   *
   * - `reservation.name`: The resource name of the reservation.
   *   Format: organizations/{organization}/reservations/{reservation}
   *
   * - `reservation`: The reservation to update.
   *
   * @return A successful response.
   */
  ReservationServiceUpdateReservation(params: ReservationServiceService.ReservationServiceUpdateReservationParams): __Observable<V1Reservation> {
    return this.ReservationServiceUpdateReservationResponse(params).pipe(
      __map(_r => _r.body as V1Reservation)
    );
  }
}

module ReservationServiceService {

  /**
   * Parameters for ReservationServiceListReservations
   */
  export interface ReservationServiceListReservationsParams {

    /**
     * The parent organization resource name.
     * Format: organizations/{organization}
     */
    parent: string;

    /**
     * A page token from a previous ListReservations call.
     */
    pageToken?: string;

    /**
     * Maximum number of reservations to return. The service may return fewer.
     * If unspecified, at most 20 are returned. Maximum value is 100.
     */
    pageSize?: number;

    /**
     * Order by expression (e.g. "value desc", "create_time").
     */
    orderBy?: string;

    /**
     * Filter expression conforming to AIP-160.
     * Supported fields: account, revision.
     * Example: account="organizations/{organization}/accounts/{account}".
     */
    filter?: string;
  }

  /**
   * Parameters for ReservationServiceCreateReservation
   */
  export interface ReservationServiceCreateReservationParams {

    /**
     * The reservation to create. The server assigns the "YYYY-XX" name; user
     * supplied IDs are not accepted.
     */
    reservation: V1Reservation;

    /**
     * The parent organization resource name.
     * Format: organizations/{organization}
     */
    parent: string;
  }

  /**
   * Parameters for ReservationServiceUpdateReservation
   */
  export interface ReservationServiceUpdateReservationParams {

    /**
     * The resource name of the reservation.
     * Format: organizations/{organization}/reservations/{reservation}
     */
    reservationName: string;

    /**
     * The reservation to update.
     */
    reservation: {uid?: string, budget_revision: string, account: string, display_name: string, display_description?: string, value: V1Decimal, decay_time?: string, is_decayed?: boolean, owners?: Array<string>, approval?: V1ReservationApproval, update_time?: string, create_time?: string, etag?: string};
  }
}

export { ReservationServiceService }
