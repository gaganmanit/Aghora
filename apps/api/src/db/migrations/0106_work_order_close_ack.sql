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
END $$;
