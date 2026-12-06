/* tslint:disable */
import { AuditLogEntryAction } from './audit-log-entry-action';
import { AuditLogEntryChange } from './audit-log-entry-change';

/**
 * AuditLogEntry is an immutable record of a single change to a resource.
 * One entry is created per mutating API call: an update that changes multiple
 * fields at once results in a single entry containing the per-field diff.
 * Entries are append-only and can never be modified or deleted.
 */
export interface V1AuditLogEntry {

  /**
   * The kind of change that was recorded.
   */
  action?: AuditLogEntryAction;
  actor?: string;

  /**
   * The display name of the user who performed the change.
   * Empty if the change was performed by the system or the user has been
   * deleted since the entry was recorded.
   */
  actor_display_name?: string;

  /**
   * The per-field changes recorded by this entry.
   */
  changes?: Array<AuditLogEntryChange>;
  name?: string;
  organization?: string;
  resource?: string;

  /**
   * The human-readable display name of the audited object, snapshotted at
   * the time the entry was recorded (e.g. the account's display name). Empty
   * for resources without a display name and for entries recorded before
   * this field existed.
   */
  resource_display_name?: string;

  /**
   * The time at which the change was recorded.
   */
  timestamp?: string;

  /**
   * The UUID of the audit log entry.
   */
  uid?: string;
}
