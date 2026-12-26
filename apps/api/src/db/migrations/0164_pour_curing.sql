-- Pass 13, 1.5: curing and props-out dates after a pour (the cube register's record of the pour).
ALTER TABLE "concrete_cube_samples" ADD COLUMN IF NOT EXISTS "cement_kind" text;
--> statement-breakpoint
ALTER TABLE "concrete_cube_samples" ADD COLUMN IF NOT EXISTS "curing_until" date;
--> statement-breakpoint
ALTER TABLE "concrete_cube_samples" ADD COLUMN IF NOT EXISTS "props_out_after" date;
--> statement-breakpoint
ALTER TABLE "concrete_cube_samples" ADD COLUMN IF NOT EXISTS "props_out_on" date;
--> statement-breakpoint
ALTER TABLE "concrete_cube_samples" ADD COLUMN IF NOT EXISTS "props_out_engineer" text;
--> statement-breakpoint
ALTER TABLE "concrete_cube_samples" ADD COLUMN IF NOT EXISTS "props_out_reason" text;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "concrete_cube_samples" ADD CONSTRAINT "concrete_cube_samples_cement_check" CHECK ("cement_kind" is null or "cement_kind" in ('opc','ppc','psc','other'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "curing_days" (
  "sample_id" uuid NOT NULL REFERENCES "concrete_cube_samples"("id"),
  "date" date NOT NULL,
  "done_by" uuid NOT NULL REFERENCES "users"("id"),
  "file_id" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("sample_id","date")
);
--> statement-breakpoint
INSERT INTO "settings" ("key","value") SELECT 'quality.curing_days', '{"opc":null,"ppc":null,"psc":null,"other":null}'::jsonb WHERE NOT EXISTS (SELECT 1 FROM "settings" WHERE "key" = 'quality.curing_days');
--> statement-breakpoint
INSERT INTO "settings" ("key","value") SELECT 'quality.props_out_days', '{"slab":null,"beam":null,"column":null,"other":null}'::jsonb WHERE NOT EXISTS (SELECT 1 FROM "settings" WHERE "key" = 'quality.props_out_days');
--> statement-breakpoint
INSERT INTO "escalation_rules" ("name","source","level1_hours","level2_hours","level3_hours","level1_role","level2_role","level3_role")
SELECT 'Curing not recorded', 'curing_due', 0, 24, 72, 'supervisor', 'manager', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'curing_due');
