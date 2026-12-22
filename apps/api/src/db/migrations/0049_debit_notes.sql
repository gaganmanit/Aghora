-- Pass 7, 3.5: supplier debit notes against a posted purchase bill, for goods returned or a
-- price agreed down. Approved like a bill; posting numbers the note (DN series, gapless) and
-- reduces the supplier's balance. Lines name the bill line; a quantity returns goods, no
-- quantity is a price claim.
CREATE TABLE "debit_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bill_id" uuid NOT NULL REFERENCES "purchase_bills"("id"),
	"party_id" uuid NOT NULL REFERENCES "parties"("id"),
	"project_id" uuid REFERENCES "projects"("id"),
	"date" date NOT NULL,
	"reason" text NOT NULL,
	"inter_state" boolean NOT NULL,
	"taxable_paise" bigint NOT NULL,
	"cgst_paise" bigint NOT NULL,
	"sgst_paise" bigint NOT NULL,
	"igst_paise" bigint NOT NULL,
	"total_paise" bigint NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"doc_no" text UNIQUE,
	"journal_entry_id" uuid UNIQUE REFERENCES "journal_entries"("id"),
	"created_by" uuid NOT NULL REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "debit_notes_status_check" CHECK ("status" in ('draft', 'submitted', 'verified', 'posted', 'cancelled')),
	CONSTRAINT "debit_notes_posted_check" CHECK (("doc_no" is null) = ("journal_entry_id" is null) and ("status" <> 'posted' or "doc_no" is not null) and ("status" not in ('draft', 'submitted', 'verified') or "doc_no" is null)),
	CONSTRAINT "debit_notes_reason_check" CHECK (length(trim("reason")) >= 3),
	CONSTRAINT "debit_notes_amounts_check" CHECK ("taxable_paise" > 0 and "cgst_paise" >= 0 and "sgst_paise" >= 0 and "igst_paise" >= 0 and "total_paise" = "taxable_paise" + "cgst_paise" + "sgst_paise" + "igst_paise")
);--> statement-breakpoint
CREATE INDEX "debit_notes_bill_idx" ON "debit_notes" ("bill_id");--> statement-breakpoint
CREATE INDEX "debit_notes_status_idx" ON "debit_notes" ("status");--> statement-breakpoint
CREATE TABLE "debit_note_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"debit_note_id" uuid NOT NULL REFERENCES "debit_notes"("id"),
	"bill_line_id" uuid NOT NULL REFERENCES "purchase_bill_lines"("id"),
	"qty" numeric(14, 3),
	"taxable_paise" bigint NOT NULL,
	"cgst_paise" bigint NOT NULL,
	"sgst_paise" bigint NOT NULL,
	"igst_paise" bigint NOT NULL,
	CONSTRAINT "debit_note_lines_note_line_unique" UNIQUE ("debit_note_id", "bill_line_id"),
	CONSTRAINT "debit_note_lines_qty_check" CHECK ("qty" is null or "qty" > 0),
	CONSTRAINT "debit_note_lines_amounts_check" CHECK ("taxable_paise" > 0 and "cgst_paise" >= 0 and "sgst_paise" >= 0 and "igst_paise" >= 0)
);--> statement-breakpoint
CREATE INDEX "debit_note_lines_bill_line_idx" ON "debit_note_lines" ("bill_line_id");
