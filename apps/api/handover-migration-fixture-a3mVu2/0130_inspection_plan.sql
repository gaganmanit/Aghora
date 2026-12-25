-- Pass 11, 4.5 (research QA2): the checks planned for a site, in build order. Starting an inspection
-- with a planned checklist links the row; a row with an inspection is never removed. Re-runnable.
CREATE TABLE IF NOT EXISTS "project_inspection_plan" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "project_id" uuid NOT NULL REFERENCES "projects"("id"),
  "template_id" uuid NOT NULL REFERENCES "qa_templates"("id"),
  "seq" integer NOT NULL,
  "stage_name" text,
  "inspection_id" uuid REFERENCES "qa_inspections"("id"),
  "removed_at" timestamptz,
  "removed_by" uuid REFERENCES "users"("id"),
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "project_inspection_plan_live_unique" ON "project_inspection_plan" ("project_id", "template_id") WHERE "removed_at" is null;
