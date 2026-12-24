-- Pass 10, 2.1: promised and actual dates on the booking (the house). The promised dates stay in
-- the signed agreement; the booking keeps a revised completion date with its note, and the actual
-- start and completion as recorded. A revised date always carries its note, and completion is
-- never before the start. One rule for the completion_near source: the manager from 30 days
-- before the watched completion date, then the owner after 7 and 14 days. Re-runnable.
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "revised_completion_on" date;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "revised_completion_note" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "actual_start_on" date;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "actual_completion_on" date;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "bookings" ADD CONSTRAINT "bookings_revised_note_check" CHECK (("revised_completion_on" is null) = ("revised_completion_note" is null));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "bookings" ADD CONSTRAINT "bookings_actual_dates_check" CHECK ("actual_completion_on" is null or "actual_start_on" is null or "actual_completion_on" >= "actual_start_on");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
INSERT INTO "escalation_rules" ("name", "source", "level1_hours", "level2_hours", "level3_hours", "level1_role", "level2_role", "level3_role")
SELECT 'Promised completion near', 'completion_near', 0, 168, 336, 'manager', 'owner', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'completion_near');
