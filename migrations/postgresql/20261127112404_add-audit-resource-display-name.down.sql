-- reverse: modify "audit_log_entries" table
ALTER TABLE "public"."audit_log_entries" DROP COLUMN "resource_display_name";
