-- reverse: create index "idx_reservations_org_id" to table: "reservations"
DROP INDEX `idx_reservations_org_id`;
-- reverse: create index "idx_reservations_custom_id" to table: "reservations"
DROP INDEX `idx_reservations_custom_id`;
-- reverse: create index "idx_reservations_org_revision" to table: "reservations"
DROP INDEX `idx_reservations_org_revision`;
-- reverse: create "reservations" table
DROP TABLE `reservations`;
-- reverse: create index "idx_transaction_assignments_org_id" to table: "transaction_assignments"
DROP INDEX `idx_transaction_assignments_org_id`;
-- reverse: create index "idx_transaction_assignments_transaction_account" to table: "transaction_assignments"
DROP INDEX `idx_transaction_assignments_transaction_account`;
-- reverse: create "new_transaction_assignments" table
DROP TABLE `new_transaction_assignments`;
