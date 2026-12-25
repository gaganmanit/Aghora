-- Pass 8, 2.2: why a lead was lost or a quotation declined, from a short list. Older rows keep
-- null and count as "Not given".
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "lost_reason_code" text;--> statement-breakpoint
ALTER TABLE "quotations" ADD COLUMN IF NOT EXISTS "decline_reason_code" text;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "leads" ADD CONSTRAINT "leads_lost_reason_code_check"
    CHECK ("lost_reason_code" in ('price', 'other_builder', 'budget', 'postponed', 'plot', 'no_response', 'other'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "quotations" ADD CONSTRAINT "quotations_decline_reason_code_check"
    CHECK ("decline_reason_code" in ('price', 'other_builder', 'budget', 'postponed', 'plot', 'no_response', 'other'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
