-- Pass 7, 1.4 and 1.5: a default rule for each new escalation source. The owner can change
-- them on the Escalations screen. A source that already has a rule gets no second one.
INSERT INTO "escalation_rules" ("name", "source", "level1_hours", "level2_hours", "level3_hours", "level1_role", "level2_role", "level3_role")
SELECT 'Snag past due date', 'snag_overdue', 0, 24, 72, 'manager', 'manager', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'snag_overdue');--> statement-breakpoint
INSERT INTO "escalation_rules" ("name", "source", "level1_hours", "level2_hours", "level3_hours", "level1_role", "level2_role", "level3_role")
SELECT 'Failed inspection not re-inspected', 'qa_failure_open', 48, 96, 168, 'manager', 'manager', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'qa_failure_open');--> statement-breakpoint
INSERT INTO "escalation_rules" ("name", "source", "level1_hours", "level2_hours", "level3_hours", "level1_role", "level2_role", "level3_role")
SELECT 'No daily report by 7 pm', 'dpr_missing', 0, 12, 24, 'manager', 'manager', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'dpr_missing');--> statement-breakpoint
INSERT INTO "escalation_rules" ("name", "source", "level1_hours", "level2_hours", "level3_hours", "level1_role", "level2_role", "level3_role")
SELECT 'Client demand past due', 'demand_overdue', 0, 72, 168, 'accountant', 'manager', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'demand_overdue');
