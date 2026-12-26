-- Pass 13 T-1: the owner's check of an old invoice of the client, entered in an approved opening's
-- dues on a works job's own site before the job was booked. Signing the job's final account by trade
-- is refused until each such invoice is checked, once per booking, with a reason. Only adds.
CREATE TABLE IF NOT EXISTS "works_old_invoice_acks" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "booking_id" uuid NOT NULL REFERENCES "bookings"("id"),
  "opening_row_id" uuid NOT NULL REFERENCES "opening_balance_rows"("id"),
  "doc_no" text,
  "reason" text NOT NULL,
  "request_id" uuid NOT NULL,
  "acknowledged_by" uuid NOT NULL REFERENCES "users"("id"),
  "acknowledged_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "works_old_invoice_acks_booking_row_key" UNIQUE ("booking_id", "opening_row_id"),
  CONSTRAINT "works_old_invoice_acks_reason_check" CHECK (char_length(btrim("reason")) BETWEEN 5 AND 300)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "works_old_invoice_acks_request_idx" ON "works_old_invoice_acks" ("booking_id", "request_id");
--> statement-breakpoint
-- Pass 13 T-2: the agreed credits a works final account's signature counted. A credit agreed after
-- signing is not among them, so its credit note can be made again, or the credit withdrawn. Null on
-- an account signed before this column: every agreed credit then counts, as before.
ALTER TABLE "works_final_accounts" ADD COLUMN IF NOT EXISTS "signed_credit_ids" uuid[];
