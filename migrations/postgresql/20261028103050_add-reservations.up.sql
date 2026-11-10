-- create "reservations" table
CREATE TABLE "public"."reservations" (
  "id" uuid NOT NULL,
  "organization_id" uuid NOT NULL,
  "custom_id" text NOT NULL,
  "budget_id" uuid NOT NULL,
  "budget_revision_id" uuid NOT NULL,
  "account_id" uuid NOT NULL,
  "display_name" text NOT NULL DEFAULT '',
  "display_description" text NOT NULL DEFAULT '',
  "value" numeric NOT NULL,
  "decay_time" timestamptz NULL,
  "owners" jsonb NULL,
  "approved_at" timestamptz NULL,
  "approved_by" text NOT NULL DEFAULT '',
  "approved_where" text NOT NULL DEFAULT '',
  "updated_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("id"),
  CONSTRAINT "fk_reservations_account" FOREIGN KEY ("account_id") REFERENCES "public"."accounts" ("id") ON UPDATE NO ACTION ON DELETE NO ACTION,
  CONSTRAINT "fk_reservations_budget" FOREIGN KEY ("budget_id") REFERENCES "public"."budgets" ("id") ON UPDATE NO ACTION ON DELETE NO ACTION,
  CONSTRAINT "fk_reservations_budget_revision" FOREIGN KEY ("budget_revision_id") REFERENCES "public"."budget_revisions" ("id") ON UPDATE NO ACTION ON DELETE NO ACTION,
  CONSTRAINT "fk_reservations_organization" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations" ("id") ON UPDATE NO ACTION ON DELETE NO ACTION
);
-- create index "idx_reservations_custom_id" to table: "reservations"
CREATE UNIQUE INDEX "idx_reservations_custom_id" ON "public"."reservations" ("organization_id", "custom_id");
-- create index "idx_reservations_org_id" to table: "reservations"
CREATE UNIQUE INDEX "idx_reservations_org_id" ON "public"."reservations" ("id", "organization_id");
-- create index "idx_reservations_org_revision" to table: "reservations"
CREATE INDEX "idx_reservations_org_revision" ON "public"."reservations" ("budget_revision_id", "account_id");
-- modify "transaction_assignments" table
ALTER TABLE "public"."transaction_assignments" ADD COLUMN "reservation_id" uuid NULL, ADD CONSTRAINT "fk_transaction_assignments_reservation" FOREIGN KEY ("reservation_id") REFERENCES "public"."reservations" ("id") ON UPDATE NO ACTION ON DELETE SET NULL;
