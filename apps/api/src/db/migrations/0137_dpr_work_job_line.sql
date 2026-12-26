-- Pass 12, 1.7: a daily report's work row may name the job line it is against (a rough guide, never billed).
ALTER TABLE "dpr_work" ADD COLUMN IF NOT EXISTS "job_line_id" uuid;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "dpr_work" ADD CONSTRAINT "dpr_work_job_line_id_job_lines_id_fk" FOREIGN KEY ("job_line_id") REFERENCES "job_lines"("id");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "dpr_work_job_line_idx" ON "dpr_work" ("job_line_id");
