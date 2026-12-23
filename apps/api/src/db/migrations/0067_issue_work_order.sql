-- Pass 8, 3.1: an issue to a labour contractor names the work order the material is for, and so
-- does the daily report's material row. Older rows stay null ("Given without an order").
ALTER TABLE "stock_movements" ADD COLUMN "work_order_id" uuid REFERENCES "work_orders"("id");--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_work_order_check" CHECK ("work_order_id" is null or "contractor_id" is not null);--> statement-breakpoint
ALTER TABLE "dpr_materials" ADD COLUMN "work_order_id" uuid REFERENCES "work_orders"("id");
