-- Pass 12, 3.4: half a day on each of two jobs. The labourer keeps one attendance row (on the first job,
-- made P and paid there once); the share names the second job, where the other half was worked, and its
-- wage sheet's journal puts half that day's wage on the second job's project. Add-only; runs twice.
CREATE TABLE IF NOT EXISTS "attendance_shares" (
  "attendance_id" uuid PRIMARY KEY REFERENCES "attendance"("id"),
  "project_id" uuid NOT NULL REFERENCES "projects"("id"),
  "task_id" uuid REFERENCES "project_tasks"("id"),
  "marked_by" uuid NOT NULL REFERENCES "users"("id"),
  "marked_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "attendance_shares_project_idx" ON "attendance_shares" ("project_id");
