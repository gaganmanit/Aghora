-- Pass 10, 1.3 and 1.5 (research A1, A3). Safe to re-run.
-- 1.3: the electronic credit ledger's closing balance for a month, as typed from the GST portal.
-- The books' own chain of carried credit is worked out each time and never stored.
CREATE TABLE IF NOT EXISTS "gst_portal_credit" (
  "period" text PRIMARY KEY,
  "cgst_paise" bigint NOT NULL,
  "sgst_paise" bigint NOT NULL,
  "igst_paise" bigint NOT NULL,
  "entered_by" uuid NOT NULL REFERENCES "users"("id"),
  "entered_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "gst_portal_credit_period_check" CHECK ("period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);
--> statement-breakpoint
-- 1.5: the set-off journal and the GST payment of a month whose GSTR-3B is filed. Both are draft
-- vouchers that the owner approves; one live set-off per month (a cancelled one frees the month).
CREATE TABLE IF NOT EXISTS "gst_set_offs" (
  "period" text PRIMARY KEY,
  "journal_voucher_id" uuid NOT NULL UNIQUE REFERENCES "vouchers"("id"),
  "payment_voucher_id" uuid UNIQUE REFERENCES "vouchers"("id"),
  "computed" jsonb NOT NULL,
  "cpin" text,
  "cin" text,
  "challan_date" date,
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "gst_set_offs_period_check" CHECK ("period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT "gst_set_offs_payment_check" CHECK ("payment_voucher_id" is null or ("cpin" ~ '^[0-9]{14}$' and length("cin") between 3 and 40 and "challan_date" is not null))
);
