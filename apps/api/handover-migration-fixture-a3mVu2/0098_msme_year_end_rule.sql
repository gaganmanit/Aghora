-- Pass 10, 1.9: micro and small supplier bills to pay before 31 March, from 1 March: the
-- accountant at once, then the owner after 3 days and again after 7. Re-runnable.
INSERT INTO "escalation_rules" ("name", "source", "level1_hours", "level2_hours", "level3_hours", "level1_role", "level2_role", "level3_role")
SELECT 'Small supplier bill to pay before 31 March', 'msme_year_end', 0, 72, 168, 'accountant', 'owner', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'msme_year_end');
