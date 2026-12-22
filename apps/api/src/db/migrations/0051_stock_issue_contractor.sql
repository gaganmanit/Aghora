-- Pass 7, 4.1: an issue to work may name the labour contractor who took the material, so the
-- daily report starts with the day's issues already split by contractor. Existing issues name
-- no one (direct work).
ALTER TABLE "stock_movements" ADD COLUMN "contractor_id" uuid REFERENCES "parties"("id");--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_contractor_check" CHECK ("contractor_id" is null or "type" = 'ISSUE');
