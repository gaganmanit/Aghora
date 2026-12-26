-- Pass 10, 3.3: closing a work order with an advance or a recovery still outstanding. The owner
-- ticks the exact figure; it is stored with who ticked it. Both are set together or neither.
-- Re-runnable.
ALTER TABLE "work_orders" ADD COLUMN IF NOT EXISTS "close_ack_paise" bigint;--> statement-breakpoint
ALTER TABLE "work_orders" ADD COLUMN IF NOT EXISTS "close_ack_by" uuid;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_close_ack_by_users_id_fk" FOREIGN KEY ("close_ack_by") REFERENCES "users"("id");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_close_ack_check" CHECK (("close_ack_paise" is null) = ("close_ack_by" is null) and ("close_ack_paise" is null or "close_ack_paise" > 0));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
-- Pass 10, 3.4: one rule for the retention_due source: the accountant from 15 days before the
-- retention falls due, then the owner after 3 and 7 days.
INSERT INTO "escalation_rules" ("name", "source", "level1_hours", "level2_hours", "level3_hours", "level1_role", "level2_role", "level3_role")
SELECT 'Retention falling due', 'retention_due', 0, 72, 168, 'accountant', 'owner', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'retention_due');
