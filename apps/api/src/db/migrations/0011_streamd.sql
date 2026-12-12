CREATE TABLE "escalation_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"source" text NOT NULL,
	"condition" text,
	"level1_hours" integer NOT NULL,
	"level2_hours" integer NOT NULL,
	"level3_hours" integer NOT NULL,
	"level1_role" text NOT NULL,
	"level2_role" text NOT NULL,
	"level3_role" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "escalation_rules_levels_check" CHECK ("escalation_rules"."level1_hours" >= 0 and "escalation_rules"."level1_hours" <= "escalation_rules"."level2_hours" and "escalation_rules"."level2_hours" <= "escalation_rules"."level3_hours")
);
--> statement-breakpoint
CREATE TABLE "escalation_tickets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rule_id" uuid,
	"source" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"title" text NOT NULL,
	"link" text,
	"project_id" uuid,
	"since" timestamp with time zone NOT NULL,
	"level" integer NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"escalated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"acknowledged_by" uuid,
	"acknowledged_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"resolution" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "escalation_tickets_level_check" CHECK ("escalation_tickets"."level" between 1 and 3),
	CONSTRAINT "escalation_tickets_status_check" CHECK ("escalation_tickets"."status" in ('open', 'resolved'))
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"severity" text DEFAULT 'info' NOT NULL,
	"title" text NOT NULL,
	"body" text,
	"link" text,
	"entity_type" text,
	"entity_id" text,
	"dedupe_key" text,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notifications_severity_check" CHECK ("notifications"."severity" in ('info', 'success', 'warning', 'critical'))
);
--> statement-breakpoint
CREATE TABLE "project_budgets" (
	"project_id" uuid NOT NULL,
	"head" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"updated_by" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_budgets_project_id_head_pk" PRIMARY KEY("project_id","head"),
	CONSTRAINT "project_budgets_head_check" CHECK ("project_budgets"."head" in ('material', 'labour', 'subcontract', 'assets', 'wastage', 'other')),
	CONSTRAINT "project_budgets_amount_check" CHECK ("project_budgets"."amount_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE "user_preferences" (
	"user_id" uuid NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_preferences_user_id_key_pk" PRIMARY KEY("user_id","key")
);
--> statement-breakpoint
CREATE TABLE "bank_statement_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"statement_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"row_no" integer NOT NULL,
	"date" date NOT NULL,
	"description" text NOT NULL,
	"ref" text,
	"amount_paise" bigint NOT NULL,
	"balance_paise" bigint,
	"fingerprint" text NOT NULL,
	"status" text DEFAULT 'unmatched' NOT NULL,
	"journal_line_id" uuid,
	"matched_by" uuid,
	"matched_at" timestamp with time zone,
	"match_method" text,
	"voucher_id" uuid,
	"ignore_reason" text,
	CONSTRAINT "bank_statement_lines_journal_line_id_unique" UNIQUE("journal_line_id"),
	CONSTRAINT "bank_statement_lines_account_fingerprint_unique" UNIQUE("account_id","fingerprint"),
	CONSTRAINT "bank_statement_lines_status_check" CHECK ("bank_statement_lines"."status" in ('unmatched', 'matched', 'voucher_pending', 'ignored')),
	CONSTRAINT "bank_statement_lines_amount_check" CHECK ("bank_statement_lines"."amount_paise" <> 0),
	CONSTRAINT "bank_statement_lines_matched_check" CHECK (("bank_statement_lines"."status" = 'matched') = ("bank_statement_lines"."journal_line_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "bank_statements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"file_name" text,
	"mapping" jsonb NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"line_count" integer NOT NULL,
	"duplicate_count" integer DEFAULT 0 NOT NULL,
	"closing_balance_paise" bigint,
	"imported_by" uuid NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dms_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"category" text NOT NULL,
	"project_id" uuid,
	"party_id" uuid,
	"folder" text,
	"description" text,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"expiry_date" date,
	"allowed_roles" text[] DEFAULT '{}'::text[] NOT NULL,
	"current_version" integer DEFAULT 1 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dms_documents_category_check" CHECK ("dms_documents"."category" in ('project', 'jv_land', 'client', 'vendor', 'contractor', 'statutory', 'company')),
	CONSTRAINT "dms_documents_project_check" CHECK ("dms_documents"."category" <> 'project' or "dms_documents"."project_id" is not null),
	CONSTRAINT "dms_documents_party_check" CHECK ("dms_documents"."category" not in ('client', 'vendor', 'contractor') or "dms_documents"."party_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "dms_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"filename" text NOT NULL,
	"mime" text NOT NULL,
	"size" bigint NOT NULL,
	"storage_key" text NOT NULL,
	"note" text,
	"uploaded_by" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dms_versions_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "dms_versions_document_version_unique" UNIQUE("document_id","version"),
	CONSTRAINT "dms_versions_size_check" CHECK ("dms_versions"."size" >= 0)
);
--> statement-breakpoint
CREATE TABLE "gst_advance_adjustments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"advance_id" uuid NOT NULL,
	"sales_invoice_id" uuid NOT NULL,
	"date" date NOT NULL,
	"taxable_paise" bigint NOT NULL,
	"cgst_paise" bigint NOT NULL,
	"sgst_paise" bigint NOT NULL,
	"igst_paise" bigint NOT NULL,
	"voucher_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gst_advance_adjustments_check" CHECK ("gst_advance_adjustments"."taxable_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "gst_advances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"receipt_voucher_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"project_id" uuid,
	"received_on" date NOT NULL,
	"amount_paise" bigint NOT NULL,
	"gst_bps" integer NOT NULL,
	"place_of_supply" text NOT NULL,
	"inter_state" boolean NOT NULL,
	"taxable_paise" bigint NOT NULL,
	"cgst_paise" bigint NOT NULL,
	"sgst_paise" bigint NOT NULL,
	"igst_paise" bigint NOT NULL,
	"tax_voucher_id" uuid,
	"note" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gst_advances_voucher_party_unique" UNIQUE("receipt_voucher_id","party_id"),
	CONSTRAINT "gst_advances_amounts_check" CHECK ("gst_advances"."amount_paise" > 0 and "gst_advances"."taxable_paise" >= 0 and "gst_advances"."gst_bps" >= 0)
);
--> statement-breakpoint
CREATE TABLE "gst_recon_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"period" text NOT NULL,
	"status" text NOT NULL,
	"record_id" uuid,
	"record_key" text,
	"bill_id" uuid,
	"party_id" uuid,
	"ctin" text,
	"invoice_no" text NOT NULL,
	"portal_date" date,
	"books_date" date,
	"portal_taxable_paise" bigint,
	"books_taxable_paise" bigint,
	"portal_tax_paise" bigint,
	"books_tax_paise" bigint,
	"itc_at_risk_paise" bigint DEFAULT 0 NOT NULL,
	"detail" text,
	"resolution" text DEFAULT 'open' NOT NULL,
	"note" text,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gst_recon_items_status_check" CHECK ("gst_recon_items"."status" in ('matched', 'amount_mismatch', 'date_mismatch', 'gstin_mismatch', 'missing_in_books', 'missing_in_2b')),
	CONSTRAINT "gst_recon_items_resolution_check" CHECK ("gst_recon_items"."resolution" in ('open', 'accepted', 'flagged')),
	CONSTRAINT "gst_recon_items_side_check" CHECK ("gst_recon_items"."record_id" is not null or "gst_recon_items"."bill_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "gstr2b_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"period" text NOT NULL,
	"file_name" text,
	"gstin" text,
	"generated_on" date,
	"invoice_count" integer NOT NULL,
	"skipped" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"replaced_at" timestamp with time zone,
	"imported_by" uuid NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gstr2b_imports_period_check" CHECK ("gstr2b_imports"."period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);
--> statement-breakpoint
CREATE TABLE "gstr2b_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"import_id" uuid NOT NULL,
	"period" text NOT NULL,
	"ctin" text NOT NULL,
	"supplier_name" text,
	"invoice_no" text NOT NULL,
	"invoice_no_norm" text NOT NULL,
	"invoice_date" date NOT NULL,
	"invoice_value_paise" bigint NOT NULL,
	"taxable_paise" bigint NOT NULL,
	"igst_paise" bigint NOT NULL,
	"cgst_paise" bigint NOT NULL,
	"sgst_paise" bigint NOT NULL,
	"cess_paise" bigint NOT NULL,
	"place_of_supply" text,
	"reverse_charge" boolean NOT NULL,
	"itc_available" boolean NOT NULL,
	"party_id" uuid
);
--> statement-breakpoint
ALTER TABLE "escalation_rules" ADD CONSTRAINT "escalation_rules_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "escalation_tickets" ADD CONSTRAINT "escalation_tickets_rule_id_escalation_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."escalation_rules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "escalation_tickets" ADD CONSTRAINT "escalation_tickets_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "escalation_tickets" ADD CONSTRAINT "escalation_tickets_acknowledged_by_users_id_fk" FOREIGN KEY ("acknowledged_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_budgets" ADD CONSTRAINT "project_budgets_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_budgets" ADD CONSTRAINT "project_budgets_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_preferences" ADD CONSTRAINT "user_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_statement_id_bank_statements_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."bank_statements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_matched_by_users_id_fk" FOREIGN KEY ("matched_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_voucher_id_vouchers_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."vouchers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statements" ADD CONSTRAINT "bank_statements_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statements" ADD CONSTRAINT "bank_statements_imported_by_users_id_fk" FOREIGN KEY ("imported_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dms_documents" ADD CONSTRAINT "dms_documents_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dms_documents" ADD CONSTRAINT "dms_documents_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dms_documents" ADD CONSTRAINT "dms_documents_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dms_versions" ADD CONSTRAINT "dms_versions_document_id_dms_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."dms_documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dms_versions" ADD CONSTRAINT "dms_versions_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gst_advance_adjustments" ADD CONSTRAINT "gst_advance_adjustments_advance_id_gst_advances_id_fk" FOREIGN KEY ("advance_id") REFERENCES "public"."gst_advances"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gst_advance_adjustments" ADD CONSTRAINT "gst_advance_adjustments_sales_invoice_id_sales_invoices_id_fk" FOREIGN KEY ("sales_invoice_id") REFERENCES "public"."sales_invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gst_advance_adjustments" ADD CONSTRAINT "gst_advance_adjustments_voucher_id_vouchers_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."vouchers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gst_advance_adjustments" ADD CONSTRAINT "gst_advance_adjustments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gst_advances" ADD CONSTRAINT "gst_advances_receipt_voucher_id_vouchers_id_fk" FOREIGN KEY ("receipt_voucher_id") REFERENCES "public"."vouchers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gst_advances" ADD CONSTRAINT "gst_advances_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gst_advances" ADD CONSTRAINT "gst_advances_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gst_advances" ADD CONSTRAINT "gst_advances_tax_voucher_id_vouchers_id_fk" FOREIGN KEY ("tax_voucher_id") REFERENCES "public"."vouchers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gst_advances" ADD CONSTRAINT "gst_advances_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gst_recon_items" ADD CONSTRAINT "gst_recon_items_record_id_gstr2b_records_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."gstr2b_records"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gst_recon_items" ADD CONSTRAINT "gst_recon_items_bill_id_purchase_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."purchase_bills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gst_recon_items" ADD CONSTRAINT "gst_recon_items_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gst_recon_items" ADD CONSTRAINT "gst_recon_items_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gstr2b_imports" ADD CONSTRAINT "gstr2b_imports_imported_by_users_id_fk" FOREIGN KEY ("imported_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gstr2b_records" ADD CONSTRAINT "gstr2b_records_import_id_gstr2b_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."gstr2b_imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gstr2b_records" ADD CONSTRAINT "gstr2b_records_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "escalation_tickets_open_unique" ON "escalation_tickets" USING btree ("rule_id","entity_type","entity_id") WHERE "escalation_tickets"."status" = 'open';--> statement-breakpoint
CREATE INDEX "escalation_tickets_status_idx" ON "escalation_tickets" USING btree ("status");--> statement-breakpoint
CREATE INDEX "notifications_user_idx" ON "notifications" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "notifications_unread_idx" ON "notifications" USING btree ("user_id") WHERE "notifications"."read_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_dedupe_unique" ON "notifications" USING btree ("user_id","dedupe_key") WHERE "notifications"."dedupe_key" is not null;--> statement-breakpoint
CREATE INDEX "bank_statement_lines_account_date_idx" ON "bank_statement_lines" USING btree ("account_id","date");--> statement-breakpoint
CREATE INDEX "bank_statements_account_idx" ON "bank_statements" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "dms_documents_category_idx" ON "dms_documents" USING btree ("category");--> statement-breakpoint
CREATE INDEX "dms_documents_project_idx" ON "dms_documents" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "dms_documents_party_idx" ON "dms_documents" USING btree ("party_id");--> statement-breakpoint
CREATE INDEX "dms_documents_expiry_idx" ON "dms_documents" USING btree ("expiry_date");--> statement-breakpoint
CREATE INDEX "gst_advance_adjustments_advance_idx" ON "gst_advance_adjustments" USING btree ("advance_id");--> statement-breakpoint
CREATE INDEX "gst_recon_items_period_idx" ON "gst_recon_items" USING btree ("period","status");--> statement-breakpoint
CREATE INDEX "gst_recon_items_bill_idx" ON "gst_recon_items" USING btree ("bill_id");--> statement-breakpoint
CREATE INDEX "gstr2b_imports_period_idx" ON "gstr2b_imports" USING btree ("period");--> statement-breakpoint
CREATE INDEX "gstr2b_records_import_idx" ON "gstr2b_records" USING btree ("import_id");--> statement-breakpoint
CREATE INDEX "gstr2b_records_key_idx" ON "gstr2b_records" USING btree ("ctin","invoice_no_norm");--> statement-breakpoint
INSERT INTO "escalation_rules" ("name", "source", "condition", "level1_hours", "level2_hours", "level3_hours", "level1_role", "level2_role", "level3_role") VALUES
  ('Documents waiting for approval', 'approval_pending', NULL, 24, 48, 72, 'accountant', 'manager', 'owner'),
  ('Expired documents not renewed', 'document_expiry', NULL, 0, 72, 168, 'accountant', 'manager', 'owner'),
  ('GSTR-2B mismatches not resolved', 'gst_mismatch', NULL, 72, 168, 336, 'accountant', 'manager', 'owner'),
  ('Bank lines not reconciled', 'bank_unreconciled', NULL, 168, 336, 720, 'accountant', 'accountant', 'owner');
