-- Pass 13, 1.7 (research D1): the language a party's WhatsApp texts go out in.
ALTER TABLE "parties" ADD COLUMN IF NOT EXISTS "language" text NOT NULL DEFAULT 'en';
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "parties" ADD CONSTRAINT "parties_language_check" CHECK ("language" in ('en', 'hi'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
