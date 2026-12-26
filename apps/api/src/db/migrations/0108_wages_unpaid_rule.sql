-- Pass 10, 3.8: one rule for the wages_unpaid source: the manager from the day after a wage
-- sheet's last day to pay (Code on Wages 2019, section 17; CA to confirm), then the owner after
-- one and three days. Re-runnable.
INSERT INTO "escalation_rules" ("name", "source", "level1_hours", "level2_hours", "level3_hours", "level1_role", "level2_role", "level3_role")
SELECT 'Wages not paid in time', 'wages_unpaid', 0, 24, 72, 'manager', 'owner', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'wages_unpaid');
