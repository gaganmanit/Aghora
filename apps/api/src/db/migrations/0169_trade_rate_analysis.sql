-- Pass 13, 2.2 (research Q2): the rate analysis of a line of the trade rate list. Its materials come
-- from the line's norms at the last posted purchase rate; the owner adds labour per unit and sundries
-- as a percentage, and may press Use as cost rate (cost_worked_at records when). Only adds; runs twice.
ALTER TABLE "trade_rates" ADD COLUMN IF NOT EXISTS "labour_per_unit_paise" bigint;
--> statement-breakpoint
ALTER TABLE "trade_rates" ADD COLUMN IF NOT EXISTS "sundries_bps" integer;
--> statement-breakpoint
ALTER TABLE "trade_rates" ADD COLUMN IF NOT EXISTS "cost_worked_at" timestamptz;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "trade_rates" ADD CONSTRAINT "trade_rates_analysis_check" CHECK (("labour_per_unit_paise" is null or "labour_per_unit_paise" >= 0) and ("sundries_bps" is null or "sundries_bps" between 0 and 10000));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
