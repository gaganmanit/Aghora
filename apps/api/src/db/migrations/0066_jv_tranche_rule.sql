-- Pass 8, 2.6: the default rule for "Land payment due". The owner can change it on the
-- Escalations screen. A source that already has a rule gets no second one.
INSERT INTO "escalation_rules" ("name", "source", "level1_hours", "level2_hours", "level3_hours", "level1_role", "level2_role", "level3_role")
SELECT 'Land payment due', 'jv_tranche_due', 0, 72, 168, 'accountant', 'owner', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'jv_tranche_due');
