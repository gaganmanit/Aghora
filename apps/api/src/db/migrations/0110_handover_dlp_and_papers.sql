-- Pass 10, Group 4 (4.1 to 4.5): the defect repair period's source (the signed agreement, a
-- development unit or the setting) with the reason for a shorter one; the signed certificate and
-- the test records filed in Documents and linked to the handover; the end-of-period inspection; and
-- one rule each for the dlp_ticket_overdue and dlp_ending sources. Re-runnable.
ALTER TABLE "handovers" ADD COLUMN IF NOT EXISTS "dlp_source" text;--> statement-breakpoint
ALTER TABLE "handovers" ADD COLUMN IF NOT EXISTS "dlp_reason" text;--> statement-breakpoint
ALTER TABLE "handovers" ADD COLUMN IF NOT EXISTS "dlp_agreement_no" text;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "handovers" ADD CONSTRAINT "handovers_dlp_source_check" CHECK ("dlp_source" is null or "dlp_source" in ('agreement','development','setting'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "handovers" ADD COLUMN IF NOT EXISTS "signed_certificate_document_id" uuid;--> statement-breakpoint
ALTER TABLE "handovers" ADD COLUMN IF NOT EXISTS "test_records_document_id" uuid;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "handovers" ADD CONSTRAINT "handovers_signed_certificate_document_fk" FOREIGN KEY ("signed_certificate_document_id") REFERENCES "dms_documents"("id");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "handovers" ADD CONSTRAINT "handovers_test_records_document_fk" FOREIGN KEY ("test_records_document_id") REFERENCES "dms_documents"("id");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "handovers" ADD COLUMN IF NOT EXISTS "dlp_end_inspected_on" date;--> statement-breakpoint
ALTER TABLE "handovers" ADD COLUMN IF NOT EXISTS "dlp_end_note" text;--> statement-breakpoint
INSERT INTO "escalation_rules" ("name", "source", "level1_hours", "level2_hours", "level3_hours", "level1_role", "level2_role", "level3_role")
SELECT 'Defect ticket past its date', 'dlp_ticket_overdue', 0, 48, 120, 'manager', 'owner', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'dlp_ticket_overdue');--> statement-breakpoint
INSERT INTO "escalation_rules" ("name", "source", "level1_hours", "level2_hours", "level3_hours", "level1_role", "level2_role", "level3_role")
SELECT 'Defect repair period ending', 'dlp_ending', 0, 168, 336, 'manager', 'owner', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'dlp_ending');
