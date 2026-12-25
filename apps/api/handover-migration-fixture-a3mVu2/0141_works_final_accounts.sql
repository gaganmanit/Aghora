-- Pass 12, 2.4: the final account by trade of a works booking: the final quantity of each job line,
-- signed by both sides, and the credit notes it raised. Add-only; runs twice.
CREATE TABLE IF NOT EXISTS "works_final_accounts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "booking_id" uuid NOT NULL UNIQUE REFERENCES "bookings"("id"),
  "status" text NOT NULL DEFAULT 'draft',
  "note" text,
  "signed_document_id" uuid REFERENCES "dms_documents"("id"),
  "signed_on" date,
  "snapshot" jsonb,                                -- every figure, frozen when signed
  "final_bill_id" uuid REFERENCES "works_bills"("id"),
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "works_final_accounts_status_check" CHECK ("status" in ('draft','signed')),
  CONSTRAINT "works_final_accounts_signed_check" CHECK ("status" <> 'signed' or ("signed_document_id" is not null and "signed_on" is not null and "snapshot" is not null))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "works_final_account_lines" (
  "final_account_id" uuid NOT NULL REFERENCES "works_final_accounts"("id"),
  "job_line_id" uuid NOT NULL REFERENCES "job_lines"("id"),
  "final_qty" numeric(14,3) NOT NULL,
  "note" text,
  PRIMARY KEY ("final_account_id", "job_line_id"),
  CONSTRAINT "works_final_account_lines_qty_check" CHECK ("final_qty" >= 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "works_final_account_credit_notes" (
  "final_account_id" uuid NOT NULL REFERENCES "works_final_accounts"("id"),
  "credit_note_id" uuid NOT NULL UNIQUE REFERENCES "sales_credit_notes"("id"),
  PRIMARY KEY ("final_account_id", "credit_note_id")
);
