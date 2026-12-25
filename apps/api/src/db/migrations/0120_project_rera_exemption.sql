-- Pass 11, 2.5: a development project books units only with a RERA number or a recorded
-- exemption: the owner's typed reason, with the filed paper if there is one. Re-runnable.
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "rera_exempt_reason" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "rera_exempt_document_id" uuid;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "projects" ADD CONSTRAINT "projects_rera_exempt_document_id_dms_documents_id_fk" FOREIGN KEY ("rera_exempt_document_id") REFERENCES "public"."dms_documents"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "projects" ADD CONSTRAINT "projects_rera_exempt_reason_check" CHECK ("rera_exempt_reason" is null or length(btrim("rera_exempt_reason")) between 10 and 300);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
