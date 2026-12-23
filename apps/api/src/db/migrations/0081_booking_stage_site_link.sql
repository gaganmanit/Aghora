-- Pass 9, 2.3: a client stage may name the site milestones that finish it (null: matched by name, as before).
ALTER TABLE "booking_stages" ADD COLUMN IF NOT EXISTS "site_milestones" text[];--> statement-breakpoint
-- A stage done on site and not demanded escalates to the accountant, then the owner (from 3 days after the site date).
INSERT INTO "escalation_rules" ("name", "source", "level1_hours", "level2_hours", "level3_hours", "level1_role", "level2_role", "level3_role")
SELECT 'Stage done, not demanded', 'demand_not_raised', 72, 120, 168, 'accountant', 'owner', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'demand_not_raised');
