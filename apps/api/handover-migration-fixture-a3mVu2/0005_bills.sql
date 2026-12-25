CREATE TABLE "purchase_bill_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bill_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"description" text NOT NULL,
	"hsn_sac" text,
	"account_id" uuid NOT NULL,
	"project_id" uuid,
	"qty" numeric(14, 3) NOT NULL,
	"unit" text NOT NULL,
	"rate_paise" bigint NOT NULL,
	"gst_bps" integer NOT NULL,
	"itc_eligible" boolean DEFAULT true NOT NULL,
	"taxable_paise" bigint NOT NULL,
	"cgst_paise" bigint NOT NULL,
	"sgst_paise" bigint NOT NULL,
	"igst_paise" bigint NOT NULL,
	CONSTRAINT "purchase_bill_lines_bill_line_unique" UNIQUE("bill_id","line_no"),
	CONSTRAINT "purchase_bill_lines_amounts_check" CHECK ("purchase_bill_lines"."rate_paise" >= 0 and "purchase_bill_lines"."taxable_paise" >= 0 and "purchase_bill_lines"."gst_bps" >= 0)
);
--> statement-breakpoint
CREATE TABLE "purchase_bills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"party_id" uuid NOT NULL,
	"bill_no" text NOT NULL,
	"bill_no_norm" text NOT NULL,
	"bill_date" date NOT NULL,
	"fy" text NOT NULL,
	"project_id" uuid,
	"place_of_supply" text NOT NULL,
	"tds_section" text,
	"tds_bps" integer DEFAULT 0 NOT NULL,
	"notes" text,
	"inter_state" boolean NOT NULL,
	"taxable_paise" bigint NOT NULL,
	"cgst_paise" bigint NOT NULL,
	"sgst_paise" bigint NOT NULL,
	"igst_paise" bigint NOT NULL,
	"round_off_paise" bigint NOT NULL,
	"total_paise" bigint NOT NULL,
	"tds_paise" bigint NOT NULL,
	"payable_paise" bigint NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"doc_no" text,
	"journal_entry_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_bills_doc_no_unique" UNIQUE("doc_no"),
	CONSTRAINT "purchase_bills_journal_entry_id_unique" UNIQUE("journal_entry_id"),
	CONSTRAINT "purchase_bills_status_check" CHECK ("purchase_bills"."status" in ('draft', 'submitted', 'verified', 'posted', 'cancelled')),
	CONSTRAINT "purchase_bills_posted_check" CHECK (("purchase_bills"."status" in ('posted', 'cancelled')) = ("purchase_bills"."doc_no" is not null and "purchase_bills"."journal_entry_id" is not null)),
	CONSTRAINT "purchase_bills_tds_section_check" CHECK ("purchase_bills"."tds_section" is null or "purchase_bills"."tds_section" in ('194C-IND', '194C-OTH'))
);
--> statement-breakpoint
CREATE TABLE "sales_invoice_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"invoice_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"description" text NOT NULL,
	"sac" text NOT NULL,
	"taxable_paise" bigint NOT NULL,
	"gst_bps" integer NOT NULL,
	"cgst_paise" bigint NOT NULL,
	"sgst_paise" bigint NOT NULL,
	"igst_paise" bigint NOT NULL,
	CONSTRAINT "sales_invoice_lines_invoice_line_unique" UNIQUE("invoice_id","line_no"),
	CONSTRAINT "sales_invoice_lines_amounts_check" CHECK ("sales_invoice_lines"."taxable_paise" > 0 and "sales_invoice_lines"."gst_bps" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sales_invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"party_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"invoice_date" date NOT NULL,
	"place_of_supply" text NOT NULL,
	"notes" text,
	"inter_state" boolean NOT NULL,
	"taxable_paise" bigint NOT NULL,
	"cgst_paise" bigint NOT NULL,
	"sgst_paise" bigint NOT NULL,
	"igst_paise" bigint NOT NULL,
	"round_off_paise" bigint NOT NULL,
	"total_paise" bigint NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"doc_no" text,
	"journal_entry_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_invoices_doc_no_unique" UNIQUE("doc_no"),
	CONSTRAINT "sales_invoices_journal_entry_id_unique" UNIQUE("journal_entry_id"),
	CONSTRAINT "sales_invoices_status_check" CHECK ("sales_invoices"."status" in ('draft', 'submitted', 'verified', 'posted', 'cancelled')),
	CONSTRAINT "sales_invoices_posted_check" CHECK (("sales_invoices"."status" in ('posted', 'cancelled')) = ("sales_invoices"."doc_no" is not null and "sales_invoices"."journal_entry_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "purchase_bill_lines" ADD CONSTRAINT "purchase_bill_lines_bill_id_purchase_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."purchase_bills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_bill_lines" ADD CONSTRAINT "purchase_bill_lines_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_bill_lines" ADD CONSTRAINT "purchase_bill_lines_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_bills" ADD CONSTRAINT "purchase_bills_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_bills" ADD CONSTRAINT "purchase_bills_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_bills" ADD CONSTRAINT "purchase_bills_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_bills" ADD CONSTRAINT "purchase_bills_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_invoice_lines" ADD CONSTRAINT "sales_invoice_lines_invoice_id_sales_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."sales_invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_bills_party_fy_bill_no_unique" ON "purchase_bills" USING btree ("party_id","fy","bill_no_norm") WHERE "purchase_bills"."status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX "purchase_bills_status_idx" ON "purchase_bills" USING btree ("status");--> statement-breakpoint
CREATE INDEX "purchase_bills_date_idx" ON "purchase_bills" USING btree ("bill_date");--> statement-breakpoint
CREATE INDEX "sales_invoices_status_idx" ON "sales_invoices" USING btree ("status");--> statement-breakpoint
CREATE INDEX "sales_invoices_date_idx" ON "sales_invoices" USING btree ("invoice_date");