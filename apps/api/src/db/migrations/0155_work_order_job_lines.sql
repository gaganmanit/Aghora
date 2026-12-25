-- Pass 12, 4.2: a work order made from a works job's lines. Each scope item may name the job line it
-- does, with the reason when his rate is above our cost; a contractor's measurement book may be a copy
-- of a verified client measurement, once per order. Existing items read job_line_id null. Add-only;
-- runs twice.
ALTER TABLE "work_order_items" ADD COLUMN IF NOT EXISTS "job_line_id" uuid REFERENCES "job_lines"("id");
--> statement-breakpoint
ALTER TABLE "work_order_items" ADD COLUMN IF NOT EXISTS "over_cost_reason" text;
--> statement-breakpoint
ALTER TABLE "measurement_books" ADD COLUMN IF NOT EXISTS "job_measurement_id" uuid REFERENCES "job_measurements"("id");
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "work_order_items" ADD CONSTRAINT "work_order_items_over_cost_reason_check" CHECK ("over_cost_reason" is null or length(btrim("over_cost_reason")) between 5 and 300);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "work_order_items_job_line_idx" ON "work_order_items" ("job_line_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "measurement_books_job_copy_unique" ON "measurement_books" ("work_order_id", "job_measurement_id") WHERE "job_measurement_id" is not null AND "status" <> 'cancelled';
