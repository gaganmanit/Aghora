-- Pass 11, 2.1: a quotation that adds GST while the firm has no GSTIN goes out only once its
-- approver has confirmed it, and who confirmed it and when is kept. Both are set together, or
-- neither. Re-runnable.
ALTER TABLE "quotations" ADD COLUMN IF NOT EXISTS "gstin_missing_ok_by" uuid;--> statement-breakpoint
ALTER TABLE "quotations" ADD COLUMN IF NOT EXISTS "gstin_missing_ok_at" timestamptz;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "quotations" ADD CONSTRAINT "quotations_gstin_missing_ok_by_users_id_fk" FOREIGN KEY ("gstin_missing_ok_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "quotations" ADD CONSTRAINT "quotations_gstin_missing_ok_check" CHECK (("gstin_missing_ok_by" is null) = ("gstin_missing_ok_at" is null));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
