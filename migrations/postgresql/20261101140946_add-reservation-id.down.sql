-- reverse: modify "transactions" table
ALTER TABLE "public"."transactions" DROP CONSTRAINT "fk_transactions_reservation", DROP COLUMN "reservation_id";
-- reverse: create "reservation_sequences" table
DROP TABLE "public"."reservation_sequences";
