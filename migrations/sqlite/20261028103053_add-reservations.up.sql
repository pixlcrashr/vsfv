-- disable the enforcement of foreign-keys constraints
PRAGMA foreign_keys = off;
-- create "new_transaction_assignments" table
CREATE TABLE `new_transaction_assignments` (
  `id` uuid NULL,
  `organization_id` uuid NOT NULL,
  `transaction_id` uuid NOT NULL,
  `account_id` uuid NOT NULL,
  `value` decimal NOT NULL,
  `reservation_id` uuid NULL,
  `updated_at` datetime NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  `created_at` datetime NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_organizations_transaction_assignments` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION,
  CONSTRAINT `fk_accounts_transaction_assignments` FOREIGN KEY (`account_id`) REFERENCES `accounts` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION,
  CONSTRAINT `fk_transaction_assignments_reservation` FOREIGN KEY (`reservation_id`) REFERENCES `reservations` (`id`) ON UPDATE NO ACTION ON DELETE SET NULL,
  CONSTRAINT `fk_transactions_transaction_assignments` FOREIGN KEY (`transaction_id`) REFERENCES `transactions` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION
);
-- copy rows from old table "transaction_assignments" to new temporary table "new_transaction_assignments"
INSERT INTO `new_transaction_assignments` (`id`, `organization_id`, `transaction_id`, `account_id`, `value`, `updated_at`, `created_at`) SELECT `id`, `organization_id`, `transaction_id`, `account_id`, `value`, `updated_at`, `created_at` FROM `transaction_assignments`;
-- drop "transaction_assignments" table after copying rows
DROP TABLE `transaction_assignments`;
-- rename temporary table "new_transaction_assignments" to "transaction_assignments"
ALTER TABLE `new_transaction_assignments` RENAME TO `transaction_assignments`;
-- create index "idx_transaction_assignments_transaction_account" to table: "transaction_assignments"
CREATE UNIQUE INDEX `idx_transaction_assignments_transaction_account` ON `transaction_assignments` (`transaction_id`, `account_id`);
-- create index "idx_transaction_assignments_org_id" to table: "transaction_assignments"
CREATE UNIQUE INDEX `idx_transaction_assignments_org_id` ON `transaction_assignments` (`id`, `organization_id`);
-- create "reservations" table
CREATE TABLE `reservations` (
  `id` uuid NULL,
  `organization_id` uuid NOT NULL,
  `custom_id` text NOT NULL,
  `budget_id` uuid NOT NULL,
  `budget_revision_id` uuid NOT NULL,
  `account_id` uuid NOT NULL,
  `display_name` text NOT NULL DEFAULT '',
  `display_description` text NOT NULL DEFAULT '',
  `value` decimal NOT NULL,
  `decay_time` datetime NULL,
  `owners` jsonb NULL,
  `approved_at` datetime NULL,
  `approved_by` text NOT NULL DEFAULT '',
  `approved_where` text NOT NULL DEFAULT '',
  `updated_at` datetime NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  `created_at` datetime NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_reservations_account` FOREIGN KEY (`account_id`) REFERENCES `accounts` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION,
  CONSTRAINT `fk_reservations_budget_revision` FOREIGN KEY (`budget_revision_id`) REFERENCES `budget_revisions` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION,
  CONSTRAINT `fk_reservations_budget` FOREIGN KEY (`budget_id`) REFERENCES `budgets` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION,
  CONSTRAINT `fk_reservations_organization` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON UPDATE NO ACTION ON DELETE NO ACTION
);
-- create index "idx_reservations_org_revision" to table: "reservations"
CREATE INDEX `idx_reservations_org_revision` ON `reservations` (`budget_revision_id`, `account_id`);
-- create index "idx_reservations_custom_id" to table: "reservations"
CREATE UNIQUE INDEX `idx_reservations_custom_id` ON `reservations` (`organization_id`, `custom_id`);
-- create index "idx_reservations_org_id" to table: "reservations"
CREATE UNIQUE INDEX `idx_reservations_org_id` ON `reservations` (`id`, `organization_id`);
-- enable back the enforcement of foreign-keys constraints
PRAGMA foreign_keys = on;
