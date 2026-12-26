-- Pass 8, 3.8: a stage (work-order milestone) past its due date escalates to the manager, then the owner.
INSERT INTO "escalation_rules" ("name", "source", "level1_hours", "level2_hours", "level3_hours", "level1_role", "level2_role", "level3_role")
SELECT 'Stage past its due date', 'stage_late', 0, 72, 168, 'manager', 'manager', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'stage_late');
