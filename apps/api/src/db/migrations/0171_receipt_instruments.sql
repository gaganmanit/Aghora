-- Pass 13, 2.5 (research B3): cheques and demand drafts from clients, in hand, deposited, cleared
-- or returned. A cheque in hand posts nothing; its deposit makes the booking receipt (a draft
-- voucher, approved and posted as any receipt); a return reverses that voucher on the return day.
-- Only adds; runs twice.
CREATE TABLE IF NOT EXISTS "receipt_instruments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "booking_id" uuid REFERENCES "bookings"("id"),
  "party_id" uuid NOT NULL REFERENCES "parties"("id"),
  "kind" text NOT NULL,
  "number" text NOT NULL,
  "drawn_on" text NOT NULL,
  "cheque_date" date NOT NULL,
  "amount_paise" bigint NOT NULL,
  "status" text NOT NULL DEFAULT 'in_hand',
  "voucher_id" uuid REFERENCES "vouchers"("id"),
  "deposited_on" date,
  "returned_on" date,
  "return_reason" text,
  "reversal_entry_id" uuid,
  "request_id" uuid,
  "request_fingerprint" text,
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "receipt_instruments_kind_check" CHECK ("kind" in ('cheque','dd')),
  CONSTRAINT "receipt_instruments_status_check" CHECK ("status" in ('in_hand','deposited','cleared','returned')),
  CONSTRAINT "receipt_instruments_amount_check" CHECK ("amount_paise" > 0),
  CONSTRAINT "receipt_instruments_flow_check" CHECK (("status" = 'in_hand') = ("voucher_id" is null) and ("status" <> 'returned' or ("returned_on" is not null and "return_reason" is not null))),
  CONSTRAINT "receipt_instruments_request_check" CHECK (("request_id" is null and "request_fingerprint" is null) or ("request_id" is not null and "request_fingerprint" ~ '^[0-9a-f]{64}$'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "receipt_instruments_number_unique" ON "receipt_instruments" ("party_id","drawn_on","number");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "receipt_instruments_request_unique" ON "receipt_instruments" ("created_by","request_id") WHERE "request_id" is not null;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "receipt_instruments_voucher_idx" ON "receipt_instruments" ("voucher_id");
--> statement-breakpoint
INSERT INTO "escalation_rules" ("name","source","level1_hours","level2_hours","level3_hours","level1_role","level2_role","level3_role")
SELECT 'Cheque to deposit', 'cheque_to_deposit', 0, 24, 72, 'accountant', 'manager', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'cheque_to_deposit');
