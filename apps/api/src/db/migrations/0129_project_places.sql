-- Pass 11, 4.4 (research QA1): one name for each place on a site, picked on snags and inspections.
-- A picked place also fills the typed location with its name, so every reader of location keeps
-- working. Re-runnable.
CREATE TABLE IF NOT EXISTS "project_places" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "project_id" uuid NOT NULL REFERENCES "projects"("id"),
  "name" text NOT NULL,
  "floor" text,
  "sort" integer NOT NULL DEFAULT 0,
  "active" boolean NOT NULL DEFAULT true,
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "project_places_name_check" CHECK (length(btrim("name")) between 2 and 80)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "project_places_name_unique" ON "project_places" ("project_id", lower(btrim("name")));
--> statement-breakpoint
ALTER TABLE "snags" ADD COLUMN IF NOT EXISTS "place_id" uuid REFERENCES "project_places"("id");
--> statement-breakpoint
ALTER TABLE "qa_inspections" ADD COLUMN IF NOT EXISTS "place_id" uuid REFERENCES "project_places"("id");
