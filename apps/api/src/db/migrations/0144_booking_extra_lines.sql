-- Pass 12, 3.1: an extra by quantity. Each line comes from the trade rate list (its rate editable here,
-- the list never written) or is typed; a reduction names the job line it lowers and has a negative
-- quantity. 3.2: whether an agreed extra changes the sanctioned plan, with the two papers it needs.
-- Add-only; runs twice.
CREATE TABLE IF NOT EXISTS "booking_extra_lines" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "extra_id" uuid NOT NULL REFERENCES "booking_extras"("id"),
  "line_no" integer NOT NULL,
  "trade_rate_id" uuid REFERENCES "trade_rates"("id"),
  "reduces_job_line_id" uuid REFERENCES "job_lines"("id"),
  "trade" text NOT NULL,
  "description" text NOT NULL,
  "unit" text NOT NULL,
  "qty" numeric(14,3) NOT NULL,
  "rate_paise" bigint NOT NULL,
  "list_rate_paise" bigint,
  "cost_rate_paise" bigint,
  "sac" text,
  "gst_bps" integer,
  "amount_paise" bigint NOT NULL,
  CONSTRAINT "booking_extra_lines_line_unique" UNIQUE ("extra_id", "line_no"),
  CONSTRAINT "booking_extra_lines_trade_check" CHECK ("trade" in ('earthwork','anti_termite','pcc','rcc','steel','shuttering','brickwork','plaster','waterproofing','flooring_tiling','stone_work','painting','putty_pop','false_ceiling','doors_windows','plumbing','sanitary','electrical','fabrication','kitchen','demolition','other')),
  CONSTRAINT "booking_extra_lines_unit_check" CHECK ("unit" in ('sqft','sqm','cum','cft','rft','rmt','nos','kg','mt','point','lump_sum')),
  CONSTRAINT "booking_extra_lines_sign_check" CHECK ("qty" <> 0 and (("qty" < 0) = ("reduces_job_line_id" is not null)) and "rate_paise" > 0 and ("cost_rate_paise" is null or "cost_rate_paise" >= 0))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "booking_extra_lines_extra_idx" ON "booking_extra_lines" ("extra_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "booking_extra_lines_reduces_idx" ON "booking_extra_lines" ("reduces_job_line_id") WHERE "reduces_job_line_id" is not null;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "job_lines" ADD CONSTRAINT "job_lines_extra_line_fk" FOREIGN KEY ("extra_line_id") REFERENCES "public"."booking_extra_lines"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
ALTER TABLE "booking_extras" ADD COLUMN IF NOT EXISTS "plan_change" boolean;
--> statement-breakpoint
ALTER TABLE "booking_extras" ADD COLUMN IF NOT EXISTS "consent_document_id" uuid REFERENCES "dms_documents"("id");
--> statement-breakpoint
ALTER TABLE "booking_extras" ADD COLUMN IF NOT EXISTS "architect_note_document_id" uuid REFERENCES "dms_documents"("id");
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "booking_extras" ADD CONSTRAINT "booking_extras_plan_change_check" CHECK ("plan_change" is not true or ("consent_document_id" is not null and "architect_note_document_id" is not null));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
