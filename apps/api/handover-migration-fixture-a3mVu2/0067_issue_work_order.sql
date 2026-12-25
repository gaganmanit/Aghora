-- Pass 8, 3.1: an issue to a labour contractor names the work order the material is for, and so
-- does the daily report's material row. Older rows stay null ("Given without an order").
-- Review M-9: safe to re-run (IF NOT EXISTS, and the check is added only once).
ALTER TABLE "stock_movements" ADD COLUMN IF NOT EXISTS "work_order_id" uuid REFERENCES "work_orders"("id");--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_work_order_check" CHECK ("work_order_id" is null or "contractor_id" is not null);
EXCEPTION
	WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
ALTER TABLE "dpr_materials" ADD COLUMN IF NOT EXISTS "work_order_id" uuid REFERENCES "work_orders"("id");
