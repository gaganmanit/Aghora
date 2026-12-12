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
CREATE TABLE "contractor_profiles" (
	"party_id" uuid PRIMARY KEY NOT NULL,
	"model" text NOT NULL,
	"trades" text,
	"default_retention_bps" integer DEFAULT 500 NOT NULL,
	"tds_section" text,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contractor_profiles_model_check" CHECK ("contractor_profiles"."model" in ('sqft_rate', 'labour_only', 'both')),
	CONSTRAINT "contractor_profiles_retention_check" CHECK ("contractor_profiles"."default_retention_bps" between 0 and 10000),
	CONSTRAINT "contractor_profiles_tds_check" CHECK ("contractor_profiles"."tds_section" is null or "contractor_profiles"."tds_section" in ('194C-IND', '194C-OTH'))
);
--> statement-breakpoint
CREATE TABLE "material_norms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"activity_uom" text NOT NULL,
	"item_id" uuid NOT NULL,
	"qty_per_unit" numeric(14, 3) NOT NULL,
	"tolerance_pct" numeric(5, 2) DEFAULT '10' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "material_norms_name_unique" UNIQUE("name"),
	CONSTRAINT "material_norms_qty_check" CHECK ("material_norms"."qty_per_unit" > 0),
	CONSTRAINT "material_norms_tolerance_check" CHECK ("material_norms"."tolerance_pct" between 0 and 100)
);
--> statement-breakpoint
CREATE TABLE "measurement_books" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doc_no" text,
	"work_order_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"contractor_id" uuid NOT NULL,
	"mb_date" date NOT NULL,
	"notes" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"verified_at" timestamp with time zone,
	"ra_bill_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "measurement_books_doc_no_unique" UNIQUE("doc_no"),
	CONSTRAINT "measurement_books_status_check" CHECK ("measurement_books"."status" in ('draft', 'submitted', 'verified', 'posted', 'cancelled')),
	CONSTRAINT "measurement_books_numbered_check" CHECK ("measurement_books"."status" <> 'posted' or ("measurement_books"."doc_no" is not null and "measurement_books"."verified_at" is not null)),
	CONSTRAINT "measurement_books_billed_check" CHECK ("measurement_books"."ra_bill_id" is null or "measurement_books"."status" = 'posted')
);
--> statement-breakpoint
CREATE TABLE "measurement_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mb_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"wo_item_id" uuid NOT NULL,
	"location" text,
	"description" text,
	"nos" numeric(12, 3) DEFAULT '1' NOT NULL,
	"length" numeric(12, 3),
	"breadth" numeric(12, 3),
	"height" numeric(12, 3),
	"qty" numeric(14, 3) NOT NULL,
	"deduction" boolean DEFAULT false NOT NULL,
	CONSTRAINT "measurement_lines_line_unique" UNIQUE("mb_id","line_no"),
	CONSTRAINT "measurement_lines_sign_check" CHECK (("measurement_lines"."deduction" and "measurement_lines"."qty" < 0) or (not "measurement_lines"."deduction" and "measurement_lines"."qty" > 0))
);
--> statement-breakpoint
CREATE TABLE "ra_bill_deductions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ra_bill_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"kind" text NOT NULL,
	"reason" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"recovery_id" uuid,
	CONSTRAINT "ra_bill_deductions_line_unique" UNIQUE("ra_bill_id","line_no"),
	CONSTRAINT "ra_bill_deductions_kind_check" CHECK ("ra_bill_deductions"."kind" in ('wastage', 'excess_material', 'penalty', 'other')),
	CONSTRAINT "ra_bill_deductions_amount_check" CHECK ("ra_bill_deductions"."amount_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "ra_bill_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ra_bill_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"wo_item_id" uuid NOT NULL,
	"description" text NOT NULL,
	"uom" text NOT NULL,
	"rate_paise" bigint NOT NULL,
	"gst_bps" integer NOT NULL,
	"prev_qty" numeric(14, 3) NOT NULL,
	"this_qty" numeric(14, 3) NOT NULL,
	"taxable_paise" bigint NOT NULL,
	"cgst_paise" bigint NOT NULL,
	"sgst_paise" bigint NOT NULL,
	"igst_paise" bigint NOT NULL,
	CONSTRAINT "ra_bill_lines_line_unique" UNIQUE("ra_bill_id","line_no"),
	CONSTRAINT "ra_bill_lines_qty_check" CHECK ("ra_bill_lines"."this_qty" > 0 and "ra_bill_lines"."prev_qty" >= 0)
);
--> statement-breakpoint
CREATE TABLE "ra_bills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"work_order_id" uuid NOT NULL,
	"contractor_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"ra_seq" integer NOT NULL,
	"bill_date" date NOT NULL,
	"fy" text NOT NULL,
	"contractor_bill_no" text,
	"place_of_supply" text NOT NULL,
	"inter_state" boolean NOT NULL,
	"gst_registered" boolean NOT NULL,
	"itc_eligible" boolean DEFAULT true NOT NULL,
	"retention_bps" integer NOT NULL,
	"tds_section" text,
	"tds_bps" integer DEFAULT 0 NOT NULL,
	"previous_gross_paise" bigint NOT NULL,
	"gross_paise" bigint NOT NULL,
	"cgst_paise" bigint NOT NULL,
	"sgst_paise" bigint NOT NULL,
	"igst_paise" bigint NOT NULL,
	"round_off_paise" bigint NOT NULL,
	"total_paise" bigint NOT NULL,
	"retention_paise" bigint NOT NULL,
	"tds_paise" bigint NOT NULL,
	"advance_recovery_paise" bigint NOT NULL,
	"deductions_paise" bigint NOT NULL,
	"net_payable_paise" bigint NOT NULL,
	"notes" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"doc_no" text,
	"journal_entry_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ra_bills_doc_no_unique" UNIQUE("doc_no"),
	CONSTRAINT "ra_bills_journal_entry_id_unique" UNIQUE("journal_entry_id"),
	CONSTRAINT "ra_bills_status_check" CHECK ("ra_bills"."status" in ('draft', 'submitted', 'verified', 'posted', 'cancelled')),
	CONSTRAINT "ra_bills_posted_check" CHECK (("ra_bills"."doc_no" is null) = ("ra_bills"."journal_entry_id" is null) and ("ra_bills"."status" <> 'posted' or "ra_bills"."doc_no" is not null) and ("ra_bills"."status" not in ('draft', 'submitted', 'verified') or "ra_bills"."doc_no" is null)),
	CONSTRAINT "ra_bills_tds_check" CHECK ("ra_bills"."tds_section" is null or "ra_bills"."tds_section" in ('194C-IND', '194C-OTH')),
	CONSTRAINT "ra_bills_amounts_check" CHECK ("ra_bills"."gross_paise" > 0 and "ra_bills"."net_payable_paise" >= 0 and "ra_bills"."retention_paise" >= 0 and "ra_bills"."advance_recovery_paise" >= 0 and "ra_bills"."deductions_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE "rate_card_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rate_card_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"description" text NOT NULL,
	"uom" text NOT NULL,
	"measure_type" text NOT NULL,
	"rate_paise" bigint NOT NULL,
	"gst_bps" integer NOT NULL,
	"sac" text,
	"norm_id" uuid,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "rate_card_items_measure_check" CHECK ("rate_card_items"."measure_type" in ('area', 'volume', 'length', 'count', 'direct')),
	CONSTRAINT "rate_card_items_rate_check" CHECK ("rate_card_items"."rate_paise" > 0 and "rate_card_items"."gst_bps" between 0 and 10000)
);
--> statement-breakpoint
CREATE TABLE "rate_cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contractor_id" uuid NOT NULL,
	"title" text NOT NULL,
	"valid_from" date NOT NULL,
	"notes" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "work_order_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"work_order_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"rate_item_id" uuid NOT NULL,
	"description" text NOT NULL,
	"uom" text NOT NULL,
	"measure_type" text NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"rate_paise" bigint NOT NULL,
	"card_rate_paise" bigint NOT NULL,
	"gst_bps" integer NOT NULL,
	"sac" text,
	"norm_id" uuid,
	"amount_paise" bigint NOT NULL,
	CONSTRAINT "work_order_items_line_unique" UNIQUE("work_order_id","line_no"),
	CONSTRAINT "work_order_items_qty_check" CHECK ("work_order_items"."qty" > 0 and "work_order_items"."rate_paise" > 0 and "work_order_items"."amount_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE "work_order_milestones" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"work_order_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"name" text NOT NULL,
	"due_date" date,
	"share_bps" integer,
	"status" text DEFAULT 'pending' NOT NULL,
	"achieved_on" date,
	"achieved_by" uuid,
	"note" text,
	CONSTRAINT "work_order_milestones_line_unique" UNIQUE("work_order_id","line_no"),
	CONSTRAINT "work_order_milestones_status_check" CHECK ("work_order_milestones"."status" in ('pending', 'achieved')),
	CONSTRAINT "work_order_milestones_achieved_check" CHECK (("work_order_milestones"."status" = 'achieved') = ("work_order_milestones"."achieved_on" is not null))
);
--> statement-breakpoint
CREATE TABLE "work_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doc_no" text,
	"contractor_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"rate_card_id" uuid NOT NULL,
	"contract_model" text NOT NULL,
	"title" text NOT NULL,
	"scope" text,
	"wo_date" date NOT NULL,
	"start_date" date,
	"end_date" date,
	"retention_bps" integer NOT NULL,
	"advance_paise" bigint DEFAULT 0 NOT NULL,
	"advance_recovery_bps" integer DEFAULT 0 NOT NULL,
	"tds_section" text,
	"terms" text,
	"value_paise" bigint NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"work_status" text DEFAULT 'open' NOT NULL,
	"close_reason" text,
	"closed_at" timestamp with time zone,
	"issued_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_orders_doc_no_unique" UNIQUE("doc_no"),
	CONSTRAINT "work_orders_status_check" CHECK ("work_orders"."status" in ('draft', 'submitted', 'verified', 'posted', 'cancelled')),
	CONSTRAINT "work_orders_model_check" CHECK ("work_orders"."contract_model" in ('sqft_rate', 'labour_only')),
	CONSTRAINT "work_orders_work_status_check" CHECK ("work_orders"."work_status" in ('open', 'closed')),
	CONSTRAINT "work_orders_numbered_check" CHECK ("work_orders"."status" <> 'posted' or "work_orders"."doc_no" is not null),
	CONSTRAINT "work_orders_closed_check" CHECK (("work_orders"."work_status" = 'closed') = ("work_orders"."close_reason" is not null)),
	CONSTRAINT "work_orders_rates_check" CHECK ("work_orders"."retention_bps" between 0 and 10000 and "work_orders"."advance_recovery_bps" between 0 and 10000 and "work_orders"."advance_paise" >= 0),
	CONSTRAINT "work_orders_tds_check" CHECK ("work_orders"."tds_section" is null or "work_orders"."tds_section" in ('194C-IND', '194C-OTH')),
	CONSTRAINT "work_orders_dates_check" CHECK ("work_orders"."end_date" is null or "work_orders"."start_date" is null or "work_orders"."end_date" >= "work_orders"."start_date")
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
CREATE TABLE "asset_verifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"found_qty" integer NOT NULL,
	"condition" text NOT NULL,
	"note" text,
	"lat" double precision,
	"lng" double precision,
	"accuracy_m" double precision,
	"status" text DEFAULT 'draft' NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"recorded_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_verifications_status_check" CHECK ("asset_verifications"."status" in ('draft', 'posted', 'cancelled')),
	CONSTRAINT "asset_verifications_recorded_check" CHECK (("asset_verifications"."status" = 'posted') = ("asset_verifications"."recorded_at" is not null)),
	CONSTRAINT "asset_verifications_found_check" CHECK ("asset_verifications"."found_qty" >= 0)
);
--> statement-breakpoint
CREATE TABLE "asset_writeoffs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doc_no" text,
	"asset_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"writeoff_date" date NOT NULL,
	"qty" integer NOT NULL,
	"reason" text NOT NULL,
	"note" text NOT NULL,
	"contractor_id" uuid,
	"value_paise" bigint,
	"status" text DEFAULT 'draft' NOT NULL,
	"journal_entry_id" uuid,
	"posted_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_writeoffs_doc_no_unique" UNIQUE("doc_no"),
	CONSTRAINT "asset_writeoffs_status_check" CHECK ("asset_writeoffs"."status" in ('draft', 'submitted', 'posted', 'cancelled')),
	CONSTRAINT "asset_writeoffs_numbered_check" CHECK ("asset_writeoffs"."status" in ('draft', 'cancelled') or "asset_writeoffs"."doc_no" is not null),
	CONSTRAINT "asset_writeoffs_reason_check" CHECK ("asset_writeoffs"."reason" in ('lost', 'stolen', 'damaged_beyond_repair', 'scrapped')),
	CONSTRAINT "asset_writeoffs_qty_check" CHECK ("asset_writeoffs"."qty" >= 1)
);
--> statement-breakpoint
CREATE TABLE "contractor_recoveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contractor_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"source_no" text NOT NULL,
	"description" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"ra_bill_ref" text,
	"ra_bill_id" uuid,
	"recovered_on" date,
	"waive_reason" text,
	"settled_by" uuid,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contractor_recoveries_source_unique" UNIQUE("source_type","source_id"),
	CONSTRAINT "contractor_recoveries_status_check" CHECK ("contractor_recoveries"."status" in ('open', 'recovered', 'waived')),
	CONSTRAINT "contractor_recoveries_source_check" CHECK ("contractor_recoveries"."source_type" in ('wastage', 'asset_writeoff')),
	CONSTRAINT "contractor_recoveries_amount_check" CHECK ("contractor_recoveries"."amount_paise" > 0),
	CONSTRAINT "contractor_recoveries_recovered_check" CHECK (("contractor_recoveries"."status" = 'recovered') = ("contractor_recoveries"."ra_bill_ref" is not null and "contractor_recoveries"."recovered_on" is not null)),
	CONSTRAINT "contractor_recoveries_waived_check" CHECK (("contractor_recoveries"."status" = 'waived') = ("contractor_recoveries"."waive_reason" is not null))
);
--> statement-breakpoint
CREATE TABLE "site_asset_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid NOT NULL,
	"event" text NOT NULL,
	"date" date NOT NULL,
	"from_project_id" uuid,
	"to_project_id" uuid,
	"from_custodian" text,
	"to_custodian" text,
	"from_condition" text,
	"to_condition" text,
	"qty" integer,
	"note" text,
	"source_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "site_asset_events_event_check" CHECK ("site_asset_events"."event" in ('register', 'transfer', 'custody', 'condition', 'verify', 'write_off'))
);
--> statement-breakpoint
CREATE TABLE "site_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tag" text NOT NULL,
	"name" text NOT NULL,
	"category" text NOT NULL,
	"item_id" uuid,
	"make_model" text,
	"serial_no" text,
	"qty" integer NOT NULL,
	"original_qty" integer NOT NULL,
	"cost_paise" bigint NOT NULL,
	"original_cost_paise" bigint NOT NULL,
	"capitalised" boolean NOT NULL,
	"source" text NOT NULL,
	"acquired_on" date NOT NULL,
	"purchase_order_id" uuid,
	"purchase_bill_id" uuid,
	"purchase_ref" text,
	"project_id" uuid NOT NULL,
	"custodian_type" text NOT NULL,
	"custodian_user_id" uuid,
	"custodian_contractor_id" uuid,
	"condition" text DEFAULT 'active' NOT NULL,
	"last_verified_on" date,
	"notes" text,
	"journal_entry_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "site_assets_tag_unique" UNIQUE("tag"),
	CONSTRAINT "site_assets_category_check" CHECK ("site_assets"."category" in ('tool', 'machinery')),
	CONSTRAINT "site_assets_condition_check" CHECK ("site_assets"."condition" in ('active', 'under_repair', 'damaged', 'written_off')),
	CONSTRAINT "site_assets_source_check" CHECK ("site_assets"."source" in ('site_stock', 'direct')),
	CONSTRAINT "site_assets_custodian_check" CHECK (("site_assets"."custodian_type" = 'user' and "site_assets"."custodian_user_id" is not null and "site_assets"."custodian_contractor_id" is null) or ("site_assets"."custodian_type" = 'contractor' and "site_assets"."custodian_contractor_id" is not null and "site_assets"."custodian_user_id" is null)),
	CONSTRAINT "site_assets_qty_check" CHECK ("site_assets"."qty" >= 0 and "site_assets"."qty" <= "site_assets"."original_qty" and "site_assets"."original_qty" >= 1),
	CONSTRAINT "site_assets_cost_check" CHECK ("site_assets"."cost_paise" >= 0 and "site_assets"."cost_paise" <= "site_assets"."original_cost_paise"),
	CONSTRAINT "site_assets_written_off_check" CHECK (("site_assets"."condition" = 'written_off') = ("site_assets"."qty" = 0))
);
--> statement-breakpoint
CREATE TABLE "stock_audit_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"audit_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"book_qty" numeric(14, 3) NOT NULL,
	"counted_qty" numeric(14, 3),
	"remark" text,
	"flagged" boolean DEFAULT false NOT NULL,
	"unit_cost_paise" bigint,
	"variance_value_paise" bigint,
	CONSTRAINT "stock_audit_lines_audit_item_unique" UNIQUE("audit_id","item_id"),
	CONSTRAINT "stock_audit_lines_counted_check" CHECK ("stock_audit_lines"."counted_qty" is null or "stock_audit_lines"."counted_qty" >= 0)
);
--> statement-breakpoint
CREATE TABLE "stock_audits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doc_no" text,
	"project_id" uuid NOT NULL,
	"audit_date" date NOT NULL,
	"note" text,
	"tolerance_pct" double precision,
	"flagged_count" integer DEFAULT 0 NOT NULL,
	"shortage_paise" bigint DEFAULT 0 NOT NULL,
	"excess_paise" bigint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"journal_entry_id" uuid,
	"posted_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_audits_doc_no_unique" UNIQUE("doc_no"),
	CONSTRAINT "stock_audits_status_check" CHECK ("stock_audits"."status" in ('draft', 'submitted', 'posted', 'cancelled')),
	CONSTRAINT "stock_audits_numbered_check" CHECK ("stock_audits"."status" in ('draft', 'cancelled') or "stock_audits"."doc_no" is not null),
	CONSTRAINT "stock_audits_value_check" CHECK ("stock_audits"."shortage_paise" >= 0 and "stock_audits"."excess_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE "stock_transfer_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"transfer_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_id" uuid NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"unit_cost_paise" bigint,
	"value_paise" bigint,
	CONSTRAINT "stock_transfer_lines_line_unique" UNIQUE("transfer_id","line_no"),
	CONSTRAINT "stock_transfer_lines_qty_check" CHECK ("stock_transfer_lines"."qty" > 0)
);
--> statement-breakpoint
CREATE TABLE "stock_transfers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doc_no" text,
	"from_project_id" uuid NOT NULL,
	"to_project_id" uuid NOT NULL,
	"transfer_date" date NOT NULL,
	"vehicle_no" text,
	"note" text,
	"value_paise" bigint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"journal_entry_id" uuid,
	"posted_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_transfers_doc_no_unique" UNIQUE("doc_no"),
	CONSTRAINT "stock_transfers_status_check" CHECK ("stock_transfers"."status" in ('draft', 'submitted', 'posted', 'cancelled')),
	CONSTRAINT "stock_transfers_numbered_check" CHECK ("stock_transfers"."status" in ('draft', 'cancelled') or "stock_transfers"."doc_no" is not null),
	CONSTRAINT "stock_transfers_sites_check" CHECK ("stock_transfers"."from_project_id" <> "stock_transfers"."to_project_id")
);
--> statement-breakpoint
CREATE TABLE "wastage_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doc_no" text,
	"project_id" uuid NOT NULL,
	"wastage_date" date NOT NULL,
	"item_id" uuid NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"reason" text NOT NULL,
	"note" text NOT NULL,
	"contractor_id" uuid,
	"unit_cost_paise" bigint,
	"value_paise" bigint,
	"status" text DEFAULT 'draft' NOT NULL,
	"journal_entry_id" uuid,
	"posted_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wastage_logs_doc_no_unique" UNIQUE("doc_no"),
	CONSTRAINT "wastage_logs_status_check" CHECK ("wastage_logs"."status" in ('draft', 'submitted', 'posted', 'cancelled')),
	CONSTRAINT "wastage_logs_numbered_check" CHECK ("wastage_logs"."status" in ('draft', 'cancelled') or "wastage_logs"."doc_no" is not null),
	CONSTRAINT "wastage_logs_reason_check" CHECK ("wastage_logs"."reason" in ('transit_damage', 'handling', 'rework', 'theft', 'expiry')),
	CONSTRAINT "wastage_logs_qty_check" CHECK ("wastage_logs"."qty" > 0)
);
--> statement-breakpoint
CREATE TABLE "jv_agreements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"village" text NOT NULL,
	"tehsil" text,
	"district" text NOT NULL,
	"khasra_nos" text NOT NULL,
	"area_sqft" numeric(14, 3) NOT NULL,
	"share_model" text NOT NULL,
	"owner_share_bps" integer NOT NULL,
	"deposit_paise" bigint DEFAULT 0 NOT NULL,
	"advance_paise" bigint DEFAULT 0 NOT NULL,
	"agreement_date" date,
	"status" text DEFAULT 'negotiation' NOT NULL,
	"project_id" uuid,
	"notes" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jv_agreements_code_unique" UNIQUE("code"),
	CONSTRAINT "jv_agreements_status_check" CHECK ("jv_agreements"."status" in ('negotiation', 'active', 'closed', 'terminated')),
	CONSTRAINT "jv_agreements_share_model_check" CHECK ("jv_agreements"."share_model" in ('area', 'revenue')),
	CONSTRAINT "jv_agreements_share_check" CHECK ("jv_agreements"."owner_share_bps" >= 0 and "jv_agreements"."owner_share_bps" <= 10000),
	CONSTRAINT "jv_agreements_money_check" CHECK ("jv_agreements"."deposit_paise" >= 0 and "jv_agreements"."advance_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE "jv_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agreement_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"authority_status" text DEFAULT 'not_started' NOT NULL,
	"authority" text,
	"ref_no" text,
	"applied_on" date,
	"granted_on" date,
	"valid_until" date,
	"notes" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"doc_no" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jv_approvals_doc_no_unique" UNIQUE("doc_no"),
	CONSTRAINT "jv_approvals_status_check" CHECK ("jv_approvals"."status" in ('draft', 'submitted', 'verified', 'posted', 'cancelled')),
	CONSTRAINT "jv_approvals_authority_check" CHECK ("jv_approvals"."authority_status" in ('not_started', 'applied', 'granted', 'refused', 'not_required')),
	CONSTRAINT "jv_approvals_signed_check" CHECK ("jv_approvals"."status" <> 'posted' or "jv_approvals"."doc_no" is not null)
);
--> statement-breakpoint
CREATE TABLE "jv_landowners" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agreement_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"name" text NOT NULL,
	"phone" text,
	"pan" text,
	"address" text,
	"share_bps" integer NOT NULL,
	CONSTRAINT "jv_landowners_line_unique" UNIQUE("agreement_id","line_no"),
	CONSTRAINT "jv_landowners_share_check" CHECK ("jv_landowners"."share_bps" >= 0 and "jv_landowners"."share_bps" <= 10000)
);
--> statement-breakpoint
CREATE TABLE "jv_tranche_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tranche_id" uuid NOT NULL,
	"voucher_id" uuid NOT NULL,
	"amount_paise" bigint NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jv_tranche_payments_voucher_id_unique" UNIQUE("voucher_id"),
	CONSTRAINT "jv_tranche_payments_amount_check" CHECK ("jv_tranche_payments"."amount_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "jv_tranches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agreement_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"due_date" date,
	"requires" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jv_tranches_kind_check" CHECK ("jv_tranches"."kind" in ('deposit', 'advance')),
	CONSTRAINT "jv_tranches_amount_check" CHECK ("jv_tranches"."amount_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "dlp_tickets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doc_no" text NOT NULL,
	"project_id" uuid NOT NULL,
	"handover_id" uuid NOT NULL,
	"reported_on" date NOT NULL,
	"reported_by" text NOT NULL,
	"contact" text,
	"description" text NOT NULL,
	"category" text NOT NULL,
	"severity" text NOT NULL,
	"contractor_id" uuid,
	"due_date" date NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"closed_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dlp_tickets_doc_no_unique" UNIQUE("doc_no"),
	CONSTRAINT "dlp_tickets_status_check" CHECK ("dlp_tickets"."status" in ('open', 'fixed', 'closed')),
	CONSTRAINT "dlp_tickets_severity_check" CHECK ("dlp_tickets"."severity" in ('minor', 'major', 'critical')),
	CONSTRAINT "dlp_tickets_category_check" CHECK ("dlp_tickets"."category" in ('civil', 'plaster', 'plumbing', 'electrical', 'carpentry', 'painting', 'tiling', 'waterproofing', 'fixtures', 'other')),
	CONSTRAINT "dlp_tickets_closed_check" CHECK (("dlp_tickets"."status" = 'closed') = ("dlp_tickets"."closed_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "handovers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doc_no" text,
	"project_id" uuid NOT NULL,
	"unit" text NOT NULL,
	"unit_key" text NOT NULL,
	"handover_date" date NOT NULL,
	"received_by" text NOT NULL,
	"dlp_months" integer NOT NULL,
	"dlp_ends_on" date NOT NULL,
	"checklist" jsonb NOT NULL,
	"notes" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"issued_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "handovers_doc_no_unique" UNIQUE("doc_no"),
	CONSTRAINT "handovers_status_check" CHECK ("handovers"."status" in ('draft', 'submitted', 'posted', 'cancelled')),
	CONSTRAINT "handovers_numbered_check" CHECK ("handovers"."status" <> 'posted' or "handovers"."doc_no" is not null),
	CONSTRAINT "handovers_dlp_check" CHECK ("handovers"."dlp_months" >= 0 and "handovers"."dlp_ends_on" >= "handovers"."handover_date" - 1)
);
--> statement-breakpoint
CREATE TABLE "qa_inspection_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"inspection_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"text" text NOT NULL,
	"critical" boolean DEFAULT false NOT NULL,
	"hint" text,
	"result" text,
	"remark" text,
	CONSTRAINT "qa_inspection_items_line_unique" UNIQUE("inspection_id","line_no"),
	CONSTRAINT "qa_inspection_items_result_check" CHECK ("qa_inspection_items"."result" is null or "qa_inspection_items"."result" in ('pass', 'fail', 'na'))
);
--> statement-breakpoint
CREATE TABLE "qa_inspections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doc_no" text,
	"project_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"template_name" text NOT NULL,
	"stage" text NOT NULL,
	"inspection_date" date NOT NULL,
	"location" text NOT NULL,
	"milestone" text,
	"milestone_key" text,
	"reinspection_of" uuid,
	"resolved_by" uuid,
	"result" text,
	"note" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"posted_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "qa_inspections_doc_no_unique" UNIQUE("doc_no"),
	CONSTRAINT "qa_inspections_status_check" CHECK ("qa_inspections"."status" in ('draft', 'submitted', 'posted', 'cancelled')),
	CONSTRAINT "qa_inspections_numbered_check" CHECK ("qa_inspections"."status" in ('draft', 'cancelled') or "qa_inspections"."doc_no" is not null),
	CONSTRAINT "qa_inspections_result_check" CHECK ("qa_inspections"."result" is null or "qa_inspections"."result" in ('pass', 'fail')),
	CONSTRAINT "qa_inspections_judged_check" CHECK ("qa_inspections"."status" not in ('submitted', 'posted') or "qa_inspections"."result" is not null),
	CONSTRAINT "qa_inspections_stage_check" CHECK ("qa_inspections"."stage" in ('excavation', 'pcc', 'rcc_footing', 'rcc_column', 'rcc_slab', 'brickwork', 'plaster', 'plumbing', 'electrical', 'waterproofing', 'flooring', 'finishing', 'other'))
);
--> statement-breakpoint
CREATE TABLE "qa_template_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"template_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"text" text NOT NULL,
	"critical" boolean DEFAULT false NOT NULL,
	"hint" text,
	CONSTRAINT "qa_template_items_line_unique" UNIQUE("template_id","line_no")
);
--> statement-breakpoint
CREATE TABLE "qa_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"stage" text NOT NULL,
	"description" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "qa_templates_code_unique" UNIQUE("code"),
	CONSTRAINT "qa_templates_stage_check" CHECK ("qa_templates"."stage" in ('excavation', 'pcc', 'rcc_footing', 'rcc_column', 'rcc_slab', 'brickwork', 'plaster', 'plumbing', 'electrical', 'waterproofing', 'flooring', 'finishing', 'other'))
);
--> statement-breakpoint
CREATE TABLE "rectifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"doc_no" text,
	"project_id" uuid NOT NULL,
	"note" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rectifications_status_check" CHECK ("rectifications"."status" in ('draft', 'submitted', 'posted', 'cancelled')),
	CONSTRAINT "rectifications_subject_check" CHECK ("rectifications"."subject_type" in ('snag', 'dlp_ticket'))
);
--> statement-breakpoint
CREATE TABLE "snags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doc_no" text NOT NULL,
	"project_id" uuid NOT NULL,
	"unit" text NOT NULL,
	"unit_key" text NOT NULL,
	"location" text NOT NULL,
	"description" text NOT NULL,
	"category" text NOT NULL,
	"severity" text NOT NULL,
	"assignee_type" text NOT NULL,
	"assignee_user_id" uuid,
	"assignee_contractor_id" uuid,
	"due_date" date,
	"status" text DEFAULT 'open' NOT NULL,
	"closed_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "snags_doc_no_unique" UNIQUE("doc_no"),
	CONSTRAINT "snags_status_check" CHECK ("snags"."status" in ('open', 'fixed', 'closed')),
	CONSTRAINT "snags_severity_check" CHECK ("snags"."severity" in ('minor', 'major', 'critical')),
	CONSTRAINT "snags_category_check" CHECK ("snags"."category" in ('civil', 'plaster', 'plumbing', 'electrical', 'carpentry', 'painting', 'tiling', 'waterproofing', 'fixtures', 'other')),
	CONSTRAINT "snags_assignee_check" CHECK (("snags"."assignee_type" = 'user' and "snags"."assignee_user_id" is not null and "snags"."assignee_contractor_id" is null) or ("snags"."assignee_type" = 'contractor' and "snags"."assignee_contractor_id" is not null and "snags"."assignee_user_id" is null)),
	CONSTRAINT "snags_closed_check" CHECK (("snags"."status" = 'closed') = ("snags"."closed_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "warranties" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"unit" text,
	"item" text NOT NULL,
	"category" text NOT NULL,
	"vendor_id" uuid,
	"vendor_name" text,
	"contact" text,
	"start_date" date NOT NULL,
	"period_months" integer NOT NULL,
	"ends_on" date NOT NULL,
	"reference" text,
	"notes" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "warranties_category_check" CHECK ("warranties"."category" in ('lift', 'pump', 'waterproofing', 'solar', 'electrical_panel', 'dg_set', 'fittings', 'appliances', 'structure', 'other')),
	CONSTRAINT "warranties_period_check" CHECK ("warranties"."period_months" >= 1 and "warranties"."ends_on" >= "warranties"."start_date"),
	CONSTRAINT "warranties_vendor_check" CHECK ("warranties"."vendor_id" is not null or "warranties"."vendor_name" is not null)
);
--> statement-breakpoint
CREATE TABLE "booking_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
	"voucher_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "booking_receipts_voucher_id_unique" UNIQUE("voucher_id"),
	CONSTRAINT "booking_receipts_kind_check" CHECK ("booking_receipts"."kind" in ('token', 'payment', 'advance_adjustment'))
);
--> statement-breakpoint
CREATE TABLE "booking_stages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"name" text NOT NULL,
	"bps" integer NOT NULL,
	"amount_paise" bigint NOT NULL,
	"sales_invoice_id" uuid,
	"demanded_at" timestamp with time zone,
	"due_date" date,
	CONSTRAINT "booking_stages_line_unique" UNIQUE("booking_id","line_no"),
	CONSTRAINT "booking_stages_bps_check" CHECK ("booking_stages"."bps" > 0 and "booking_stages"."bps" <= 10000),
	CONSTRAINT "booking_stages_demand_check" CHECK (("booking_stages"."sales_invoice_id" is null) = ("booking_stages"."demanded_at" is null))
);
--> statement-breakpoint
CREATE TABLE "bookings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_no" text NOT NULL,
	"kind" text NOT NULL,
	"project_id" uuid NOT NULL,
	"unit_id" uuid,
	"client_party_id" uuid NOT NULL,
	"lead_id" uuid,
	"quotation_id" uuid,
	"tier" text,
	"channel_partner_id" uuid,
	"stage" text DEFAULT 'pre_booking' NOT NULL,
	"booking_date" date NOT NULL,
	"hold_until" date,
	"agreement_date" date,
	"agreement_value_paise" bigint NOT NULL,
	"gst_bps" integer NOT NULL,
	"token_amount_paise" bigint,
	"registered_on" date,
	"notes" text,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bookings_booking_no_unique" UNIQUE("booking_no"),
	CONSTRAINT "bookings_kind_check" CHECK ("bookings"."kind" in ('turnkey', 'unit')),
	CONSTRAINT "bookings_stage_check" CHECK ("bookings"."stage" in ('pre_booking', 'booked', 'cancelled')),
	CONSTRAINT "bookings_unit_check" CHECK (("bookings"."kind" = 'unit') = ("bookings"."unit_id" is not null)),
	CONSTRAINT "bookings_agreement_check" CHECK ("bookings"."stage" <> 'booked' or "bookings"."agreement_date" is not null),
	CONSTRAINT "bookings_cancel_check" CHECK (("bookings"."stage" = 'cancelled') = ("bookings"."cancelled_at" is not null)),
	CONSTRAINT "bookings_value_check" CHECK ("bookings"."agreement_value_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "channel_partners" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"firm_name" text,
	"phone" text NOT NULL,
	"email" text,
	"pan" text,
	"gstin" text,
	"rera_no" text,
	"address" text,
	"bank" jsonb,
	"commission_bps" integer,
	"active" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"doc_no" text,
	"kyc_verified_at" timestamp with time zone,
	"kyc_verified_by" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_partners_status_check" CHECK ("channel_partners"."status" in ('draft', 'submitted', 'verified', 'posted', 'cancelled')),
	CONSTRAINT "channel_partners_commission_check" CHECK ("channel_partners"."commission_bps" is null or ("channel_partners"."commission_bps" >= 0 and "channel_partners"."commission_bps" <= 10000)),
	CONSTRAINT "channel_partners_kyc_check" CHECK (("channel_partners"."status" = 'posted') = ("channel_partners"."kyc_verified_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "commissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
	"channel_partner_id" uuid NOT NULL,
	"base_paise" bigint NOT NULL,
	"bps" integer NOT NULL,
	"amount_paise" bigint NOT NULL,
	"tds_bps" integer DEFAULT 0 NOT NULL,
	"tds_paise" bigint DEFAULT 0 NOT NULL,
	"net_paise" bigint NOT NULL,
	"status" text DEFAULT 'accrued' NOT NULL,
	"journal_entry_id" uuid,
	"entry_no" text,
	"approved_at" timestamp with time zone,
	"approved_by" uuid,
	"voucher_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commissions_booking_id_unique" UNIQUE("booking_id"),
	CONSTRAINT "commissions_status_check" CHECK ("commissions"."status" in ('accrued', 'eligible', 'approved', 'paid', 'cancelled')),
	CONSTRAINT "commissions_net_check" CHECK ("commissions"."net_paise" = "commissions"."amount_paise" - "commissions"."tds_paise" and "commissions"."tds_paise" >= 0),
	CONSTRAINT "commissions_posted_check" CHECK (("commissions"."status" in ('approved', 'paid')) = ("commissions"."journal_entry_id" is not null) or "commissions"."status" = 'cancelled')
);
--> statement-breakpoint
CREATE TABLE "lead_activities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lead_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"body" text NOT NULL,
	"ref_type" text,
	"ref_id" uuid,
	"by" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lead_follow_ups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lead_id" uuid NOT NULL,
	"due_date" date NOT NULL,
	"purpose" text NOT NULL,
	"assigned_to" uuid,
	"status" text DEFAULT 'open' NOT NULL,
	"outcome" text,
	"done_at" timestamp with time zone,
	"done_by" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lead_follow_ups_status_check" CHECK ("lead_follow_ups"."status" in ('open', 'done', 'cancelled')),
	CONSTRAINT "lead_follow_ups_done_check" CHECK (("lead_follow_ups"."status" = 'open') = ("lead_follow_ups"."done_at" is null))
);
--> statement-breakpoint
CREATE TABLE "leads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lead_no" text NOT NULL,
	"name" text NOT NULL,
	"phone" text NOT NULL,
	"email" text,
	"location" text,
	"source" text NOT NULL,
	"channel_partner_id" uuid,
	"path" text DEFAULT 'turnkey' NOT NULL,
	"plot_area_sqft" numeric(14, 3),
	"plot_dimensions" text,
	"budget_paise" bigint,
	"tier_interest" text,
	"project_id" uuid,
	"assigned_to" uuid,
	"stage" text DEFAULT 'new' NOT NULL,
	"stage_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lost_reason" text,
	"notes" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leads_lead_no_unique" UNIQUE("lead_no"),
	CONSTRAINT "leads_stage_check" CHECK ("leads"."stage" in ('new', 'contacted', 'site_visit', 'quoted', 'negotiation', 'won', 'lost')),
	CONSTRAINT "leads_source_check" CHECK ("leads"."source" in ('walk_in', 'referral', 'website', 'social', 'channel_partner', 'hoarding', 'phone', 'other')),
	CONSTRAINT "leads_path_check" CHECK ("leads"."path" in ('turnkey', 'unit')),
	CONSTRAINT "leads_lost_reason_check" CHECK ("leads"."stage" <> 'lost' or "leads"."lost_reason" is not null),
	CONSTRAINT "leads_partner_check" CHECK ("leads"."source" <> 'channel_partner' or "leads"."channel_partner_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "quotation_extras" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"quotation_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"description" text NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"unit" text NOT NULL,
	"rate_paise" bigint NOT NULL,
	"amount_paise" bigint NOT NULL,
	CONSTRAINT "quotation_extras_line_unique" UNIQUE("quotation_id","line_no")
);
--> statement-breakpoint
CREATE TABLE "quotation_floors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"quotation_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"name" text NOT NULL,
	"area_sqft" numeric(14, 3) NOT NULL,
	CONSTRAINT "quotation_floors_line_unique" UNIQUE("quotation_id","line_no")
);
--> statement-breakpoint
CREATE TABLE "quotation_stages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"quotation_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"name" text NOT NULL,
	"bps" integer NOT NULL,
	CONSTRAINT "quotation_stages_line_unique" UNIQUE("quotation_id","line_no"),
	CONSTRAINT "quotation_stages_bps_check" CHECK ("quotation_stages"."bps" > 0 and "quotation_stages"."bps" <= 10000)
);
--> statement-breakpoint
CREATE TABLE "quotation_tiers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"quotation_id" uuid NOT NULL,
	"tier" text NOT NULL,
	"label" text NOT NULL,
	"tagline" text,
	"list_rate_paise" bigint NOT NULL,
	"rate_paise" bigint NOT NULL,
	"specs" jsonb NOT NULL,
	"construction_paise" bigint NOT NULL,
	"extras_paise" bigint NOT NULL,
	"taxable_paise" bigint NOT NULL,
	"cgst_paise" bigint NOT NULL,
	"sgst_paise" bigint NOT NULL,
	"round_off_paise" bigint NOT NULL,
	"total_paise" bigint NOT NULL,
	CONSTRAINT "quotation_tiers_tier_unique" UNIQUE("quotation_id","tier"),
	CONSTRAINT "quotation_tiers_rate_check" CHECK ("quotation_tiers"."rate_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "quotations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doc_no" text,
	"version" integer DEFAULT 1 NOT NULL,
	"parent_id" uuid,
	"lead_id" uuid NOT NULL,
	"quote_date" date NOT NULL,
	"valid_until" date NOT NULL,
	"plot_area_sqft" numeric(14, 3),
	"plot_dimensions" text,
	"facing" text,
	"site_location" text,
	"built_up_sqft" numeric(14, 3) NOT NULL,
	"gst_bps" integer NOT NULL,
	"discount_bps" integer DEFAULT 0 NOT NULL,
	"terms" text,
	"notes" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"sent_at" timestamp with time zone,
	"sent_by" uuid,
	"outcome" text,
	"accepted_tier" text,
	"outcome_at" timestamp with time zone,
	"outcome_by" uuid,
	"outcome_note" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quotations_doc_version_unique" UNIQUE("doc_no","version"),
	CONSTRAINT "quotations_status_check" CHECK ("quotations"."status" in ('draft', 'submitted', 'verified', 'posted', 'cancelled')),
	CONSTRAINT "quotations_posted_numbered_check" CHECK ("quotations"."status" <> 'posted' or "quotations"."doc_no" is not null),
	CONSTRAINT "quotations_accepted_check" CHECK (("quotations"."outcome" = 'accepted') = ("quotations"."accepted_tier" is not null)),
	CONSTRAINT "quotations_outcome_check" CHECK ("quotations"."outcome" is null or "quotations"."status" in ('posted', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "quote_tiers" (
	"tier" text PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"tagline" text,
	"rate_paise" bigint NOT NULL,
	"specs" jsonb NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quote_tiers_tier_check" CHECK ("quote_tiers"."tier" in ('essential', 'smart', 'premium')),
	CONSTRAINT "quote_tiers_rate_check" CHECK ("quote_tiers"."rate_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "units" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"unit_no" text NOT NULL,
	"unit_type" text NOT NULL,
	"block" text,
	"floor" text,
	"area_sqft" numeric(14, 3) NOT NULL,
	"carpet_area_sqft" numeric(14, 3),
	"rate_paise" bigint NOT NULL,
	"other_charges_paise" bigint DEFAULT 0 NOT NULL,
	"facing" text,
	"notes" text,
	"status" text DEFAULT 'available' NOT NULL,
	"booking_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "units_project_no_unique" UNIQUE("project_id","unit_no"),
	CONSTRAINT "units_status_check" CHECK ("units"."status" in ('available', 'held', 'booked', 'sold')),
	CONSTRAINT "units_booking_check" CHECK (("units"."status" = 'available') = ("units"."booking_id" is null)),
	CONSTRAINT "units_rate_check" CHECK ("units"."rate_paise" > 0 and "units"."other_charges_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE "attendance_days" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"date" date NOT NULL,
	"lat" double precision,
	"lng" double precision,
	"distance_m" integer,
	"outside_geofence" boolean DEFAULT false NOT NULL,
	"note" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"doc_no" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_days_project_date_unique" UNIQUE("project_id","date"),
	CONSTRAINT "attendance_days_status_check" CHECK ("attendance_days"."status" = 'draft')
);
--> statement-breakpoint
CREATE TABLE "daily_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doc_no" text,
	"project_id" uuid NOT NULL,
	"report_date" date NOT NULL,
	"weather" text NOT NULL,
	"weather_note" text,
	"machinery" text,
	"notes" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"submitted_at" timestamp with time zone,
	"reviewed_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "daily_reports_doc_no_unique" UNIQUE("doc_no"),
	CONSTRAINT "daily_reports_status_check" CHECK ("daily_reports"."status" in ('draft', 'submitted', 'verified', 'posted', 'cancelled')),
	CONSTRAINT "daily_reports_numbered_check" CHECK ("daily_reports"."status" in ('draft', 'cancelled') or "daily_reports"."doc_no" is not null),
	CONSTRAINT "daily_reports_weather_check" CHECK ("daily_reports"."weather" in ('clear', 'hot', 'cloudy', 'light_rain', 'heavy_rain', 'cold', 'windy'))
);
--> statement-breakpoint
CREATE TABLE "dpr_alignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"dpr_id" uuid NOT NULL,
	"contractor_id" uuid,
	"item_id" uuid NOT NULL,
	"norm_names" text,
	"work_qty" numeric(14, 3) NOT NULL,
	"expected_qty" numeric(14, 3) NOT NULL,
	"actual_qty" numeric(14, 3) NOT NULL,
	"variance_bps" integer,
	"tolerance_bps" integer NOT NULL,
	"flag" text NOT NULL,
	CONSTRAINT "dpr_alignments_flag_check" CHECK ("dpr_alignments"."flag" in ('ok', 'over', 'under', 'no_issue'))
);
--> statement-breakpoint
CREATE TABLE "dpr_hindrances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"dpr_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"category" text NOT NULL,
	"description" text NOT NULL,
	"hours_lost" numeric(4, 1),
	"status" text DEFAULT 'open' NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_by" uuid,
	"resolution_note" text,
	CONSTRAINT "dpr_hindrances_line_unique" UNIQUE("dpr_id","line_no"),
	CONSTRAINT "dpr_hindrances_status_check" CHECK ("dpr_hindrances"."status" in ('open', 'resolved') and ("dpr_hindrances"."status" = 'resolved') = ("dpr_hindrances"."resolved_at" is not null)),
	CONSTRAINT "dpr_hindrances_category_check" CHECK ("dpr_hindrances"."category" in ('material', 'labour', 'weather', 'drawing', 'client', 'equipment', 'payment', 'other'))
);
--> statement-breakpoint
CREATE TABLE "dpr_manpower" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"dpr_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"source" text NOT NULL,
	"contractor_id" uuid,
	"trade" text NOT NULL,
	"headcount" integer NOT NULL,
	"note" text,
	CONSTRAINT "dpr_manpower_line_unique" UNIQUE("dpr_id","line_no"),
	CONSTRAINT "dpr_manpower_source_check" CHECK (("dpr_manpower"."source" = 'contractor') = ("dpr_manpower"."contractor_id" is not null) and "dpr_manpower"."source" in ('direct', 'contractor')),
	CONSTRAINT "dpr_manpower_headcount_check" CHECK ("dpr_manpower"."headcount" > 0)
);
--> statement-breakpoint
CREATE TABLE "dpr_materials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"dpr_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_id" uuid NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"contractor_id" uuid,
	"note" text,
	CONSTRAINT "dpr_materials_line_unique" UNIQUE("dpr_id","line_no"),
	CONSTRAINT "dpr_materials_qty_check" CHECK ("dpr_materials"."qty" > 0)
);
--> statement-breakpoint
CREATE TABLE "dpr_work" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"dpr_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"activity" text NOT NULL,
	"location" text,
	"qty" numeric(14, 3),
	"uom" text,
	"pct_complete" integer,
	"wo_item_id" uuid,
	"contractor_id" uuid,
	"norm_id" uuid,
	CONSTRAINT "dpr_work_line_unique" UNIQUE("dpr_id","line_no"),
	CONSTRAINT "dpr_work_pct_check" CHECK ("dpr_work"."pct_complete" is null or "dpr_work"."pct_complete" between 0 and 100),
	CONSTRAINT "dpr_work_qty_check" CHECK (("dpr_work"."qty" is null) = ("dpr_work"."uom" is null) and ("dpr_work"."qty" is null or "dpr_work"."qty" > 0))
);
--> statement-breakpoint
CREATE TABLE "project_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"code" text,
	"name" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_tasks_name_unique" UNIQUE("project_id","name")
);
--> statement-breakpoint
ALTER TABLE "sales_invoices" ADD COLUMN "milestone" text;--> statement-breakpoint
ALTER TABLE "attendance" ADD COLUMN "task_id" uuid;--> statement-breakpoint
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
ALTER TABLE "contractor_profiles" ADD CONSTRAINT "contractor_profiles_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_norms" ADD CONSTRAINT "material_norms_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_norms" ADD CONSTRAINT "material_norms_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "measurement_books" ADD CONSTRAINT "measurement_books_work_order_id_work_orders_id_fk" FOREIGN KEY ("work_order_id") REFERENCES "public"."work_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "measurement_books" ADD CONSTRAINT "measurement_books_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "measurement_books" ADD CONSTRAINT "measurement_books_contractor_id_parties_id_fk" FOREIGN KEY ("contractor_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "measurement_books" ADD CONSTRAINT "measurement_books_ra_bill_id_ra_bills_id_fk" FOREIGN KEY ("ra_bill_id") REFERENCES "public"."ra_bills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "measurement_books" ADD CONSTRAINT "measurement_books_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "measurement_lines" ADD CONSTRAINT "measurement_lines_mb_id_measurement_books_id_fk" FOREIGN KEY ("mb_id") REFERENCES "public"."measurement_books"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "measurement_lines" ADD CONSTRAINT "measurement_lines_wo_item_id_work_order_items_id_fk" FOREIGN KEY ("wo_item_id") REFERENCES "public"."work_order_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ra_bill_deductions" ADD CONSTRAINT "ra_bill_deductions_ra_bill_id_ra_bills_id_fk" FOREIGN KEY ("ra_bill_id") REFERENCES "public"."ra_bills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ra_bill_deductions" ADD CONSTRAINT "ra_bill_deductions_recovery_id_contractor_recoveries_id_fk" FOREIGN KEY ("recovery_id") REFERENCES "public"."contractor_recoveries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ra_bill_lines" ADD CONSTRAINT "ra_bill_lines_ra_bill_id_ra_bills_id_fk" FOREIGN KEY ("ra_bill_id") REFERENCES "public"."ra_bills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ra_bill_lines" ADD CONSTRAINT "ra_bill_lines_wo_item_id_work_order_items_id_fk" FOREIGN KEY ("wo_item_id") REFERENCES "public"."work_order_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ra_bills" ADD CONSTRAINT "ra_bills_work_order_id_work_orders_id_fk" FOREIGN KEY ("work_order_id") REFERENCES "public"."work_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ra_bills" ADD CONSTRAINT "ra_bills_contractor_id_parties_id_fk" FOREIGN KEY ("contractor_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ra_bills" ADD CONSTRAINT "ra_bills_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ra_bills" ADD CONSTRAINT "ra_bills_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ra_bills" ADD CONSTRAINT "ra_bills_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rate_card_items" ADD CONSTRAINT "rate_card_items_rate_card_id_rate_cards_id_fk" FOREIGN KEY ("rate_card_id") REFERENCES "public"."rate_cards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rate_card_items" ADD CONSTRAINT "rate_card_items_norm_id_material_norms_id_fk" FOREIGN KEY ("norm_id") REFERENCES "public"."material_norms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rate_cards" ADD CONSTRAINT "rate_cards_contractor_id_parties_id_fk" FOREIGN KEY ("contractor_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rate_cards" ADD CONSTRAINT "rate_cards_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_items" ADD CONSTRAINT "work_order_items_work_order_id_work_orders_id_fk" FOREIGN KEY ("work_order_id") REFERENCES "public"."work_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_items" ADD CONSTRAINT "work_order_items_rate_item_id_rate_card_items_id_fk" FOREIGN KEY ("rate_item_id") REFERENCES "public"."rate_card_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_items" ADD CONSTRAINT "work_order_items_norm_id_material_norms_id_fk" FOREIGN KEY ("norm_id") REFERENCES "public"."material_norms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_milestones" ADD CONSTRAINT "work_order_milestones_work_order_id_work_orders_id_fk" FOREIGN KEY ("work_order_id") REFERENCES "public"."work_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_milestones" ADD CONSTRAINT "work_order_milestones_achieved_by_users_id_fk" FOREIGN KEY ("achieved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_contractor_id_parties_id_fk" FOREIGN KEY ("contractor_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_rate_card_id_rate_cards_id_fk" FOREIGN KEY ("rate_card_id") REFERENCES "public"."rate_cards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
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
ALTER TABLE "asset_verifications" ADD CONSTRAINT "asset_verifications_asset_id_site_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."site_assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_verifications" ADD CONSTRAINT "asset_verifications_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_verifications" ADD CONSTRAINT "asset_verifications_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_writeoffs" ADD CONSTRAINT "asset_writeoffs_asset_id_site_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."site_assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_writeoffs" ADD CONSTRAINT "asset_writeoffs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_writeoffs" ADD CONSTRAINT "asset_writeoffs_contractor_id_parties_id_fk" FOREIGN KEY ("contractor_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_writeoffs" ADD CONSTRAINT "asset_writeoffs_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_writeoffs" ADD CONSTRAINT "asset_writeoffs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contractor_recoveries" ADD CONSTRAINT "contractor_recoveries_contractor_id_parties_id_fk" FOREIGN KEY ("contractor_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contractor_recoveries" ADD CONSTRAINT "contractor_recoveries_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contractor_recoveries" ADD CONSTRAINT "contractor_recoveries_settled_by_users_id_fk" FOREIGN KEY ("settled_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_asset_events" ADD CONSTRAINT "site_asset_events_asset_id_site_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."site_assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_asset_events" ADD CONSTRAINT "site_asset_events_from_project_id_projects_id_fk" FOREIGN KEY ("from_project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_asset_events" ADD CONSTRAINT "site_asset_events_to_project_id_projects_id_fk" FOREIGN KEY ("to_project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_asset_events" ADD CONSTRAINT "site_asset_events_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_assets" ADD CONSTRAINT "site_assets_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_assets" ADD CONSTRAINT "site_assets_purchase_order_id_purchase_orders_id_fk" FOREIGN KEY ("purchase_order_id") REFERENCES "public"."purchase_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_assets" ADD CONSTRAINT "site_assets_purchase_bill_id_purchase_bills_id_fk" FOREIGN KEY ("purchase_bill_id") REFERENCES "public"."purchase_bills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_assets" ADD CONSTRAINT "site_assets_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_assets" ADD CONSTRAINT "site_assets_custodian_user_id_users_id_fk" FOREIGN KEY ("custodian_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_assets" ADD CONSTRAINT "site_assets_custodian_contractor_id_parties_id_fk" FOREIGN KEY ("custodian_contractor_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_assets" ADD CONSTRAINT "site_assets_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_assets" ADD CONSTRAINT "site_assets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_audit_lines" ADD CONSTRAINT "stock_audit_lines_audit_id_stock_audits_id_fk" FOREIGN KEY ("audit_id") REFERENCES "public"."stock_audits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_audit_lines" ADD CONSTRAINT "stock_audit_lines_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_audits" ADD CONSTRAINT "stock_audits_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_audits" ADD CONSTRAINT "stock_audits_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_audits" ADD CONSTRAINT "stock_audits_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_transfer_id_stock_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."stock_transfers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_from_project_id_projects_id_fk" FOREIGN KEY ("from_project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_to_project_id_projects_id_fk" FOREIGN KEY ("to_project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wastage_logs" ADD CONSTRAINT "wastage_logs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wastage_logs" ADD CONSTRAINT "wastage_logs_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wastage_logs" ADD CONSTRAINT "wastage_logs_contractor_id_parties_id_fk" FOREIGN KEY ("contractor_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wastage_logs" ADD CONSTRAINT "wastage_logs_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wastage_logs" ADD CONSTRAINT "wastage_logs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jv_agreements" ADD CONSTRAINT "jv_agreements_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jv_agreements" ADD CONSTRAINT "jv_agreements_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jv_approvals" ADD CONSTRAINT "jv_approvals_agreement_id_jv_agreements_id_fk" FOREIGN KEY ("agreement_id") REFERENCES "public"."jv_agreements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jv_approvals" ADD CONSTRAINT "jv_approvals_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jv_landowners" ADD CONSTRAINT "jv_landowners_agreement_id_jv_agreements_id_fk" FOREIGN KEY ("agreement_id") REFERENCES "public"."jv_agreements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jv_tranche_payments" ADD CONSTRAINT "jv_tranche_payments_tranche_id_jv_tranches_id_fk" FOREIGN KEY ("tranche_id") REFERENCES "public"."jv_tranches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jv_tranche_payments" ADD CONSTRAINT "jv_tranche_payments_voucher_id_vouchers_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."vouchers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jv_tranche_payments" ADD CONSTRAINT "jv_tranche_payments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jv_tranches" ADD CONSTRAINT "jv_tranches_agreement_id_jv_agreements_id_fk" FOREIGN KEY ("agreement_id") REFERENCES "public"."jv_agreements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dlp_tickets" ADD CONSTRAINT "dlp_tickets_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dlp_tickets" ADD CONSTRAINT "dlp_tickets_handover_id_handovers_id_fk" FOREIGN KEY ("handover_id") REFERENCES "public"."handovers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dlp_tickets" ADD CONSTRAINT "dlp_tickets_contractor_id_parties_id_fk" FOREIGN KEY ("contractor_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dlp_tickets" ADD CONSTRAINT "dlp_tickets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handovers" ADD CONSTRAINT "handovers_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handovers" ADD CONSTRAINT "handovers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qa_inspection_items" ADD CONSTRAINT "qa_inspection_items_inspection_id_qa_inspections_id_fk" FOREIGN KEY ("inspection_id") REFERENCES "public"."qa_inspections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qa_inspections" ADD CONSTRAINT "qa_inspections_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qa_inspections" ADD CONSTRAINT "qa_inspections_template_id_qa_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."qa_templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qa_inspections" ADD CONSTRAINT "qa_inspections_reinspection_of_qa_inspections_id_fk" FOREIGN KEY ("reinspection_of") REFERENCES "public"."qa_inspections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qa_inspections" ADD CONSTRAINT "qa_inspections_resolved_by_qa_inspections_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."qa_inspections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qa_inspections" ADD CONSTRAINT "qa_inspections_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qa_template_items" ADD CONSTRAINT "qa_template_items_template_id_qa_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."qa_templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rectifications" ADD CONSTRAINT "rectifications_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rectifications" ADD CONSTRAINT "rectifications_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "snags" ADD CONSTRAINT "snags_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "snags" ADD CONSTRAINT "snags_assignee_user_id_users_id_fk" FOREIGN KEY ("assignee_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "snags" ADD CONSTRAINT "snags_assignee_contractor_id_parties_id_fk" FOREIGN KEY ("assignee_contractor_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "snags" ADD CONSTRAINT "snags_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warranties" ADD CONSTRAINT "warranties_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warranties" ADD CONSTRAINT "warranties_vendor_id_parties_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warranties" ADD CONSTRAINT "warranties_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_receipts" ADD CONSTRAINT "booking_receipts_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_receipts" ADD CONSTRAINT "booking_receipts_voucher_id_vouchers_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."vouchers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_receipts" ADD CONSTRAINT "booking_receipts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_stages" ADD CONSTRAINT "booking_stages_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_stages" ADD CONSTRAINT "booking_stages_sales_invoice_id_sales_invoices_id_fk" FOREIGN KEY ("sales_invoice_id") REFERENCES "public"."sales_invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_unit_id_units_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."units"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_client_party_id_parties_id_fk" FOREIGN KEY ("client_party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_quotation_id_quotations_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."quotations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_channel_partner_id_channel_partners_id_fk" FOREIGN KEY ("channel_partner_id") REFERENCES "public"."channel_partners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_partners" ADD CONSTRAINT "channel_partners_kyc_verified_by_users_id_fk" FOREIGN KEY ("kyc_verified_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_partners" ADD CONSTRAINT "channel_partners_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_channel_partner_id_channel_partners_id_fk" FOREIGN KEY ("channel_partner_id") REFERENCES "public"."channel_partners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_voucher_id_vouchers_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."vouchers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_activities" ADD CONSTRAINT "lead_activities_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_activities" ADD CONSTRAINT "lead_activities_by_users_id_fk" FOREIGN KEY ("by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_follow_ups" ADD CONSTRAINT "lead_follow_ups_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_follow_ups" ADD CONSTRAINT "lead_follow_ups_assigned_to_users_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_follow_ups" ADD CONSTRAINT "lead_follow_ups_done_by_users_id_fk" FOREIGN KEY ("done_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_follow_ups" ADD CONSTRAINT "lead_follow_ups_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_channel_partner_id_channel_partners_id_fk" FOREIGN KEY ("channel_partner_id") REFERENCES "public"."channel_partners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_assigned_to_users_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_extras" ADD CONSTRAINT "quotation_extras_quotation_id_quotations_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."quotations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_floors" ADD CONSTRAINT "quotation_floors_quotation_id_quotations_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."quotations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_stages" ADD CONSTRAINT "quotation_stages_quotation_id_quotations_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."quotations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_tiers" ADD CONSTRAINT "quotation_tiers_quotation_id_quotations_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."quotations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_sent_by_users_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_outcome_by_users_id_fk" FOREIGN KEY ("outcome_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_tiers" ADD CONSTRAINT "quote_tiers_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "units" ADD CONSTRAINT "units_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "units" ADD CONSTRAINT "units_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_days" ADD CONSTRAINT "attendance_days_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_days" ADD CONSTRAINT "attendance_days_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_reports" ADD CONSTRAINT "daily_reports_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_reports" ADD CONSTRAINT "daily_reports_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dpr_alignments" ADD CONSTRAINT "dpr_alignments_dpr_id_daily_reports_id_fk" FOREIGN KEY ("dpr_id") REFERENCES "public"."daily_reports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dpr_alignments" ADD CONSTRAINT "dpr_alignments_contractor_id_parties_id_fk" FOREIGN KEY ("contractor_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dpr_alignments" ADD CONSTRAINT "dpr_alignments_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dpr_hindrances" ADD CONSTRAINT "dpr_hindrances_dpr_id_daily_reports_id_fk" FOREIGN KEY ("dpr_id") REFERENCES "public"."daily_reports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dpr_hindrances" ADD CONSTRAINT "dpr_hindrances_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dpr_manpower" ADD CONSTRAINT "dpr_manpower_dpr_id_daily_reports_id_fk" FOREIGN KEY ("dpr_id") REFERENCES "public"."daily_reports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dpr_manpower" ADD CONSTRAINT "dpr_manpower_contractor_id_parties_id_fk" FOREIGN KEY ("contractor_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dpr_materials" ADD CONSTRAINT "dpr_materials_dpr_id_daily_reports_id_fk" FOREIGN KEY ("dpr_id") REFERENCES "public"."daily_reports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dpr_materials" ADD CONSTRAINT "dpr_materials_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dpr_materials" ADD CONSTRAINT "dpr_materials_contractor_id_parties_id_fk" FOREIGN KEY ("contractor_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dpr_work" ADD CONSTRAINT "dpr_work_dpr_id_daily_reports_id_fk" FOREIGN KEY ("dpr_id") REFERENCES "public"."daily_reports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dpr_work" ADD CONSTRAINT "dpr_work_wo_item_id_work_order_items_id_fk" FOREIGN KEY ("wo_item_id") REFERENCES "public"."work_order_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dpr_work" ADD CONSTRAINT "dpr_work_contractor_id_parties_id_fk" FOREIGN KEY ("contractor_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dpr_work" ADD CONSTRAINT "dpr_work_norm_id_material_norms_id_fk" FOREIGN KEY ("norm_id") REFERENCES "public"."material_norms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_tasks" ADD CONSTRAINT "project_tasks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_tasks" ADD CONSTRAINT "project_tasks_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "escalation_tickets_open_unique" ON "escalation_tickets" USING btree ("rule_id","entity_type","entity_id") WHERE "escalation_tickets"."status" = 'open';--> statement-breakpoint
CREATE INDEX "escalation_tickets_status_idx" ON "escalation_tickets" USING btree ("status");--> statement-breakpoint
CREATE INDEX "notifications_user_idx" ON "notifications" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "notifications_unread_idx" ON "notifications" USING btree ("user_id") WHERE "notifications"."read_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_dedupe_unique" ON "notifications" USING btree ("user_id","dedupe_key") WHERE "notifications"."dedupe_key" is not null;--> statement-breakpoint
CREATE INDEX "bank_statement_lines_account_date_idx" ON "bank_statement_lines" USING btree ("account_id","date");--> statement-breakpoint
CREATE INDEX "bank_statements_account_idx" ON "bank_statements" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "measurement_books_wo_idx" ON "measurement_books" USING btree ("work_order_id");--> statement-breakpoint
CREATE INDEX "measurement_books_status_idx" ON "measurement_books" USING btree ("status");--> statement-breakpoint
CREATE INDEX "measurement_books_ra_idx" ON "measurement_books" USING btree ("ra_bill_id");--> statement-breakpoint
CREATE INDEX "measurement_lines_item_idx" ON "measurement_lines" USING btree ("wo_item_id");--> statement-breakpoint
CREATE INDEX "ra_bill_deductions_recovery_idx" ON "ra_bill_deductions" USING btree ("recovery_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ra_bills_one_open_per_wo" ON "ra_bills" USING btree ("work_order_id") WHERE "ra_bills"."status" in ('draft', 'submitted', 'verified');--> statement-breakpoint
CREATE INDEX "ra_bills_status_idx" ON "ra_bills" USING btree ("status");--> statement-breakpoint
CREATE INDEX "ra_bills_contractor_idx" ON "ra_bills" USING btree ("contractor_id");--> statement-breakpoint
CREATE INDEX "ra_bills_wo_idx" ON "ra_bills" USING btree ("work_order_id");--> statement-breakpoint
CREATE INDEX "rate_card_items_card_idx" ON "rate_card_items" USING btree ("rate_card_id");--> statement-breakpoint
CREATE INDEX "rate_cards_contractor_idx" ON "rate_cards" USING btree ("contractor_id");--> statement-breakpoint
CREATE INDEX "work_orders_status_idx" ON "work_orders" USING btree ("status");--> statement-breakpoint
CREATE INDEX "work_orders_contractor_idx" ON "work_orders" USING btree ("contractor_id");--> statement-breakpoint
CREATE INDEX "work_orders_project_idx" ON "work_orders" USING btree ("project_id");--> statement-breakpoint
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
CREATE INDEX "asset_verifications_asset_idx" ON "asset_verifications" USING btree ("asset_id");--> statement-breakpoint
CREATE INDEX "asset_writeoffs_asset_idx" ON "asset_writeoffs" USING btree ("asset_id");--> statement-breakpoint
CREATE INDEX "contractor_recoveries_contractor_idx" ON "contractor_recoveries" USING btree ("contractor_id","status");--> statement-breakpoint
CREATE INDEX "site_asset_events_asset_idx" ON "site_asset_events" USING btree ("asset_id");--> statement-breakpoint
CREATE INDEX "site_assets_project_idx" ON "site_assets" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "stock_audits_project_idx" ON "stock_audits" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "stock_transfers_from_idx" ON "stock_transfers" USING btree ("from_project_id");--> statement-breakpoint
CREATE INDEX "stock_transfers_to_idx" ON "stock_transfers" USING btree ("to_project_id");--> statement-breakpoint
CREATE INDEX "wastage_logs_project_idx" ON "wastage_logs" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "wastage_logs_contractor_idx" ON "wastage_logs" USING btree ("contractor_id");--> statement-breakpoint
CREATE INDEX "jv_approvals_agreement_idx" ON "jv_approvals" USING btree ("agreement_id");--> statement-breakpoint
CREATE INDEX "jv_tranche_payments_tranche_idx" ON "jv_tranche_payments" USING btree ("tranche_id");--> statement-breakpoint
CREATE INDEX "jv_tranches_agreement_idx" ON "jv_tranches" USING btree ("agreement_id");--> statement-breakpoint
CREATE INDEX "dlp_tickets_project_idx" ON "dlp_tickets" USING btree ("project_id","status");--> statement-breakpoint
CREATE INDEX "dlp_tickets_contractor_idx" ON "dlp_tickets" USING btree ("contractor_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "handovers_unit_unique" ON "handovers" USING btree ("project_id","unit_key") WHERE "handovers"."status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX "qa_inspections_project_idx" ON "qa_inspections" USING btree ("project_id","milestone_key");--> statement-breakpoint
CREATE UNIQUE INDEX "rectifications_live_unique" ON "rectifications" USING btree ("subject_type","subject_id") WHERE "rectifications"."status" in ('draft', 'submitted');--> statement-breakpoint
CREATE INDEX "rectifications_subject_idx" ON "rectifications" USING btree ("subject_type","subject_id");--> statement-breakpoint
CREATE INDEX "snags_project_unit_idx" ON "snags" USING btree ("project_id","unit_key");--> statement-breakpoint
CREATE INDEX "warranties_project_idx" ON "warranties" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "warranties_ends_idx" ON "warranties" USING btree ("ends_on");--> statement-breakpoint
CREATE INDEX "booking_receipts_booking_idx" ON "booking_receipts" USING btree ("booking_id");--> statement-breakpoint
CREATE INDEX "bookings_project_idx" ON "bookings" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "bookings_client_idx" ON "bookings" USING btree ("client_party_id");--> statement-breakpoint
CREATE INDEX "commissions_partner_idx" ON "commissions" USING btree ("channel_partner_id");--> statement-breakpoint
CREATE INDEX "lead_activities_lead_idx" ON "lead_activities" USING btree ("lead_id","at");--> statement-breakpoint
CREATE INDEX "lead_follow_ups_due_idx" ON "lead_follow_ups" USING btree ("status","due_date");--> statement-breakpoint
CREATE INDEX "lead_follow_ups_lead_idx" ON "lead_follow_ups" USING btree ("lead_id");--> statement-breakpoint
CREATE INDEX "leads_stage_idx" ON "leads" USING btree ("stage");--> statement-breakpoint
CREATE INDEX "leads_phone_idx" ON "leads" USING btree ("phone");--> statement-breakpoint
CREATE INDEX "quotations_lead_idx" ON "quotations" USING btree ("lead_id");--> statement-breakpoint
CREATE INDEX "quotations_status_idx" ON "quotations" USING btree ("status");--> statement-breakpoint
CREATE INDEX "units_project_idx" ON "units" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "daily_reports_project_date_unique" ON "daily_reports" USING btree ("project_id","report_date") WHERE "daily_reports"."status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX "daily_reports_date_idx" ON "daily_reports" USING btree ("report_date");--> statement-breakpoint
CREATE INDEX "dpr_alignments_dpr_idx" ON "dpr_alignments" USING btree ("dpr_id");--> statement-breakpoint
CREATE INDEX "dpr_work_wo_item_idx" ON "dpr_work" USING btree ("wo_item_id");--> statement-breakpoint
CREATE INDEX "project_tasks_project_idx" ON "project_tasks" USING btree ("project_id");--> statement-breakpoint
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_task_id_project_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."project_tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attendance_task_idx" ON "attendance" USING btree ("task_id");