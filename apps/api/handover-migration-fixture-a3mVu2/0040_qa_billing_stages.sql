-- Pass 7, 1.3: stages of a project that need a passed inspection before they are marked
-- done or billed. Off by default: a project with no rows bills exactly as before.
CREATE TABLE "qa_billing_stages" (
	"project_id" uuid NOT NULL,
	"milestone_key" text NOT NULL,
	"milestone_name" text NOT NULL,
	"required_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "qa_billing_stages_pkey" PRIMARY KEY ("project_id","milestone_key")
);
--> statement-breakpoint
ALTER TABLE "qa_billing_stages" ADD CONSTRAINT "qa_billing_stages_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qa_billing_stages" ADD CONSTRAINT "qa_billing_stages_required_by_users_id_fk" FOREIGN KEY ("required_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
