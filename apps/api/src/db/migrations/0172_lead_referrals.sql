-- Pass 13, 2.6 (research B4): the client who sent a referral lead, and one ask for a referral
-- after each job (a works job settled or a turnkey house handed over), 7 days later, at most once
-- in 6 months per client. An ask not made because the client was asked within 6 months is kept
-- with its reason, so it is not made later. Only adds; runs twice.
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "referred_by_party_id" uuid REFERENCES "parties"("id");
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "leads" ADD CONSTRAINT "leads_referrer_check" CHECK ("referred_by_party_id" is null or "source" = 'referral');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "after_job_asks" (
  "party_id" uuid NOT NULL REFERENCES "parties"("id"),
  "booking_id" uuid NOT NULL REFERENCES "bookings"("id"),
  "due_on" date NOT NULL,
  "done_at" timestamptz,
  "done_by" uuid REFERENCES "users"("id"),
  "skipped_reason" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("booking_id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "after_job_asks_party_idx" ON "after_job_asks" ("party_id","due_on");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "leads_referred_by_idx" ON "leads" ("referred_by_party_id") WHERE "referred_by_party_id" is not null;
--> statement-breakpoint
INSERT INTO "settings" ("key", "value")
SELECT 'company.google_review_url', 'null'::jsonb
WHERE NOT EXISTS (SELECT 1 FROM "settings" WHERE "key" = 'company.google_review_url');
--> statement-breakpoint
INSERT INTO "escalation_rules" ("name","source","level1_hours","level2_hours","level3_hours","level1_role","level2_role","level3_role")
SELECT 'Ask for a referral', 'after_job_follow_up', 0, 168, 336, 'manager', 'manager', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'after_job_follow_up');
