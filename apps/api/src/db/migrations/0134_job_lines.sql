-- Pass 12, 1.1: a works booking's own copy of the quoted lines, made when the job is booked. Measurements,
-- bills and costs work on these lines, so a later revision of the quotation or an edit of the trade rate
-- list does not move what the client accepted. An agreed extra (3.1) adds its lines here too.
-- Add-only: a new table, then a back-fill of the works bookings that exist and are not cancelled. Re-runnable.
CREATE TABLE IF NOT EXISTS "job_lines" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "booking_id" uuid NOT NULL,
  "line_no" integer NOT NULL,
  "source" text NOT NULL,
  "quotation_line_id" uuid,
  "extra_line_id" uuid,
  "trade" text NOT NULL,
  "description" text NOT NULL,
  "unit" text NOT NULL,
  "qty" numeric(14, 3) NOT NULL,
  "rate_paise" bigint NOT NULL,
  "cost_rate_paise" bigint,
  "sac" text,
  "gst_bps" integer,
  "amount_paise" bigint NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "job_lines_line_unique" UNIQUE ("booking_id", "line_no")
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "job_lines" ADD CONSTRAINT "job_lines_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "job_lines" ADD CONSTRAINT "job_lines_quotation_line_id_quotation_lines_id_fk" FOREIGN KEY ("quotation_line_id") REFERENCES "public"."quotation_lines"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "job_lines" ADD CONSTRAINT "job_lines_source_check" CHECK ("source" in ('quoted','extra'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "job_lines" ADD CONSTRAINT "job_lines_link_check" CHECK ((("source" = 'quoted') = ("quotation_line_id" is not null)) and (("source" = 'extra') = ("extra_line_id" is not null)));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "job_lines" ADD CONSTRAINT "job_lines_trade_check" CHECK ("trade" in ('earthwork','anti_termite','pcc','rcc','steel','shuttering','brickwork','plaster','waterproofing','flooring_tiling','stone_work','painting','putty_pop','false_ceiling','doors_windows','plumbing','sanitary','electrical','fabrication','kitchen','demolition','other'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "job_lines" ADD CONSTRAINT "job_lines_unit_check" CHECK ("unit" in ('sqft','sqm','cum','cft','rft','rmt','nos','kg','mt','point','lump_sum'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "job_lines" ADD CONSTRAINT "job_lines_values_check" CHECK ("qty" > 0 and "rate_paise" > 0 and "amount_paise" >= 0 and ("cost_rate_paise" is null or "cost_rate_paise" >= 0));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "job_lines_quoted_unique" ON "job_lines" ("booking_id", "quotation_line_id") WHERE "quotation_line_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_lines_booking_idx" ON "job_lines" ("booking_id");--> statement-breakpoint
-- Back-fill: each works booking that is not cancelled and has no job lines gets its quotation's lines, in line order.
INSERT INTO "job_lines" ("booking_id","line_no","source","quotation_line_id","trade","description","unit","qty","rate_paise","cost_rate_paise","sac","gst_bps","amount_paise")
SELECT b."id", l."line_no", 'quoted', l."id", l."trade", l."description", l."unit", l."qty", l."rate_paise", l."cost_rate_paise", l."sac", l."gst_bps", l."amount_paise"
FROM "bookings" b JOIN "quotations" q ON q."id" = b."quotation_id" JOIN "quotation_lines" l ON l."quotation_id" = q."id"
WHERE q."kind" = 'works' AND b."stage" <> 'cancelled'
  AND NOT EXISTS (SELECT 1 FROM "job_lines" j WHERE j."booking_id" = b."id")
ORDER BY b."id", l."line_no";
