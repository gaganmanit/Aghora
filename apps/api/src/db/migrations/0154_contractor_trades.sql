-- Pass 12, 4.1: contractors by trade. A contractor's profile names the trades of the trade list it
-- takes, and a rate card item may name its trade. The free-text "trades" column stays as it is and no
-- row is rewritten: an existing profile reads trade_keys '{}'. Add-only; runs twice.
ALTER TABLE "contractor_profiles" ADD COLUMN IF NOT EXISTS "trade_keys" text[] NOT NULL DEFAULT '{}';
--> statement-breakpoint
ALTER TABLE "rate_card_items" ADD COLUMN IF NOT EXISTS "trade" text;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "contractor_profiles" ADD CONSTRAINT "contractor_profiles_trade_keys_check" CHECK ("trade_keys" <@ ARRAY['earthwork','anti_termite','pcc','rcc','steel','shuttering','brickwork','plaster','waterproofing','flooring_tiling','stone_work','painting','putty_pop','false_ceiling','doors_windows','plumbing','sanitary','electrical','fabrication','kitchen','demolition','other']::text[]);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "rate_card_items" ADD CONSTRAINT "rate_card_items_trade_check" CHECK ("trade" is null or "trade" in ('earthwork','anti_termite','pcc','rcc','steel','shuttering','brickwork','plaster','waterproofing','flooring_tiling','stone_work','painting','putty_pop','false_ceiling','doors_windows','plumbing','sanitary','electrical','fabrication','kitchen','demolition','other'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "contractor_profiles_trade_keys_idx" ON "contractor_profiles" USING gin ("trade_keys");
