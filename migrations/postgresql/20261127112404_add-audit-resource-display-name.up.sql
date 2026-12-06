-- modify "audit_log_entries" table
ALTER TABLE "public"."audit_log_entries" ADD COLUMN "resource_display_name" text NOT NULL DEFAULT '';
