-- Pass 8, 3.7: cash paid out at a site from its imprest (1160), recorded on the phone: a spend to
-- a head, or kharchi (an advance) to a labourer. Approval posts it; doc_no is the entry's number.
CREATE TABLE IF NOT EXISTS "site_cash_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL REFERENCES "projects"("id"),
	"date" date NOT NULL,
	"kind" text NOT NULL,
	"account_id" uuid REFERENCES "accounts"("id"),
	"labour_party_id" uuid REFERENCES "parties"("id"),
	"amount_paise" bigint NOT NULL,
	"note" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"doc_no" text UNIQUE,
	"journal_entry_id" uuid UNIQUE REFERENCES "journal_entries"("id"),
	"created_by" uuid NOT NULL REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "site_cash_entries_kind_check" CHECK ("kind" in ('spend', 'kharchi')),
	CONSTRAINT "site_cash_entries_status_check" CHECK ("status" in ('draft', 'submitted', 'verified', 'posted', 'cancelled')),
	CONSTRAINT "site_cash_entries_amount_check" CHECK ("amount_paise" > 0),
	CONSTRAINT "site_cash_entries_spend_check" CHECK (("kind" = 'spend') = ("account_id" is not null)),
	CONSTRAINT "site_cash_entries_kharchi_check" CHECK (("kind" = 'kharchi') = ("labour_party_id" is not null)),
	CONSTRAINT "site_cash_entries_posted_check" CHECK (("doc_no" is null) = ("journal_entry_id" is null) and ("status" <> 'posted' or "doc_no" is not null) and ("status" not in ('draft', 'submitted', 'verified') or "doc_no" is null))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "site_cash_entries_project_idx" ON "site_cash_entries" ("project_id", "date");
