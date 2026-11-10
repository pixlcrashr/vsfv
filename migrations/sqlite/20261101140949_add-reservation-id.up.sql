-- disable the enforcement of foreign-keys constraints
PRAGMA foreign_keys = off;
-- create "new_transactions" table
CREATE TABLE `new_transactions` (
  `id` uuid NULL,
  `custom_id` text NULL,
  `journal_key` text NOT NULL,
  `organization_id` uuid NOT NULL,
  `credit_ledger_account_id` uuid NOT NULL,
  `debit_ledger_account_id` uuid NOT NULL,
  `amount` decimal NOT NULL,
  `description` text NOT NULL DEFAULT '',
  `reference` text NOT NULL DEFAULT '',
  `booked_at` date NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  `document_date` date NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  `updated_at` datetime NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  `created_at` datetime NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  `reservation_id` uuid NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_ledger_accounts_credit_transactions` FOREIGN KEY (`credit_ledger_account_id`) REFERENCES `ledger_accounts` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION,
  CONSTRAINT `fk_organizations_transactions` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION,
  CONSTRAINT `fk_transactions_reservation` FOREIGN KEY (`reservation_id`) REFERENCES `reservations` (`id`) ON UPDATE NO ACTION ON DELETE SET NULL,
  CONSTRAINT `fk_ledger_accounts_debit_transactions` FOREIGN KEY (`debit_ledger_account_id`) REFERENCES `ledger_accounts` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION
);
-- copy rows from old table "transactions" to new temporary table "new_transactions"
INSERT INTO `new_transactions` (`id`, `custom_id`, `journal_key`, `organization_id`, `credit_ledger_account_id`, `debit_ledger_account_id`, `amount`, `description`, `reference`, `booked_at`, `document_date`, `updated_at`, `created_at`) SELECT `id`, `custom_id`, `journal_key`, `organization_id`, `credit_ledger_account_id`, `debit_ledger_account_id`, `amount`, `description`, `reference`, `booked_at`, `document_date`, `updated_at`, `created_at` FROM `transactions`;
-- drop "transactions" table after copying rows
DROP TABLE `transactions`;
-- rename temporary table "new_transactions" to "transactions"
ALTER TABLE `new_transactions` RENAME TO `transactions`;
-- create index "idx_transactions_unique_entry" to table: "transactions"
CREATE UNIQUE INDEX `idx_transactions_unique_entry` ON `transactions` (`credit_ledger_account_id`, `debit_ledger_account_id`, `amount`, `description`, `reference`, `booked_at`, `document_date`);
-- create index "idx_transactions_journal_key_org" to table: "transactions"
CREATE UNIQUE INDEX `idx_transactions_journal_key_org` ON `transactions` (`journal_key`, `organization_id`);
-- create index "idx_transactions_custom_id_org" to table: "transactions"
CREATE UNIQUE INDEX `idx_transactions_custom_id_org` ON `transactions` (`custom_id`, `organization_id`);
-- create index "idx_transactions_org_id" to table: "transactions"
CREATE UNIQUE INDEX `idx_transactions_org_id` ON `transactions` (`id`, `organization_id`);
-- create "reservation_sequences" table
CREATE TABLE `reservation_sequences` (
  `organization_id` uuid NULL,
  `year` integer NULL,
  `next_value` integer NOT NULL DEFAULT 1,
  PRIMARY KEY (`organization_id`, `year`)
);
-- enable back the enforcement of foreign-keys constraints
PRAGMA foreign_keys = on;
