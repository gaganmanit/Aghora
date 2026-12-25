-- Pass 12, 2.1: a works booking's stage may be done by a record on site (the booking date, the first day
-- of work, every line measured), and the booking says how it is billed (by stages or by measurement).
-- Add-only: two nullable columns. No existing row is changed: null reads as before (stages, matched by
-- name). Re-runnable.
ALTER TABLE "booking_stages" ADD COLUMN IF NOT EXISTS "works_trigger" text;
--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "billing_mode" text;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "booking_stages" ADD CONSTRAINT "booking_stages_works_trigger_check" CHECK ("works_trigger" is null or "works_trigger" in ('on_booking','start_of_work','all_measured'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "bookings" ADD CONSTRAINT "bookings_billing_mode_check" CHECK ("billing_mode" is null or "billing_mode" in ('stages','measurement'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
