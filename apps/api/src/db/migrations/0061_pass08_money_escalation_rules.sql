-- Pass 8, 1.5 and 1.6: a default rule for each new escalation source. The owner can change them
-- on the Escalations screen. A source that already has a rule gets no second one.
INSERT INTO "escalation_rules" ("name", "source", "level1_hours", "level2_hours", "level3_hours", "level1_role", "level2_role", "level3_role")
SELECT 'Bill near 180 days unpaid', 'itc_180_days', 0, 72, 168, 'accountant', 'accountant', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'itc_180_days');--> statement-breakpoint
INSERT INTO "escalation_rules" ("name", "source", "level1_hours", "level2_hours", "level3_hours", "level1_role", "level2_role", "level3_role")
SELECT 'Indent not ordered by the required date', 'indent_not_ordered', 0, 24, 72, 'manager', 'manager', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'indent_not_ordered');
