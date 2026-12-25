-- Pass 11, 1.1: the firm's one opening document. Every amount that exists on the day the books
-- start (cash and bank, old dues, partners' capital, other ledgers, and the sections later groups
-- register) is a row; on approval it posts as one journal dated that day, numbered OB/{fy}/{seq}.
-- An old bill or invoice keeps its own number and date on its row, so it is listed and aged from
-- that date. There is no "opening balance difference" ledger: debits must equal credits.
-- Re-runnable.
CREATE TABLE IF NOT EXISTS "opening_balances" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "doc_no" text UNIQUE,
  "as_of" date NOT NULL,
  "status" text NOT NULL DEFAULT 'draft',
  "journal_entry_id" uuid UNIQUE REFERENCES "journal_entries"("id"),
  "note" text,
  "request_id" uuid, "request_fingerprint" text,
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "posted_at" timestamptz
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "opening_balances" ADD CONSTRAINT "opening_balances_status_check" CHECK ("status" in ('draft','submitted','verified','posted','cancelled'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "opening_balances" ADD CONSTRAINT "opening_balances_posted_check" CHECK ("status" <> 'posted' or ("journal_entry_id" is not null and "doc_no" is not null));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "opening_balances" ADD CONSTRAINT "opening_balances_request_check" CHECK (("request_id" is null and "request_fingerprint" is null) or ("request_id" is not null and "request_fingerprint" ~ '^[0-9a-f]{64}$'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "opening_balances_request_unique" ON "opening_balances" ("created_by", "request_id") WHERE "request_id" is not null;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "opening_balance_rows" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "opening_id" uuid NOT NULL REFERENCES "opening_balances"("id"),
  "section" text NOT NULL,
  "line_no" integer NOT NULL,
  "account_id" uuid REFERENCES "accounts"("id"),
  "party_id" uuid REFERENCES "parties"("id"),
  "project_id" uuid REFERENCES "projects"("id"),
  "debit_paise" bigint NOT NULL DEFAULT 0,
  "credit_paise" bigint NOT NULL DEFAULT 0,
  "doc_no" text, "doc_date" date,
  "ref" jsonb NOT NULL DEFAULT '{}',
  "note" text
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "opening_balance_rows" ADD CONSTRAINT "opening_balance_rows_section_check" CHECK ("section" in ('cash_bank','party_dues','partners','ledgers','client_stages','jv_tranches','site_stock','assets'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "opening_balance_rows" ADD CONSTRAINT "opening_balance_rows_side_check" CHECK ("debit_paise" >= 0 and "credit_paise" >= 0 and not ("debit_paise" > 0 and "credit_paise" > 0));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "opening_balance_rows" ADD CONSTRAINT "opening_balance_rows_doc_check" CHECK (("doc_no" is null) = ("doc_date" is null));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "opening_balance_rows" ADD CONSTRAINT "opening_balance_rows_line_unique" UNIQUE ("opening_id", "line_no");
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "opening_balance_rows_opening_idx" ON "opening_balance_rows" ("opening_id", "section");
