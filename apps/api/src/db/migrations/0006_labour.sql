CREATE TABLE "attendance" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"date" date NOT NULL,
	"status" text NOT NULL,
	"ot_hours" numeric(4, 1) DEFAULT '0' NOT NULL,
	"lat" double precision,
	"lng" double precision,
	"outside_geofence" boolean DEFAULT false NOT NULL,
	"marked_by" uuid NOT NULL,
	"marked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"wage_sheet_id" uuid,
	CONSTRAINT "attendance_party_date_unique" UNIQUE("party_id","date"),
	CONSTRAINT "attendance_status_check" CHECK ("attendance"."status" in ('P', 'H', 'A')),
	CONSTRAINT "attendance_ot_check" CHECK ("attendance"."ot_hours" >= 0 and ("attendance"."status" <> 'A' or "attendance"."ot_hours" = 0))
);
--> statement-breakpoint
CREATE TABLE "wage_sheet_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sheet_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"party_id" uuid NOT NULL,
	"present_days" integer NOT NULL,
	"half_days" integer NOT NULL,
	"days" numeric(6, 1) NOT NULL,
	"ot_hours" numeric(7, 1) NOT NULL,
	"daily_rate_paise" bigint NOT NULL,
	"ot_paise" bigint NOT NULL,
	"amount_paise" bigint NOT NULL,
	CONSTRAINT "wage_sheet_lines_sheet_line_unique" UNIQUE("sheet_id","line_no"),
	CONSTRAINT "wage_sheet_lines_sheet_party_unique" UNIQUE("sheet_id","party_id"),
	CONSTRAINT "wage_sheet_lines_amounts_check" CHECK ("wage_sheet_lines"."present_days" >= 0 and "wage_sheet_lines"."half_days" >= 0 and "wage_sheet_lines"."daily_rate_paise" >= 0 and "wage_sheet_lines"."ot_paise" >= 0 and "wage_sheet_lines"."amount_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "wage_sheets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"hours_per_day" numeric NOT NULL,
	"ot_multiplier" numeric NOT NULL,
	"total_paise" bigint NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"doc_no" text,
	"journal_entry_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wage_sheets_doc_no_unique" UNIQUE("doc_no"),
	CONSTRAINT "wage_sheets_journal_entry_id_unique" UNIQUE("journal_entry_id"),
	CONSTRAINT "wage_sheets_status_check" CHECK ("wage_sheets"."status" in ('draft', 'submitted', 'verified', 'posted', 'cancelled')),
	CONSTRAINT "wage_sheets_posted_check" CHECK (("wage_sheets"."doc_no" is null) = ("wage_sheets"."journal_entry_id" is null) and ("wage_sheets"."status" <> 'posted' or "wage_sheets"."doc_no" is not null) and ("wage_sheets"."status" not in ('draft', 'submitted', 'verified') or "wage_sheets"."doc_no" is null)),
	CONSTRAINT "wage_sheets_range_check" CHECK ("wage_sheets"."from_date" <= "wage_sheets"."to_date"),
	CONSTRAINT "wage_sheets_total_check" CHECK ("wage_sheets"."total_paise" > 0)
);
--> statement-breakpoint
ALTER TABLE "purchase_bills" DROP CONSTRAINT "purchase_bills_posted_check";--> statement-breakpoint
ALTER TABLE "sales_invoices" DROP CONSTRAINT "sales_invoices_posted_check";--> statement-breakpoint
ALTER TABLE "vouchers" DROP CONSTRAINT "vouchers_posted_check";--> statement-breakpoint
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_marked_by_users_id_fk" FOREIGN KEY ("marked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_wage_sheet_id_wage_sheets_id_fk" FOREIGN KEY ("wage_sheet_id") REFERENCES "public"."wage_sheets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wage_sheet_lines" ADD CONSTRAINT "wage_sheet_lines_sheet_id_wage_sheets_id_fk" FOREIGN KEY ("sheet_id") REFERENCES "public"."wage_sheets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wage_sheet_lines" ADD CONSTRAINT "wage_sheet_lines_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wage_sheets" ADD CONSTRAINT "wage_sheets_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wage_sheets" ADD CONSTRAINT "wage_sheets_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wage_sheets" ADD CONSTRAINT "wage_sheets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attendance_project_date_idx" ON "attendance" USING btree ("project_id","date");--> statement-breakpoint
CREATE INDEX "attendance_wage_sheet_idx" ON "attendance" USING btree ("wage_sheet_id");--> statement-breakpoint
CREATE INDEX "wage_sheets_status_idx" ON "wage_sheets" USING btree ("status");--> statement-breakpoint
CREATE INDEX "wage_sheets_project_idx" ON "wage_sheets" USING btree ("project_id");--> statement-breakpoint
ALTER TABLE "purchase_bills" ADD CONSTRAINT "purchase_bills_posted_check" CHECK (("purchase_bills"."doc_no" is null) = ("purchase_bills"."journal_entry_id" is null) and ("purchase_bills"."status" <> 'posted' or "purchase_bills"."doc_no" is not null) and ("purchase_bills"."status" not in ('draft', 'submitted', 'verified') or "purchase_bills"."doc_no" is null));--> statement-breakpoint
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_posted_check" CHECK (("sales_invoices"."doc_no" is null) = ("sales_invoices"."journal_entry_id" is null) and ("sales_invoices"."status" <> 'posted' or "sales_invoices"."doc_no" is not null) and ("sales_invoices"."status" not in ('draft', 'submitted', 'verified') or "sales_invoices"."doc_no" is null));--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_posted_check" CHECK (("vouchers"."doc_no" is null) = ("vouchers"."journal_entry_id" is null) and ("vouchers"."status" <> 'posted' or "vouchers"."doc_no" is not null) and ("vouchers"."status" not in ('draft', 'submitted', 'verified') or "vouchers"."doc_no" is null));