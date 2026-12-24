-- Pass 10, 2.2: agreed credits on a booking (omitted or downgraded work) and the sales credit note.
-- A credit is proposed, then agreed with the client's signed change filed in Documents, or
-- withdrawn with a reason. An agreed credit lowers the last stage's demand while that stage is not
-- demanded (stage_id), and otherwise raises a sales credit note against the booking's latest posted
-- invoice (credit_note_id). Credit notes are approved like invoices; posting numbers them in the
-- CN series and reverses the invoice's revenue and output tax. Re-runnable.
CREATE TABLE IF NOT EXISTS "sales_credit_notes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "doc_no" text UNIQUE,
  "invoice_id" uuid NOT NULL REFERENCES "sales_invoices"("id"),
  "party_id" uuid NOT NULL REFERENCES "parties"("id"),
  "project_id" uuid NOT NULL REFERENCES "projects"("id"),
  "note_date" date NOT NULL,
  "reason" text NOT NULL,
  "place_of_supply" text NOT NULL,
  "inter_state" boolean NOT NULL,
  "taxable_paise" bigint NOT NULL,
  "cgst_paise" bigint NOT NULL,
  "sgst_paise" bigint NOT NULL,
  "igst_paise" bigint NOT NULL,
  "total_paise" bigint NOT NULL,
  "status" text DEFAULT 'draft' NOT NULL,
  "journal_entry_id" uuid UNIQUE REFERENCES "journal_entries"("id"),
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "posted_at" timestamp with time zone,
  CONSTRAINT "sales_credit_notes_status_check" CHECK ("status" in ('draft', 'submitted', 'verified', 'posted', 'cancelled')),
  CONSTRAINT "sales_credit_notes_posted_check" CHECK (("doc_no" is null) = ("journal_entry_id" is null) and ("status" <> 'posted' or "doc_no" is not null) and ("status" not in ('draft', 'submitted', 'verified') or "doc_no" is null)),
  CONSTRAINT "sales_credit_notes_reason_check" CHECK (length(trim("reason")) >= 3),
  CONSTRAINT "sales_credit_notes_amounts_check" CHECK ("taxable_paise" > 0 and "cgst_paise" >= 0 and "sgst_paise" >= 0 and "igst_paise" >= 0 and "total_paise" = "taxable_paise" + "cgst_paise" + "sgst_paise" + "igst_paise")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sales_credit_notes_invoice_idx" ON "sales_credit_notes" ("invoice_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sales_credit_notes_status_idx" ON "sales_credit_notes" ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sales_credit_notes_date_idx" ON "sales_credit_notes" ("note_date");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "sales_credit_note_lines" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "credit_note_id" uuid NOT NULL REFERENCES "sales_credit_notes"("id"),
  "line_no" integer NOT NULL,
  "description" text NOT NULL,
  "sac" text NOT NULL,
  "taxable_paise" bigint NOT NULL,
  "gst_bps" integer NOT NULL,
  "cgst_paise" bigint NOT NULL,
  "sgst_paise" bigint NOT NULL,
  "igst_paise" bigint NOT NULL,
  CONSTRAINT "sales_credit_note_lines_note_line_unique" UNIQUE ("credit_note_id", "line_no"),
  CONSTRAINT "sales_credit_note_lines_amounts_check" CHECK ("taxable_paise" > 0 and "gst_bps" >= 0 and "cgst_paise" >= 0 and "sgst_paise" >= 0 and "igst_paise" >= 0)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "booking_credits" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "booking_id" uuid NOT NULL REFERENCES "bookings"("id"),
  "credit_no" integer NOT NULL,
  "description" text NOT NULL,
  "amount_paise" bigint NOT NULL,
  "status" text NOT NULL DEFAULT 'proposed',
  "agreed_document_id" uuid REFERENCES "dms_documents"("id"),
  "agreed_by" uuid REFERENCES "users"("id"),
  "agreed_at" timestamptz,
  "stage_id" uuid REFERENCES "booking_stages"("id"),
  "credit_note_id" uuid REFERENCES "sales_credit_notes"("id"),
  "withdrawn_reason" text,
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "booking_credits_amount_check" CHECK ("amount_paise" > 0),
  CONSTRAINT "booking_credits_status_check" CHECK ("status" in ('proposed','agreed','withdrawn')),
  CONSTRAINT "booking_credits_agreed_check" CHECK ("status" <> 'agreed' or ("agreed_document_id" is not null and "agreed_at" is not null)),
  CONSTRAINT "booking_credits_no_unique" UNIQUE ("booking_id", "credit_no")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "booking_credits_booking_idx" ON "booking_credits" ("booking_id");
