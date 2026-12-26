-- Pass 9, 1.8: when the office last confirmed the party's GSTIN is active on the GST portal, and who.
ALTER TABLE "parties" ADD COLUMN IF NOT EXISTS "gstin_checked_on" date;--> statement-breakpoint
ALTER TABLE "parties" ADD COLUMN IF NOT EXISTS "gstin_checked_by" uuid;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "parties" ADD CONSTRAINT "parties_gstin_checked_by_users_id_fk" FOREIGN KEY ("gstin_checked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
