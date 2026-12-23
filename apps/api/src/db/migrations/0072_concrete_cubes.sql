-- Pass 8, 4.3: concrete cube samples (IS 456 clauses 15 and 16). Each result is the average of three cubes.
CREATE TABLE IF NOT EXISTS "concrete_cube_samples" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL REFERENCES "projects"("id"),
	"inspection_id" uuid REFERENCES "qa_inspections"("id"),
	"cast_on" date NOT NULL,
	"element" text NOT NULL,
	"grade" text NOT NULL,
	"volume_cum" numeric(10,2) NOT NULL,
	"samples" integer NOT NULL,
	"result7_mpa" numeric(5,1),
	"result28_mpa" numeric(5,1),
	"tested28_on" date,
	"action_note" text,
	"action_by" uuid REFERENCES "users"("id"),
	"action_at" timestamp with time zone,
	"created_by" uuid NOT NULL REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "concrete_cube_samples_grade_check" CHECK ("grade" in ('M15', 'M20', 'M25', 'M30')),
	CONSTRAINT "concrete_cube_samples_volume_check" CHECK ("volume_cum" > 0),
	CONSTRAINT "concrete_cube_samples_samples_check" CHECK ("samples" >= 1),
	CONSTRAINT "concrete_cube_samples_action_check" CHECK (("action_note" is null) = ("action_at" is null))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "concrete_cube_samples_project_idx" ON "concrete_cube_samples" ("project_id", "cast_on");
--> statement-breakpoint
-- Pass 8, 4.4: when a contractor's snag list was last sent on WhatsApp, and by whom.
ALTER TABLE "snags" ADD COLUMN IF NOT EXISTS "notified_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "snags" ADD COLUMN IF NOT EXISTS "notified_by" uuid REFERENCES "users"("id");
--> statement-breakpoint
-- A cube without its 28-day result two days after day 28 goes to the site, then the manager and the owner.
INSERT INTO "escalation_rules" ("name", "source", "level1_hours", "level2_hours", "level3_hours", "level1_role", "level2_role", "level3_role")
SELECT 'Cube test result due', 'cube_test_due', 0, 48, 120, 'supervisor', 'manager', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'cube_test_due');
--> statement-breakpoint
-- A 28-day result below the grade waits for the engineer's action: the manager, then the owner.
INSERT INTO "escalation_rules" ("name", "source", "level1_hours", "level2_hours", "level3_hours", "level1_role", "level2_role", "level3_role")
SELECT 'Cube result below grade', 'cube_below_grade', 0, 24, 72, 'manager', 'owner', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'cube_below_grade');
