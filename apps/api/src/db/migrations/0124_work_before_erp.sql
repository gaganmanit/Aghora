-- Pass 11, 3.4: work done and settled with the contractor before the ERP, per item of an issued work
-- order, once each, with the signed statement filed in Documents. It counts towards the order's
-- quantity and progress and is never billed. Nothing posts: it was paid before the books began.
-- TDS already deducted on it is kept for the year's total (CA to confirm). Re-runnable.
CREATE TABLE IF NOT EXISTS "work_order_items_before_erp" (
  "wo_item_id" uuid PRIMARY KEY,
  "qty" numeric(14,3) NOT NULL,
  "settled_paise" bigint NOT NULL,
  "tds_paise" bigint NOT NULL DEFAULT 0,
  "statement_document_id" uuid NOT NULL,
  "note" text,
  "created_by" uuid NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "work_order_items_before_erp" ADD CONSTRAINT "work_order_items_before_erp_wo_item_id_fk" FOREIGN KEY ("wo_item_id") REFERENCES "public"."work_order_items"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "work_order_items_before_erp" ADD CONSTRAINT "work_order_items_before_erp_statement_fk" FOREIGN KEY ("statement_document_id") REFERENCES "public"."dms_documents"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "work_order_items_before_erp" ADD CONSTRAINT "work_order_items_before_erp_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "work_order_items_before_erp" ADD CONSTRAINT "work_order_items_before_erp_qty_check" CHECK ("qty" > 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "work_order_items_before_erp" ADD CONSTRAINT "work_order_items_before_erp_paise_check" CHECK ("settled_paise" >= 0 and "tds_paise" >= 0 and "tds_paise" <= "settled_paise");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
