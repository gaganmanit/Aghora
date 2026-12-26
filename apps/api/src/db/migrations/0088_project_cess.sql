-- Pass 9, 3.5: whether the 1% building and other construction workers' cess applies to a project
-- (Code on Social Security 2020, section 100). A status with a reason only: nothing is posted.
-- Safe to re-run.
CREATE TABLE IF NOT EXISTS "project_cess" (
	"project_id" uuid PRIMARY KEY NOT NULL REFERENCES "projects"("id"),
	"status" text DEFAULT 'ca_to_confirm' NOT NULL,
	"reason" text,
	"rate_bps" integer DEFAULT 100 NOT NULL,
	"updated_by" uuid REFERENCES "users"("id"),
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "project_cess" DROP CONSTRAINT IF EXISTS "project_cess_status_check";--> statement-breakpoint
ALTER TABLE "project_cess" ADD CONSTRAINT "project_cess_status_check" CHECK ("status" in ('applies', 'exempt', 'ca_to_confirm'));--> statement-breakpoint
ALTER TABLE "project_cess" DROP CONSTRAINT IF EXISTS "project_cess_exempt_reason_check";--> statement-breakpoint
ALTER TABLE "project_cess" ADD CONSTRAINT "project_cess_exempt_reason_check" CHECK ("status" <> 'exempt' or length(btrim(coalesce("reason", ''))) > 0);--> statement-breakpoint
ALTER TABLE "project_cess" DROP CONSTRAINT IF EXISTS "project_cess_rate_check";--> statement-breakpoint
ALTER TABLE "project_cess" ADD CONSTRAINT "project_cess_rate_check" CHECK ("rate_bps" between 0 and 10000);
