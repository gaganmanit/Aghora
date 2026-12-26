-- Pass 13, 2.8 (research J2): money paid for the buyer (stamp duty, registry fee, an electricity
-- deposit) on the buyer's written authority, kept out of the price: received to 2190 "Buyers' money
-- for registry and stamp duty" and paid out from it, never through revenue or GST (rule 33, CA to
-- confirm which charges qualify). Only adds; the receipt kind check is widened, never narrowed.
-- Runs twice.
CREATE TABLE IF NOT EXISTS "booking_pass_through" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "booking_id" uuid NOT NULL REFERENCES "bookings"("id"),
  "what" text NOT NULL,
  "paid_to" text NOT NULL,
  "amount_paise" bigint NOT NULL,
  "authority_document_id" uuid NOT NULL REFERENCES "dms_documents"("id"),
  "paid_voucher_id" uuid REFERENCES "vouchers"("id"),
  "withdrawn_at" timestamptz,
  "withdrawn_by" uuid REFERENCES "users"("id"),
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "booking_pass_through_amount_check" CHECK ("amount_paise" > 0),
  CONSTRAINT "booking_pass_through_text_check" CHECK (length(btrim("what")) between 3 and 120 and length(btrim("paid_to")) between 3 and 120),
  CONSTRAINT "booking_pass_through_withdrawn_check" CHECK (("withdrawn_at" is null) = ("withdrawn_by" is null))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "booking_pass_through_booking_idx" ON "booking_pass_through" ("booking_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "booking_pass_through_voucher_unique" ON "booking_pass_through" ("paid_voucher_id") WHERE "paid_voucher_id" is not null;
--> statement-breakpoint
ALTER TABLE "booking_receipts" DROP CONSTRAINT IF EXISTS "booking_receipts_kind_check";
--> statement-breakpoint
ALTER TABLE "booking_receipts" ADD CONSTRAINT "booking_receipts_kind_check" CHECK ("kind" in ('token','payment','advance_adjustment','pass_through'));
--> statement-breakpoint
-- 2190 under Current Liabilities (2100), per buyer and project. On a fresh database the seed adds
-- it (the groups are seeded after migrations run); here it is added where its group exists and
-- neither the code nor the system key is taken.
INSERT INTO "accounts" ("code", "system_key", "name", "kind", "parent_id", "is_group", "requires_project", "control_party_type")
SELECT '2190', '2190', 'Buyers'' money for registry and stamp duty', 'liability', g."id", false, true, 'client'
FROM "accounts" g
WHERE g."system_key" = '2100'
  AND NOT EXISTS (SELECT 1 FROM "accounts" a WHERE a."code" = '2190' OR a."system_key" = '2190');
