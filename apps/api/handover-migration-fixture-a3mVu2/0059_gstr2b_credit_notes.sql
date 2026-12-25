-- Pass 8, 1.3: GSTR-2B credit notes (cdnr, type C) are imported and matched to our debit notes.
-- Existing 2B records stay invoices; existing debit notes keep no supplier note; every statement
-- is re-runnable (IF NOT EXISTS, duplicate_object guarded, constraint replaced by name).
ALTER TABLE "gstr2b_records" ADD COLUMN IF NOT EXISTS "doc_type" text NOT NULL DEFAULT 'invoice';--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "gstr2b_records" ADD CONSTRAINT "gstr2b_records_doc_type_check" CHECK ("doc_type" IN ('invoice', 'credit_note'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "gstr2b_imports" ADD COLUMN IF NOT EXISTS "credit_note_count" integer NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE "debit_notes" ADD COLUMN IF NOT EXISTS "supplier_note_no" text;--> statement-breakpoint
ALTER TABLE "debit_notes" ADD COLUMN IF NOT EXISTS "supplier_note_no_norm" text;--> statement-breakpoint
ALTER TABLE "debit_notes" ADD COLUMN IF NOT EXISTS "supplier_note_date" date;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "debit_notes" ADD CONSTRAINT "debit_notes_supplier_note_check"
    CHECK ("supplier_note_no" IS NULL OR length("supplier_note_no") BETWEEN 1 AND 40);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "gst_recon_items" ADD COLUMN IF NOT EXISTS "debit_note_id" uuid REFERENCES "debit_notes"("id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gst_recon_items_debit_note_idx" ON "gst_recon_items" ("debit_note_id");--> statement-breakpoint
ALTER TABLE "gst_recon_items" DROP CONSTRAINT IF EXISTS "gst_recon_items_side_check";--> statement-breakpoint
ALTER TABLE "gst_recon_items" ADD CONSTRAINT "gst_recon_items_side_check"
  CHECK ("record_id" IS NOT NULL OR "bill_id" IS NOT NULL OR "ra_bill_id" IS NOT NULL OR "debit_note_id" IS NOT NULL);
