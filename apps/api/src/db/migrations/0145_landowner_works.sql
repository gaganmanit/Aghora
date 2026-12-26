-- Pass 12, 3.3: extra work for a land owner in their own unit. A works quotation may name a unit of the
-- land owner's share; its booking is made in that unit's project (no new project), tagged with the unit.
-- Add-only; runs twice.
ALTER TABLE "quotations" ADD COLUMN IF NOT EXISTS "for_unit_id" uuid REFERENCES "units"("id");
--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "for_unit_id" uuid REFERENCES "units"("id");
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "quotations" ADD CONSTRAINT "quotations_for_unit_check" CHECK ("for_unit_id" is null or "kind" = 'works');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "bookings" ADD CONSTRAINT "bookings_for_unit_check" CHECK ("for_unit_id" is null or "kind" = 'turnkey');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
