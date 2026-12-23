-- Pass 9, 3.2: material given back to stock is a RETURN movement against the issue it undoes, with
-- the issue's contractor and work order. The issue itself never changes. Safe to re-run.
ALTER TABLE "stock_movements" DROP CONSTRAINT IF EXISTS "stock_movements_type_check";--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_type_check" CHECK ("type" in ('GRN_IN', 'ISSUE', 'WASTAGE', 'TRANSFER_IN', 'TRANSFER_OUT', 'ADJUSTMENT', 'RETURN'));--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT IF EXISTS "stock_movements_contractor_check";--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_contractor_check" CHECK ("contractor_id" is null or "type" in ('ISSUE', 'RETURN'));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN IF NOT EXISTS "returns_movement_id" uuid;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_returns_movement_id_fk" FOREIGN KEY ("returns_movement_id") REFERENCES "stock_movements"("id");
EXCEPTION
	WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_return_check" CHECK (("type" = 'RETURN') = ("returns_movement_id" is not null));
EXCEPTION
	WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_movements_returns_idx" ON "stock_movements" ("returns_movement_id") WHERE "returns_movement_id" is not null;
