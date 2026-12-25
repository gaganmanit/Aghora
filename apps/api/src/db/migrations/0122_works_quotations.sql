-- Pass 11, 2b.3: a quotation is turnkey (three tiers on the built-up area, as before) or works
-- (priced lines of trades from the trade rate list, or typed). Every existing quotation is turnkey.
-- Add-only: new columns and a new table; two checks only widen (an accepted works quotation has
-- no tier, and a works booking's signed copy has no tier). Re-runnable.
ALTER TABLE "quotations" ADD COLUMN IF NOT EXISTS "kind" text NOT NULL DEFAULT 'turnkey';--> statement-breakpoint
ALTER TABLE "quotations" ADD COLUMN IF NOT EXISTS "works_taxable_paise" bigint;--> statement-breakpoint
ALTER TABLE "quotations" ADD COLUMN IF NOT EXISTS "works_cgst_paise" bigint;--> statement-breakpoint
ALTER TABLE "quotations" ADD COLUMN IF NOT EXISTS "works_sgst_paise" bigint;--> statement-breakpoint
ALTER TABLE "quotations" ADD COLUMN IF NOT EXISTS "works_round_off_paise" bigint;--> statement-breakpoint
ALTER TABLE "quotations" ADD COLUMN IF NOT EXISTS "works_total_paise" bigint;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "quotations" ADD CONSTRAINT "quotations_kind_check" CHECK ("kind" in ('turnkey','works'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "quotations" ADD CONSTRAINT "quotations_works_total_check" CHECK (("kind" = 'works') = ("works_total_paise" is not null) and ("works_total_paise" is null) = ("works_taxable_paise" is null));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "quotations" DROP CONSTRAINT IF EXISTS "quotations_accepted_check";--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_accepted_check" CHECK (CASE WHEN "kind" = 'works' THEN "accepted_tier" IS NULL ELSE ("outcome" = 'accepted') = ("accepted_tier" IS NOT NULL) END);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "quotation_lines" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "quotation_id" uuid NOT NULL,
  "line_no" integer NOT NULL,
  "trade_rate_id" uuid,
  "trade" text NOT NULL,
  "description" text NOT NULL,
  "unit" text NOT NULL,
  "qty" numeric(14, 3) NOT NULL,
  "rate_paise" bigint NOT NULL,
  "list_rate_paise" bigint,
  "cost_rate_paise" bigint,
  "sac" text,
  "gst_bps" integer,
  "amount_paise" bigint NOT NULL,
  CONSTRAINT "quotation_lines_line_unique" UNIQUE ("quotation_id", "line_no")
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "quotation_lines" ADD CONSTRAINT "quotation_lines_quotation_id_quotations_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."quotations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "quotation_lines" ADD CONSTRAINT "quotation_lines_trade_rate_id_trade_rates_id_fk" FOREIGN KEY ("trade_rate_id") REFERENCES "public"."trade_rates"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "quotation_lines" ADD CONSTRAINT "quotation_lines_trade_check" CHECK ("trade" in ('earthwork','anti_termite','pcc','rcc','steel','shuttering','brickwork','plaster','waterproofing','flooring_tiling','stone_work','painting','putty_pop','false_ceiling','doors_windows','plumbing','sanitary','electrical','fabrication','kitchen','demolition','other'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "quotation_lines" ADD CONSTRAINT "quotation_lines_unit_check" CHECK ("unit" in ('sqft','sqm','cum','cft','rft','rmt','nos','kg','mt','point','lump_sum'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "quotation_lines" ADD CONSTRAINT "quotation_lines_values_check" CHECK ("qty" > 0 and "rate_paise" > 0 and "amount_paise" >= 0 and ("list_rate_paise" is null or "list_rate_paise" > 0) and ("cost_rate_paise" is null or "cost_rate_paise" >= 0));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quotation_lines_trade_rate_idx" ON "quotation_lines" ("trade_rate_id");--> statement-breakpoint
-- 2b.5: a turnkey quotation's extra may come from the trade rate list, with our cost then.
ALTER TABLE "quotation_extras" ADD COLUMN IF NOT EXISTS "trade_rate_id" uuid;--> statement-breakpoint
ALTER TABLE "quotation_extras" ADD COLUMN IF NOT EXISTS "cost_rate_paise" bigint;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "quotation_extras" ADD CONSTRAINT "quotation_extras_trade_rate_id_trade_rates_id_fk" FOREIGN KEY ("trade_rate_id") REFERENCES "public"."trade_rates"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "quotation_extras" ADD CONSTRAINT "quotation_extras_cost_rate_check" CHECK ("cost_rate_paise" is null or "cost_rate_paise" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
-- 2b.6: a works booking has no tier, so its signed copy records none. Every existing copy keeps its tier.
ALTER TABLE "signed_construction_agreements" ALTER COLUMN "tier" DROP NOT NULL;
