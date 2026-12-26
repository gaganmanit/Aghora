-- Pass 12, 3.5, 3.7 and 3.8: cost by trade. A site task (3.5), a stock issue or its return (3.7) and a
-- site cash spend (3.8) may name the trade of the work; a spend may also say what it bought (item and
-- quantity), which counts in the job's material by trade and writes no stock movement and no journal line.
-- Nullable columns and checks that every existing row passes. Add-only; runs twice.
ALTER TABLE "project_tasks" ADD COLUMN IF NOT EXISTS "trade" text;
--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN IF NOT EXISTS "trade" text;
--> statement-breakpoint
ALTER TABLE "site_cash_entries" ADD COLUMN IF NOT EXISTS "trade" text;
--> statement-breakpoint
ALTER TABLE "site_cash_entries" ADD COLUMN IF NOT EXISTS "item_id" uuid REFERENCES "items"("id");
--> statement-breakpoint
ALTER TABLE "site_cash_entries" ADD COLUMN IF NOT EXISTS "item_qty" numeric(14,3);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "project_tasks" ADD CONSTRAINT "project_tasks_trade_check" CHECK ("trade" is null or "trade" in ('earthwork','anti_termite','pcc','rcc','steel','shuttering','brickwork','plaster','waterproofing','flooring_tiling','stone_work','painting','putty_pop','false_ceiling','doors_windows','plumbing','sanitary','electrical','fabrication','kitchen','demolition','other'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_trade_check" CHECK ("trade" is null or ("trade" in ('earthwork','anti_termite','pcc','rcc','steel','shuttering','brickwork','plaster','waterproofing','flooring_tiling','stone_work','painting','putty_pop','false_ceiling','doors_windows','plumbing','sanitary','electrical','fabrication','kitchen','demolition','other') and "type" in ('ISSUE','RETURN')));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "site_cash_entries" ADD CONSTRAINT "site_cash_entries_trade_check" CHECK ("trade" is null or "trade" in ('earthwork','anti_termite','pcc','rcc','steel','shuttering','brickwork','plaster','waterproofing','flooring_tiling','stone_work','painting','putty_pop','false_ceiling','doors_windows','plumbing','sanitary','electrical','fabrication','kitchen','demolition','other'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "site_cash_entries" ADD CONSTRAINT "site_cash_entries_item_check" CHECK ((("item_id" is null) = ("item_qty" is null)) and ("item_qty" is null or "item_qty" > 0) and ("item_id" is null or "kind" = 'spend'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
