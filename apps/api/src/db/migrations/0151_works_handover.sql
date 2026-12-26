-- Pass 12, 3.11: a works quotation's defect repair months, and a works completion note.
ALTER TABLE "quotations" ADD COLUMN IF NOT EXISTS "defect_months" integer;
--> statement-breakpoint
ALTER TABLE "handovers" ADD COLUMN IF NOT EXISTS "kind" text NOT NULL DEFAULT 'unit';
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "quotations" ADD CONSTRAINT "quotations_defect_months_check" CHECK ("defect_months" is null or ("kind" = 'works' and "defect_months" between 0 and 120));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "handovers" ADD CONSTRAINT "handovers_kind_check" CHECK ("kind" in ('unit','works'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
-- Widened: a works note takes its months from the quotation.
ALTER TABLE "handovers" DROP CONSTRAINT IF EXISTS "handovers_dlp_source_check";
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "handovers" ADD CONSTRAINT "handovers_dlp_source_check" CHECK ("dlp_source" is null or "dlp_source" in ('agreement','development','setting','quotation'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
