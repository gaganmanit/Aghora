-- Pass 10, 3.2: an expected return date on a hire. Optional, never before the hire began. One
-- rule for the hire_overdue source: the manager from the day after the expected return date,
-- then the owner after 3 and 7 days. Re-runnable.
ALTER TABLE "equipment_hires" ADD COLUMN IF NOT EXISTS "expected_off_hire" date;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "equipment_hires" ADD CONSTRAINT "equipment_hires_expected_off_check" CHECK ("expected_off_hire" is null or "expected_off_hire" >= "on_hire");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
INSERT INTO "escalation_rules" ("name", "source", "level1_hours", "level2_hours", "level3_hours", "level1_role", "level2_role", "level3_role")
SELECT 'Hire past its return date', 'hire_overdue', 0, 72, 168, 'manager', 'owner', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'hire_overdue');
