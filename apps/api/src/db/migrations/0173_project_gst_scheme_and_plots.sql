-- Pass 13, 2.7 (research J1): each project's GST scheme, plot fields on a unit, and a bill of
-- supply (no GST) for the sale of land. A project left without a scheme keeps today's behaviour;
-- every existing unit is a flat and every existing invoice a tax invoice. Only adds; runs twice.
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "gst_scheme" text;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "projects" ADD CONSTRAINT "projects_gst_scheme_check" CHECK ("gst_scheme" is null or "gst_scheme" in ('works_with_credit','residential_no_credit','land_sale'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
ALTER TABLE "units" ADD COLUMN IF NOT EXISTS "kind" text NOT NULL DEFAULT 'flat';
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "units" ADD CONSTRAINT "units_kind_check" CHECK ("kind" in ('flat','house','plot','shop'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
ALTER TABLE "units" ADD COLUMN IF NOT EXISTS "plot_length_ft" numeric(12,3);
--> statement-breakpoint
ALTER TABLE "units" ADD COLUMN IF NOT EXISTS "plot_breadth_ft" numeric(12,3);
--> statement-breakpoint
ALTER TABLE "units" ADD COLUMN IF NOT EXISTS "road_width_ft" numeric(8,2);
--> statement-breakpoint
ALTER TABLE "units" ADD COLUMN IF NOT EXISTS "corner" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE "units" ADD COLUMN IF NOT EXISTS "khasra_no" text;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "units" ADD CONSTRAINT "units_plot_check" CHECK (("plot_length_ft" is null or "plot_length_ft" > 0) and ("plot_breadth_ft" is null or "plot_breadth_ft" > 0) and ("road_width_ft" is null or "road_width_ft" > 0) and ("kind" = 'plot' or ("plot_length_ft" is null and "plot_breadth_ft" is null and "road_width_ft" is null and "khasra_no" is null and not "corner")));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
ALTER TABLE "sales_invoices" ADD COLUMN IF NOT EXISTS "document_kind" text NOT NULL DEFAULT 'tax_invoice';
--> statement-breakpoint
-- The plan's "gst_paise" is the three tax columns here (db/schema/bills.ts has no single GST column).
DO $$ BEGIN
  ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_document_kind_check" CHECK ("document_kind" in ('tax_invoice','bill_of_supply') and ("document_kind" = 'tax_invoice' or ("cgst_paise" = 0 and "sgst_paise" = 0 and "igst_paise" = 0)));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
-- GST on a development charge (an agreed extra) on a land-sale project. CA to confirm.
INSERT INTO "settings" ("key", "value")
SELECT 'sales.land_extra_gst_bps', '1800'::jsonb
WHERE NOT EXISTS (SELECT 1 FROM "settings" WHERE "key" = 'sales.land_extra_gst_bps');
