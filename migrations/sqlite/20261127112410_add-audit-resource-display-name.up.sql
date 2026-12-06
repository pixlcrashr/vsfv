-- add column "resource_display_name" to table: "audit_log_entries"
ALTER TABLE `audit_log_entries` ADD COLUMN `resource_display_name` text NOT NULL DEFAULT '';
