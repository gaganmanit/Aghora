-- Pass 11, 2b.1: the trade rate list. Our cost and our selling rate per trade, description and
-- unit, entered by the owner or the accountant. A quotation copies the selling rate onto its own
-- line, where it may be edited; the list is never changed by a quotation. Re-runnable.
CREATE TABLE IF NOT EXISTS "trade_rates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "trade" text NOT NULL,
  "description" text NOT NULL,
  "unit" text NOT NULL,
  "cost_rate_paise" bigint,
  "sell_rate_paise" bigint,
  "sac" text,
  "gst_bps" integer,
  "active" boolean NOT NULL DEFAULT true,
  "created_by" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_by" uuid,
  "updated_at" timestamptz NOT NULL DEFAULT now()
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "trade_rates" ADD CONSTRAINT "trade_rates_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "trade_rates" ADD CONSTRAINT "trade_rates_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "trade_rates" ADD CONSTRAINT "trade_rates_trade_check" CHECK ("trade" in ('earthwork','anti_termite','pcc','rcc','steel','shuttering','brickwork','plaster','waterproofing','flooring_tiling','stone_work','painting','putty_pop','false_ceiling','doors_windows','plumbing','sanitary','electrical','fabrication','kitchen','demolition','other'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "trade_rates" ADD CONSTRAINT "trade_rates_unit_check" CHECK ("unit" in ('sqft','sqm','cum','cft','rft','rmt','nos','kg','mt','point','lump_sum'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "trade_rates" ADD CONSTRAINT "trade_rates_description_check" CHECK (length(btrim("description")) between 2 and 200);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "trade_rates" ADD CONSTRAINT "trade_rates_rates_check" CHECK (("cost_rate_paise" is null or "cost_rate_paise" >= 0) and ("sell_rate_paise" is null or "sell_rate_paise" > 0));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "trade_rates" ADD CONSTRAINT "trade_rates_sac_check" CHECK ("sac" is null or "sac" ~ '^[0-9]{4,8}$');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "trade_rates" ADD CONSTRAINT "trade_rates_gst_check" CHECK ("gst_bps" is null or "gst_bps" between 0 and 2800);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "trade_rates_line_unique" ON "trade_rates" ("trade", lower(btrim("description")), "unit");--> statement-breakpoint
-- 2b.2: the list comes in through the import runner of 1.6, so its kind is widened.
ALTER TABLE "import_runs" DROP CONSTRAINT IF EXISTS "import_runs_kind_check";--> statement-breakpoint
ALTER TABLE "import_runs" ADD CONSTRAINT "import_runs_kind_check" CHECK ("kind" in ('items','parties','labourers','opening_stock','rate_card','trade_rates'));
