-- Pass 11, 2.2: the owner marks each tier of the rate card as checked (its rates and the wording
-- of its specifications), and who checked it and when is kept. Both are set together, or neither.
-- Re-runnable.
ALTER TABLE "quote_tiers" ADD COLUMN IF NOT EXISTS "checked_by" uuid;--> statement-breakpoint
ALTER TABLE "quote_tiers" ADD COLUMN IF NOT EXISTS "checked_at" timestamptz;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "quote_tiers" ADD CONSTRAINT "quote_tiers_checked_by_users_id_fk" FOREIGN KEY ("checked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "quote_tiers" ADD CONSTRAINT "quote_tiers_checked_check" CHECK (("checked_by" is null) = ("checked_at" is null));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
