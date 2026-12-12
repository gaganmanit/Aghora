CREATE TABLE "grn_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"grn_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"po_line_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"received_qty" numeric(14, 3) NOT NULL,
	"rejected_qty" numeric(14, 3) DEFAULT '0' NOT NULL,
	"reject_reason" text,
	CONSTRAINT "grn_lines_grn_line_unique" UNIQUE("grn_id","line_no"),
	CONSTRAINT "grn_lines_qty_check" CHECK ("grn_lines"."received_qty" >= 0 and "grn_lines"."rejected_qty" >= 0 and "grn_lines"."rejected_qty" <= "grn_lines"."received_qty")
);
--> statement-breakpoint
CREATE TABLE "grns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doc_no" text,
	"purchase_order_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"vendor_id" uuid NOT NULL,
	"grn_date" date NOT NULL,
	"challan_no" text,
	"vehicle_no" text,
	"notes" text,
	"accepted_value_paise" bigint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"journal_entry_id" uuid,
	"posted_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "grns_doc_no_unique" UNIQUE("doc_no"),
	CONSTRAINT "grns_status_check" CHECK ("grns"."status" in ('draft', 'posted', 'cancelled')),
	CONSTRAINT "grns_posted_check" CHECK (("grns"."status" = 'posted') = ("grns"."doc_no" is not null))
);
--> statement-breakpoint
CREATE TABLE "indent_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"indent_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_id" uuid NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"note" text,
	CONSTRAINT "indent_lines_indent_line_unique" UNIQUE("indent_id","line_no"),
	CONSTRAINT "indent_lines_qty_check" CHECK ("indent_lines"."qty" > 0)
);
--> statement-breakpoint
CREATE TABLE "indents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doc_no" text,
	"project_id" uuid NOT NULL,
	"required_by" date NOT NULL,
	"note" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "indents_doc_no_unique" UNIQUE("doc_no"),
	CONSTRAINT "indents_status_check" CHECK ("indents"."status" in ('draft', 'submitted', 'verified', 'posted', 'cancelled')),
	CONSTRAINT "indents_numbered_check" CHECK ("indents"."status" in ('draft', 'cancelled') or "indents"."doc_no" is not null)
);
--> statement-breakpoint
CREATE TABLE "items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"category" text NOT NULL,
	"uom" text NOT NULL,
	"hsn_sac" text,
	"gst_bps" integer NOT NULL,
	"reorder_level" numeric(14, 3),
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "items_code_unique" UNIQUE("code"),
	CONSTRAINT "items_category_check" CHECK ("items"."category" in ('material', 'tool', 'machinery', 'consumable')),
	CONSTRAINT "items_gst_check" CHECK ("items"."gst_bps" >= 0 and "items"."gst_bps" <= 10000),
	CONSTRAINT "items_reorder_check" CHECK ("items"."reorder_level" is null or "items"."reorder_level" >= 0)
);
--> statement-breakpoint
CREATE TABLE "purchase_order_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"po_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_id" uuid NOT NULL,
	"description" text NOT NULL,
	"hsn_sac" text,
	"unit" text NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"rate_paise" bigint NOT NULL,
	"gst_bps" integer NOT NULL,
	"taxable_paise" bigint NOT NULL,
	"cgst_paise" bigint NOT NULL,
	"sgst_paise" bigint NOT NULL,
	"igst_paise" bigint NOT NULL,
	"received_qty" numeric(14, 3) DEFAULT '0' NOT NULL,
	"rejected_qty" numeric(14, 3) DEFAULT '0' NOT NULL,
	"indent_line_id" uuid,
	CONSTRAINT "purchase_order_lines_po_line_unique" UNIQUE("po_id","line_no"),
	CONSTRAINT "purchase_order_lines_qty_check" CHECK ("purchase_order_lines"."qty" > 0 and "purchase_order_lines"."received_qty" >= 0 and "purchase_order_lines"."rejected_qty" >= 0),
	CONSTRAINT "purchase_order_lines_rate_check" CHECK ("purchase_order_lines"."rate_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "purchase_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doc_no" text,
	"vendor_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"po_date" date NOT NULL,
	"expected_date" date,
	"place_of_supply" text NOT NULL,
	"inter_state" boolean NOT NULL,
	"terms" text,
	"notes" text,
	"taxable_paise" bigint NOT NULL,
	"cgst_paise" bigint NOT NULL,
	"sgst_paise" bigint NOT NULL,
	"igst_paise" bigint NOT NULL,
	"round_off_paise" bigint NOT NULL,
	"total_paise" bigint NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"receipt_status" text DEFAULT 'open' NOT NULL,
	"short_close_reason" text,
	"issued_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_orders_doc_no_unique" UNIQUE("doc_no"),
	CONSTRAINT "purchase_orders_status_check" CHECK ("purchase_orders"."status" in ('draft', 'submitted', 'verified', 'posted', 'cancelled')),
	CONSTRAINT "purchase_orders_receipt_status_check" CHECK ("purchase_orders"."receipt_status" in ('open', 'partial', 'received', 'short_closed')),
	CONSTRAINT "purchase_orders_numbered_check" CHECK ("purchase_orders"."status" <> 'posted' or "purchase_orders"."doc_no" is not null),
	CONSTRAINT "purchase_orders_short_close_check" CHECK (("purchase_orders"."receipt_status" = 'short_closed') = ("purchase_orders"."short_close_reason" is not null))
);
--> statement-breakpoint
CREATE TABLE "stock_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"date" date NOT NULL,
	"type" text NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"unit_cost_paise" bigint NOT NULL,
	"value_paise" bigint NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid,
	"source_no" text,
	"note" text,
	"journal_entry_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_movements_type_check" CHECK ("stock_movements"."type" in ('GRN_IN', 'ISSUE', 'WASTAGE', 'TRANSFER_IN', 'TRANSFER_OUT', 'ADJUSTMENT')),
	CONSTRAINT "stock_movements_qty_check" CHECK ("stock_movements"."qty" <> 0),
	CONSTRAINT "stock_movements_unit_cost_check" CHECK ("stock_movements"."unit_cost_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE "vendor_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"vendor_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"rate_paise" bigint NOT NULL,
	"gst_bps" integer NOT NULL,
	"preferred_rank" integer DEFAULT 1 NOT NULL,
	"valid_from" date NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendor_items_vendor_item_unique" UNIQUE("vendor_id","item_id"),
	CONSTRAINT "vendor_items_rate_check" CHECK ("vendor_items"."rate_paise" > 0),
	CONSTRAINT "vendor_items_rank_check" CHECK ("vendor_items"."preferred_rank" >= 1)
);
--> statement-breakpoint
CREATE TABLE "vendor_verifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"vendor_id" uuid NOT NULL,
	"outcome" text NOT NULL,
	"note" text,
	"lat" double precision,
	"lng" double precision,
	"accuracy_m" double precision,
	"status" text DEFAULT 'draft' NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"recorded_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendor_verifications_outcome_check" CHECK ("vendor_verifications"."outcome" in ('verified', 'rejected')),
	CONSTRAINT "vendor_verifications_status_check" CHECK ("vendor_verifications"."status" in ('draft', 'posted', 'cancelled')),
	CONSTRAINT "vendor_verifications_recorded_check" CHECK (("vendor_verifications"."status" = 'posted') = ("vendor_verifications"."recorded_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "purchase_bill_lines" ADD COLUMN "po_line_id" uuid;--> statement-breakpoint
ALTER TABLE "purchase_bills" ADD COLUMN "purchase_order_id" uuid;--> statement-breakpoint
ALTER TABLE "parties" ADD COLUMN "trade_name" text;--> statement-breakpoint
ALTER TABLE "parties" ADD COLUMN "credit_days" integer;--> statement-breakpoint
ALTER TABLE "parties" ADD COLUMN "verification_status" text DEFAULT 'unverified' NOT NULL;--> statement-breakpoint
ALTER TABLE "parties" ADD COLUMN "verification_id" uuid;--> statement-breakpoint
ALTER TABLE "grn_lines" ADD CONSTRAINT "grn_lines_grn_id_grns_id_fk" FOREIGN KEY ("grn_id") REFERENCES "public"."grns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grn_lines" ADD CONSTRAINT "grn_lines_po_line_id_purchase_order_lines_id_fk" FOREIGN KEY ("po_line_id") REFERENCES "public"."purchase_order_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grn_lines" ADD CONSTRAINT "grn_lines_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grns" ADD CONSTRAINT "grns_purchase_order_id_purchase_orders_id_fk" FOREIGN KEY ("purchase_order_id") REFERENCES "public"."purchase_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grns" ADD CONSTRAINT "grns_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grns" ADD CONSTRAINT "grns_vendor_id_parties_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grns" ADD CONSTRAINT "grns_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grns" ADD CONSTRAINT "grns_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "indent_lines" ADD CONSTRAINT "indent_lines_indent_id_indents_id_fk" FOREIGN KEY ("indent_id") REFERENCES "public"."indents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "indent_lines" ADD CONSTRAINT "indent_lines_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "indents" ADD CONSTRAINT "indents_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "indents" ADD CONSTRAINT "indents_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_po_id_purchase_orders_id_fk" FOREIGN KEY ("po_id") REFERENCES "public"."purchase_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_indent_line_id_indent_lines_id_fk" FOREIGN KEY ("indent_line_id") REFERENCES "public"."indent_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_vendor_id_parties_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_items" ADD CONSTRAINT "vendor_items_vendor_id_parties_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_items" ADD CONSTRAINT "vendor_items_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_verifications" ADD CONSTRAINT "vendor_verifications_vendor_id_parties_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_verifications" ADD CONSTRAINT "vendor_verifications_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "grns_po_idx" ON "grns" USING btree ("purchase_order_id");--> statement-breakpoint
CREATE INDEX "grns_project_idx" ON "grns" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "indents_status_idx" ON "indents" USING btree ("status");--> statement-breakpoint
CREATE INDEX "indents_project_idx" ON "indents" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "purchase_order_lines_indent_line_idx" ON "purchase_order_lines" USING btree ("indent_line_id");--> statement-breakpoint
CREATE INDEX "purchase_orders_status_idx" ON "purchase_orders" USING btree ("status");--> statement-breakpoint
CREATE INDEX "purchase_orders_vendor_idx" ON "purchase_orders" USING btree ("vendor_id");--> statement-breakpoint
CREATE INDEX "purchase_orders_project_idx" ON "purchase_orders" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "stock_movements_project_item_idx" ON "stock_movements" USING btree ("project_id","item_id");--> statement-breakpoint
CREATE INDEX "stock_movements_source_idx" ON "stock_movements" USING btree ("source_type","source_id");--> statement-breakpoint
CREATE INDEX "vendor_items_item_idx" ON "vendor_items" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "vendor_verifications_vendor_idx" ON "vendor_verifications" USING btree ("vendor_id");--> statement-breakpoint
ALTER TABLE "purchase_bill_lines" ADD CONSTRAINT "purchase_bill_lines_po_line_id_purchase_order_lines_id_fk" FOREIGN KEY ("po_line_id") REFERENCES "public"."purchase_order_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_bills" ADD CONSTRAINT "purchase_bills_purchase_order_id_purchase_orders_id_fk" FOREIGN KEY ("purchase_order_id") REFERENCES "public"."purchase_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "purchase_bill_lines_po_line_idx" ON "purchase_bill_lines" USING btree ("po_line_id");--> statement-breakpoint
CREATE INDEX "purchase_bills_po_idx" ON "purchase_bills" USING btree ("purchase_order_id");--> statement-breakpoint
ALTER TABLE "parties" ADD CONSTRAINT "parties_credit_days_check" CHECK ("parties"."credit_days" is null or ("parties"."credit_days" >= 0 and "parties"."credit_days" <= 365));--> statement-breakpoint
ALTER TABLE "parties" ADD CONSTRAINT "parties_verification_status_check" CHECK ("parties"."verification_status" in ('unverified', 'verified', 'rejected'));