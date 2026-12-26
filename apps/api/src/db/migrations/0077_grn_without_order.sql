-- Pass 9, 1.5: a delivery recorded at site before its order exists. It stays a draft ("waiting for an
-- order") with no order and no order lines until the office makes and approves the order from it.
-- A discarded one is cancelled, so the check allows draft and cancelled. Existing rows all have an
-- order. Safe to re-run.
ALTER TABLE "grns" ALTER COLUMN "purchase_order_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "grn_lines" ALTER COLUMN "po_line_id" DROP NOT NULL;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "grns" ADD CONSTRAINT "grns_order_needed_check" CHECK ("purchase_order_id" is not null or "status" in ('draft', 'cancelled'));
EXCEPTION
	WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD COLUMN IF NOT EXISTS "from_grn_id" uuid;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_from_grn_id_grns_id_fk" FOREIGN KEY ("from_grn_id") REFERENCES "grns"("id");
EXCEPTION
	WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_orders_from_grn_unique" ON "purchase_orders" ("from_grn_id") WHERE "from_grn_id" is not null and "status" <> 'cancelled';
