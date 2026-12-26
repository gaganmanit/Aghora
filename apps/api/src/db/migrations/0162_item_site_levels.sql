-- Pass 13, 1.3: a reorder level per site. The item's own level stays the default for a site with none.
CREATE TABLE IF NOT EXISTS "item_site_levels" (
  "item_id" uuid NOT NULL REFERENCES "items"("id"),
  "project_id" uuid NOT NULL REFERENCES "projects"("id"),
  "reorder_level" numeric(14,3) NOT NULL,
  "reorder_qty" numeric(14,3),
  "updated_by" uuid NOT NULL REFERENCES "users"("id"),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("item_id","project_id"),
  CONSTRAINT "item_site_levels_check" CHECK ("reorder_level" >= 0 and ("reorder_qty" is null or "reorder_qty" > 0))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "item_site_levels_project_idx" ON "item_site_levels" ("project_id");
