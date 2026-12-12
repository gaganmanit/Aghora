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
ALTER TABLE "attendance" ADD COLUMN "task_id" uuid;--> statement-breakpoint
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
CREATE INDEX "measurement_books_wo_idx" ON "measurement_books" USING btree ("work_order_id");--> statement-breakpoint
CREATE INDEX "measurement_books_status_idx" ON "measurement_books" USING btree ("status");--> statement-breakpoint
CREATE INDEX "measurement_books_ra_idx" ON "measurement_books" USING btree ("ra_bill_id");--> statement-breakpoint
CREATE INDEX "measurement_lines_item_idx" ON "measurement_lines" USING btree ("wo_item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ra_bills_one_open_per_wo" ON "ra_bills" USING btree ("work_order_id") WHERE "ra_bills"."status" in ('draft', 'submitted', 'verified');--> statement-breakpoint
CREATE INDEX "ra_bills_status_idx" ON "ra_bills" USING btree ("status");--> statement-breakpoint
CREATE INDEX "ra_bills_contractor_idx" ON "ra_bills" USING btree ("contractor_id");--> statement-breakpoint
CREATE INDEX "ra_bills_wo_idx" ON "ra_bills" USING btree ("work_order_id");--> statement-breakpoint
CREATE INDEX "rate_card_items_card_idx" ON "rate_card_items" USING btree ("rate_card_id");--> statement-breakpoint
CREATE INDEX "rate_cards_contractor_idx" ON "rate_cards" USING btree ("contractor_id");--> statement-breakpoint
CREATE INDEX "work_orders_status_idx" ON "work_orders" USING btree ("status");--> statement-breakpoint
CREATE INDEX "work_orders_contractor_idx" ON "work_orders" USING btree ("contractor_id");--> statement-breakpoint
CREATE INDEX "work_orders_project_idx" ON "work_orders" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "daily_reports_project_date_unique" ON "daily_reports" USING btree ("project_id","report_date") WHERE "daily_reports"."status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX "daily_reports_date_idx" ON "daily_reports" USING btree ("report_date");--> statement-breakpoint
CREATE INDEX "dpr_alignments_dpr_idx" ON "dpr_alignments" USING btree ("dpr_id");--> statement-breakpoint
CREATE INDEX "dpr_work_wo_item_idx" ON "dpr_work" USING btree ("wo_item_id");--> statement-breakpoint
CREATE INDEX "project_tasks_project_idx" ON "project_tasks" USING btree ("project_id");--> statement-breakpoint
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_task_id_project_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."project_tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attendance_task_idx" ON "attendance" USING btree ("task_id");