-- Pass 12, 4.4: one payment for a contractor's bills on several jobs. Each bill the payment is for,
-- and the request that made it (a retry returns the first voucher). Add-only.
CREATE TABLE IF NOT EXISTS "voucher_payables" (
  "voucher_id" uuid NOT NULL REFERENCES "vouchers"("id"),
  "payable_kind" text NOT NULL,
  "payable_id" uuid NOT NULL,
  "amount_paise" bigint NOT NULL,
  PRIMARY KEY ("voucher_id", "payable_kind", "payable_id"),
  CONSTRAINT "voucher_payables_kind_check" CHECK ("payable_kind" in ('purchase_bill','ra_bill')),
  CONSTRAINT "voucher_payables_amount_check" CHECK ("amount_paise" > 0)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "voucher_payables_payable_idx" ON "voucher_payables" ("payable_kind", "payable_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "party_payment_requests" (
  "request_id" uuid PRIMARY KEY,
  "party_id" uuid NOT NULL REFERENCES "parties"("id"),
  "request_fingerprint" text NOT NULL,
  "voucher_id" uuid NOT NULL UNIQUE REFERENCES "vouchers"("id"),
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "party_payment_requests_fingerprint_check" CHECK ("request_fingerprint" ~ '^[0-9a-f]{64}$')
);
