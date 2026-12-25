-- Pass 9 review I-4: retry protection for three site writes on poor networks.
-- 1. A return to stock may carry the operator's request id, as an issue does. The check that kept
--    request ids to issues is widened to returns; the unique index (created_by, request_id) stays.
-- 2. A new labourer added on site is remembered by the operator's request id in its own table, so a
--    retried tap returns the labourer already added. Parties are not changed.
-- A delivery without an order uses the request columns grns already has. Safe to re-run.
ALTER TABLE "stock_movements" DROP CONSTRAINT IF EXISTS "stock_movements_issue_request_check";--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_issue_request_check" CHECK (
  ("request_id" is null and "request_fingerprint" is null)
  or ("request_id" is not null and "request_fingerprint" is not null and "request_fingerprint" ~ '^[a-f0-9]{64}$'
      and (("type" = 'ISSUE' and "source_type" = 'issue') or ("type" = 'RETURN' and "source_type" = 'return'))));--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "labourer_requests" (
  "created_by" uuid NOT NULL,
  "request_id" uuid NOT NULL,
  "request_fingerprint" text NOT NULL,
  "party_id" uuid NOT NULL,
  "project_id" uuid NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "labourer_requests_pk" PRIMARY KEY ("created_by", "request_id"),
  CONSTRAINT "labourer_requests_fingerprint_check" CHECK ("request_fingerprint" ~ '^[a-f0-9]{64}$')
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "labourer_requests" ADD CONSTRAINT "labourer_requests_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "users"("id");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "labourer_requests" ADD CONSTRAINT "labourer_requests_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "parties"("id");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "labourer_requests" ADD CONSTRAINT "labourer_requests_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "projects"("id");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
