-- Pass 11, 3.6 (research L2): the answer to "ask your labour consultant about registration", one
-- per project, and one rule for the headcount_reached source: the manager on the day, then the
-- owner after three and seven days. Re-runnable.
CREATE TABLE IF NOT EXISTS "headcount_answers" (
  "project_id" uuid PRIMARY KEY REFERENCES "projects"("id"),
  "reached_on" date NOT NULL,
  "answer" text NOT NULL,
  "answered_on" date NOT NULL,
  "answered_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "headcount_answers_answer_check" CHECK (length(btrim("answer")) between 5 and 500)
);--> statement-breakpoint
INSERT INTO "escalation_rules" ("name", "source", "level1_hours", "level2_hours", "level3_hours", "level1_role", "level2_role", "level3_role")
SELECT 'Headcount may need a registration', 'headcount_reached', 0, 72, 168, 'manager', 'owner', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'headcount_reached');
