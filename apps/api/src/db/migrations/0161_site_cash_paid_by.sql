-- Pass 13, 1.2 (research R2): a site spend paid from the supervisor's own UPI. It says how it was
-- paid (site cash, or own UPI with the UTR), and which payment voucher repaid it. It posts Dr the head,
-- Cr 2175 "Site spends to repay to staff", so the site's cash (1160) is untouched. Every existing row
-- reads as paid from site cash. Only adds; runs twice.
ALTER TABLE "site_cash_entries" ADD COLUMN IF NOT EXISTS "paid_from" text NOT NULL DEFAULT 'site_cash';--> statement-breakpoint
ALTER TABLE "site_cash_entries" ADD COLUMN IF NOT EXISTS "upi_ref" text;--> statement-breakpoint
ALTER TABLE "site_cash_entries" ADD COLUMN IF NOT EXISTS "repaid_by_voucher_id" uuid REFERENCES "vouchers"("id");--> statement-breakpoint
ALTER TABLE "site_cash_entries" DROP CONSTRAINT IF EXISTS "site_cash_entries_paid_from_check";--> statement-breakpoint
ALTER TABLE "site_cash_entries" ADD CONSTRAINT "site_cash_entries_paid_from_check"
  CHECK ("paid_from" in ('site_cash', 'own_upi') and ("paid_from" = 'site_cash' or ("kind" = 'spend' and "upi_ref" is not null)) and ("repaid_by_voucher_id" is null or "paid_from" = 'own_upi'));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "site_cash_entries_own_upi_idx" ON "site_cash_entries" ("created_by") WHERE "paid_from" = 'own_upi';--> statement-breakpoint
-- The office's repayment of one person's own-UPI spends: one payment voucher, made once per request id.
CREATE TABLE IF NOT EXISTS "own_spend_repayments" (
  "voucher_id" uuid PRIMARY KEY REFERENCES "vouchers"("id"),
  "user_id" uuid NOT NULL REFERENCES "users"("id"),
  "request_id" uuid NOT NULL,
  "request_fingerprint" text NOT NULL,
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "own_spend_repayments_fingerprint_check" CHECK ("request_fingerprint" ~ '^[0-9a-f]{64}$')
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "own_spend_repayments_request_unique" ON "own_spend_repayments" ("created_by", "request_id");--> statement-breakpoint
INSERT INTO "accounts" ("code", "system_key", "name", "kind", "parent_id", "is_group", "requires_project")
SELECT '2175', '2175', 'Site spends to repay to staff', 'liability', g."id", false, false
FROM "accounts" g
WHERE g."system_key" = '2100'
  AND NOT EXISTS (SELECT 1 FROM "accounts" a WHERE a."code" = '2175' OR a."system_key" = '2175');--> statement-breakpoint
INSERT INTO "settings" ("key", "value")
SELECT 'site.own_upi_allowed', 'true'::jsonb
WHERE NOT EXISTS (SELECT 1 FROM "settings" WHERE "key" = 'site.own_upi_allowed');
