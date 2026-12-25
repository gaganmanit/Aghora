-- Pass 8, 4.5: a project document whose new versions are sent to the site, and who has seen each version.
ALTER TABLE "dms_documents" ADD COLUMN IF NOT EXISTS "send_to_site" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "dms_acknowledgements" (
	"version_id" uuid NOT NULL REFERENCES "dms_versions"("id"),
	"user_id" uuid NOT NULL REFERENCES "users"("id"),
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dms_acknowledgements_pk" PRIMARY KEY ("version_id", "user_id")
);
--> statement-breakpoint
-- Pass 8, 4.6: a record that a monthly return was filed or TDS deposited (ARN or challan number).
CREATE TABLE IF NOT EXISTS "compliance_filings" (
	"kind" text NOT NULL,
	"period" text NOT NULL,
	"filed_on" date NOT NULL,
	"reference" text NOT NULL,
	"filed_by" uuid NOT NULL REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "compliance_filings_pk" PRIMARY KEY ("kind", "period"),
	CONSTRAINT "compliance_filings_kind_check" CHECK ("kind" in ('gstr1', 'gstr3b', 'tds_deposit')),
	CONSTRAINT "compliance_filings_period_check" CHECK ("period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "compliance_filings_reference_check" CHECK (length(trim("reference")) >= 3)
);
--> statement-breakpoint
-- A return or deposit not marked filed from 3 days before its due date: the accountant, then the owner.
INSERT INTO "escalation_rules" ("name", "source", "level1_hours", "level2_hours", "level3_hours", "level1_role", "level2_role", "level3_role")
SELECT 'Return or deposit due', 'statutory_due', 0, 48, 72, 'accountant', 'accountant', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'statutory_due');
