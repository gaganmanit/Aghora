-- Pass 12, 2.2: a works booking's running bills (and, 2.4, its final bill). Each is a draft sales invoice
-- raised through the existing invoice path, which numbers, posts and reports it; this table keeps which
-- job lines and quantities the bill took, so no quantity is billed twice, and what of the advance it
-- recovered. A bill is live while its invoice is not cancelled. Add-only: two new tables. Re-runnable.
CREATE TABLE IF NOT EXISTS "works_bills" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "booking_id" uuid NOT NULL REFERENCES "bookings"("id"),
  "bill_no" integer NOT NULL,
  "kind" text NOT NULL,
  "bill_date" date NOT NULL,
  "sales_invoice_id" uuid NOT NULL UNIQUE REFERENCES "sales_invoices"("id"),
  "gross_paise" bigint NOT NULL,
  "advance_recovered_paise" bigint NOT NULL DEFAULT 0,
  "taxable_paise" bigint NOT NULL,
  "unsigned_reason" text,
  "request_id" uuid, "request_fingerprint" text,
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "works_bills_no_unique" UNIQUE ("booking_id", "bill_no"),
  CONSTRAINT "works_bills_kind_check" CHECK ("kind" in ('running','final')),
  CONSTRAINT "works_bills_amounts_check" CHECK ("gross_paise" > 0 and "advance_recovered_paise" >= 0 and "taxable_paise" = "gross_paise" - "advance_recovered_paise" and "taxable_paise" > 0),
  CONSTRAINT "works_bills_unsigned_check" CHECK ("unsigned_reason" is null or length(btrim("unsigned_reason")) between 5 and 300),
  CONSTRAINT "works_bills_request_check" CHECK (("request_id" is null and "request_fingerprint" is null) or ("request_id" is not null and "request_fingerprint" ~ '^[0-9a-f]{64}$'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "works_bills_request_unique" ON "works_bills" ("created_by", "request_id") WHERE "request_id" is not null;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "works_bill_lines" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "works_bill_id" uuid NOT NULL REFERENCES "works_bills"("id"),
  "job_line_id" uuid NOT NULL REFERENCES "job_lines"("id"),
  "qty" numeric(14,3) NOT NULL,
  "rate_paise" bigint NOT NULL,
  "amount_paise" bigint NOT NULL,
  "recovered_paise" bigint NOT NULL DEFAULT 0,
  "invoice_line_no" integer,
  CONSTRAINT "works_bill_lines_line_unique" UNIQUE ("works_bill_id", "job_line_id"),
  CONSTRAINT "works_bill_lines_values_check" CHECK ("qty" > 0 and "rate_paise" > 0 and "amount_paise" > 0 and "recovered_paise" between 0 and "amount_paise")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "works_bill_lines_job_line_idx" ON "works_bill_lines" ("job_line_id");
