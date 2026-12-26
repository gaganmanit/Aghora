-- Pass 11, 3.1 and 3.2: opening stock and the tools and machines the firm already owns, brought in
-- through the one opening document. Opening stock is an OPENING movement per site and item, written
-- when the opening posts (and negated when it is cancelled). An asset registered by the opening
-- names it, so cancelling the opening can find the register rows it made. Re-runnable.
ALTER TABLE "stock_movements" DROP CONSTRAINT IF EXISTS "stock_movements_type_check";--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_type_check" CHECK ("type" in ('GRN_IN','ISSUE','WASTAGE','TRANSFER_IN','TRANSFER_OUT','ADJUSTMENT','RETURN','OPENING'));--> statement-breakpoint
ALTER TABLE "site_assets" ADD COLUMN IF NOT EXISTS "opening_id" uuid;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "site_assets" ADD CONSTRAINT "site_assets_opening_id_opening_balances_id_fk" FOREIGN KEY ("opening_id") REFERENCES "public"."opening_balances"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "site_assets_opening_idx" ON "site_assets" ("opening_id") WHERE "opening_id" IS NOT NULL;
