-- Pass 10, Group 4 (4.6 and 4.7): TDS certificates to give each deductee once the quarter's
-- statement is filed; advance tax marked like any filing; and the firm's own dates (the audit, the
-- income-tax return, the GST annual return) typed from the CA. Re-runnable.
CREATE TABLE IF NOT EXISTS "tds_certificates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "quarter" text NOT NULL,
  "party_id" uuid REFERENCES "parties"("id"),
  "deductee" text NOT NULL, "pan" text,
  "tds_paise" bigint NOT NULL,
  "due_on" date NOT NULL,
  "given_on" date, "document_id" uuid REFERENCES "dms_documents"("id"), "given_by" uuid REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "tds_certificates_quarter_check" CHECK ("quarter" ~ '^[0-9]{4}-Q[1-4]$'),
  CONSTRAINT "tds_certificates_given_check" CHECK (("given_on" is null) = ("document_id" is null)),
  CONSTRAINT "tds_certificates_unique" UNIQUE ("quarter", "party_id")
);--> statement-breakpoint
ALTER TABLE "compliance_filings" DROP CONSTRAINT IF EXISTS "compliance_filings_kind_check";--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "compliance_filings" ADD CONSTRAINT "compliance_filings_kind_check" CHECK ("kind" in ('gstr1','gstr3b','tds_deposit','tds_return','iff','advance_tax'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "compliance_own_dates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "title" text NOT NULL, "due_on" date NOT NULL, "note" text,
  "done_on" date, "done_note" text, "done_by" uuid REFERENCES "users"("id"),
  "created_by" uuid NOT NULL REFERENCES "users"("id"), "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "compliance_own_dates_title_check" CHECK (length(btrim("title")) between 3 and 120),
  CONSTRAINT "compliance_own_dates_done_check" CHECK (("done_on" is null) = ("done_note" is null))
);
