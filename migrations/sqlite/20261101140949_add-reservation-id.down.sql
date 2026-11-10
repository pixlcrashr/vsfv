-- reverse: create "reservation_sequences" table
DROP TABLE `reservation_sequences`;
-- reverse: create index "idx_transactions_org_id" to table: "transactions"
DROP INDEX `idx_transactions_org_id`;
-- reverse: create index "idx_transactions_custom_id_org" to table: "transactions"
DROP INDEX `idx_transactions_custom_id_org`;
-- reverse: create index "idx_transactions_journal_key_org" to table: "transactions"
DROP INDEX `idx_transactions_journal_key_org`;
-- reverse: create index "idx_transactions_unique_entry" to table: "transactions"
DROP INDEX `idx_transactions_unique_entry`;
-- reverse: create "new_transactions" table
DROP TABLE `new_transactions`;
