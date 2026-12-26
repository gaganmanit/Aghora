-- Pass 7, 4.3: a variation of an issued, open work order: extra items or changed quantities,
-- with a reason, through the work order's own approval. Numbered per order (Variation 1, 2, ...).
-- On approval the order's items change and each line keeps the quantity it replaced.
-- New tables: no existing rows change.
CREATE TABLE "work_order_variations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"work_order_id" uuid NOT NULL REFERENCES "work_orders"("id"),
	"variation_no" integer NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"doc_no" text UNIQUE,
	"journal_entry_id" uuid REFERENCES "journal_entries"("id"),
	"created_by" uuid NOT NULL REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_order_variations_no_unique" UNIQUE ("work_order_id", "variation_no"),
	CONSTRAINT "work_order_variations_no_check" CHECK ("variation_no" >= 1),
	CONSTRAINT "work_order_variations_reason_check" CHECK (length(trim("reason")) >= 5),
	CONSTRAINT "work_order_variations_status_check" CHECK ("status" in ('draft', 'submitted', 'verified', 'posted', 'cancelled')),
	CONSTRAINT "work_order_variations_posted_check" CHECK (("status" = 'posted') = ("doc_no" is not null))
);--> statement-breakpoint
CREATE TABLE "work_order_variation_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"variation_id" uuid NOT NULL REFERENCES "work_order_variations"("id"),
	"line_no" integer NOT NULL,
	"wo_item_id" uuid REFERENCES "work_order_items"("id"),
	"rate_item_id" uuid REFERENCES "rate_card_items"("id"),
	"description" text NOT NULL,
	"unit" text NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"rate_paise" bigint NOT NULL,
	"prev_qty" numeric(14, 3),
	"new_item_id" uuid REFERENCES "work_order_items"("id"),
	CONSTRAINT "work_order_variation_lines_line_unique" UNIQUE ("variation_id", "line_no"),
	CONSTRAINT "work_order_variation_lines_qty_check" CHECK ("qty" > 0 and "rate_paise" > 0),
	CONSTRAINT "work_order_variation_lines_kind_check" CHECK (("wo_item_id" is null) <> ("rate_item_id" is null))
);--> statement-breakpoint
CREATE INDEX "work_order_variations_wo_idx" ON "work_order_variations" ("work_order_id");
