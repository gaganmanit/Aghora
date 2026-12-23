-- Pass 8, 2.5: a development project's RERA registration number and the bank ledger that holds
-- 70% of what allottees pay. Only a development project has one.
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "rera_no" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "rera_account_id" uuid REFERENCES "accounts"("id");--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "projects" ADD CONSTRAINT "projects_rera_account_check"
    CHECK ("rera_account_id" is null or "type" = 'development');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
