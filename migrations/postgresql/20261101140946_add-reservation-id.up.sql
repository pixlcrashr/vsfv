-- create "reservation_sequences" table
CREATE TABLE "public"."reservation_sequences" (
  "organization_id" uuid NOT NULL,
  "year" bigint NOT NULL,
  "next_value" bigint NOT NULL DEFAULT 1,
  PRIMARY KEY ("organization_id", "year")
);
-- modify "transactions" table
ALTER TABLE "public"."transactions" ADD COLUMN "reservation_id" uuid NULL, ADD CONSTRAINT "fk_transactions_reservation" FOREIGN KEY ("reservation_id") REFERENCES "public"."reservations" ("id") ON UPDATE NO ACTION ON DELETE SET NULL;
