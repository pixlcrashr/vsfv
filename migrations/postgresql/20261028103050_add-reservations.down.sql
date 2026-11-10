-- reverse: modify "transaction_assignments" table
ALTER TABLE "public"."transaction_assignments" DROP CONSTRAINT "fk_transaction_assignments_reservation", DROP COLUMN "reservation_id";
-- reverse: create index "idx_reservations_org_revision" to table: "reservations"
DROP INDEX "public"."idx_reservations_org_revision";
-- reverse: create index "idx_reservations_org_id" to table: "reservations"
DROP INDEX "public"."idx_reservations_org_id";
-- reverse: create index "idx_reservations_custom_id" to table: "reservations"
DROP INDEX "public"."idx_reservations_custom_id";
-- reverse: create "reservations" table
DROP TABLE "public"."reservations";
