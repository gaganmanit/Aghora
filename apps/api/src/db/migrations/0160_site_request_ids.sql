-- Pass 13, 1.1 (research R1): a daily report and a site cash entry sent from the phone's outbox carry
-- a request id and a fingerprint of what was sent, so a resend after a lost answer returns the first
-- record (one per person and id). Nullable: every existing row has neither, which the checks allow.
-- Only adds; runs twice.
ALTER TABLE "daily_reports" ADD COLUMN IF NOT EXISTS "request_id" uuid;--> statement-breakpoint
ALTER TABLE "daily_reports" ADD COLUMN IF NOT EXISTS "request_fingerprint" text;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "daily_reports" ADD CONSTRAINT "daily_reports_request_check"
    CHECK (("request_id" is null and "request_fingerprint" is null) or ("request_id" is not null and "request_fingerprint" ~ '^[0-9a-f]{64}$'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "daily_reports_request_unique" ON "daily_reports" ("created_by", "request_id") WHERE "request_id" is not null;--> statement-breakpoint
ALTER TABLE "site_cash_entries" ADD COLUMN IF NOT EXISTS "request_id" uuid;--> statement-breakpoint
ALTER TABLE "site_cash_entries" ADD COLUMN IF NOT EXISTS "request_fingerprint" text;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "site_cash_entries" ADD CONSTRAINT "site_cash_entries_request_check"
    CHECK (("request_id" is null and "request_fingerprint" is null) or ("request_id" is not null and "request_fingerprint" ~ '^[0-9a-f]{64}$'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "site_cash_entries_request_unique" ON "site_cash_entries" ("created_by", "request_id") WHERE "request_id" is not null;
