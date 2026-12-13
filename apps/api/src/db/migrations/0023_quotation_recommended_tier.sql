-- Quotations choose which tiers to offer (the quotation_tiers rows) and which one to recommend.
-- Existing quotations keep all three tiers offered, with Smart recommended as before.
ALTER TABLE "quotations" ADD COLUMN "recommended_tier" text DEFAULT 'smart' NOT NULL;--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_recommended_tier_check" CHECK ("quotations"."recommended_tier" in ('essential', 'smart', 'premium'));