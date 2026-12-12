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
ALTER TABLE "sales_invoices" ADD COLUMN "milestone" text;--> statement-breakpoint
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
CREATE INDEX "dlp_tickets_project_idx" ON "dlp_tickets" USING btree ("project_id","status");--> statement-breakpoint
CREATE INDEX "dlp_tickets_contractor_idx" ON "dlp_tickets" USING btree ("contractor_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "handovers_unit_unique" ON "handovers" USING btree ("project_id","unit_key") WHERE "handovers"."status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX "qa_inspections_project_idx" ON "qa_inspections" USING btree ("project_id","milestone_key");--> statement-breakpoint
CREATE UNIQUE INDEX "rectifications_live_unique" ON "rectifications" USING btree ("subject_type","subject_id") WHERE "rectifications"."status" in ('draft', 'submitted');--> statement-breakpoint
CREATE INDEX "rectifications_subject_idx" ON "rectifications" USING btree ("subject_type","subject_id");--> statement-breakpoint
CREATE INDEX "snags_project_unit_idx" ON "snags" USING btree ("project_id","unit_key");--> statement-breakpoint
CREATE INDEX "warranties_project_idx" ON "warranties" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "warranties_ends_idx" ON "warranties" USING btree ("ends_on");