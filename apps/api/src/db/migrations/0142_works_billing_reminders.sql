-- Pass 12, 2.5 (research D2): two reminders on a works job's money, in the style of 0125. Measured
-- and not billed: the manager after seven days, then the owner. All measured with no final account:
-- the manager after fourteen days, then the owner. Re-runnable.
INSERT INTO "escalation_rules" ("name","source","level1_hours","level2_hours","level3_hours","level1_role","level2_role","level3_role")
SELECT 'Measured, not billed', 'works_measured_not_billed', 168, 240, 336, 'manager', 'owner', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'works_measured_not_billed');--> statement-breakpoint
INSERT INTO "escalation_rules" ("name","source","level1_hours","level2_hours","level3_hours","level1_role","level2_role","level3_role")
SELECT 'All measured, no final account', 'works_final_account_due', 336, 408, 504, 'manager', 'owner', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'works_final_account_due');
