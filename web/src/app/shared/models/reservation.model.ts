import { Decimal } from 'decimal.js';

export interface ReservationApproval {
  date: Date | null;
  by: string;
  where: string;
}

export interface Reservation {
  uid: string;
  /** Custom slug ID (the resource name segment). */
  slug: string;
  budgetId: string;
  revisionId: string;
  accountId: string;
  displayName: string;
  displayDescription: string;
  value: Decimal;
  decayTime: Date | null;
  /** Computed server-side: decay_time is set and lies in the past. */
  isDecayed: boolean;
  owners: string[];
  approval: ReservationApproval | null;
  createdAt: Date;
  updatedAt: Date;
  etag: string;
}
