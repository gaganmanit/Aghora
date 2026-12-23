-- Pass 9, 3.1: several items issued on one slip share its id. Older issues stay null. Safe to re-run.
ALTER TABLE "stock_movements" ADD COLUMN IF NOT EXISTS "slip_id" uuid;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_movements_slip_idx" ON "stock_movements" ("slip_id") WHERE "slip_id" is not null;
