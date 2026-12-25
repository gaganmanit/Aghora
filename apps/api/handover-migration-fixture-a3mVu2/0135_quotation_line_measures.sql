-- Pass 12, 1.2: the length, breadth and height behind a works line's quantity ("two walls of 10 x 10 ft
-- less a door"). The API sums the rows into the line's quantity; the rows stay in the app and are not
-- printed. Add-only: a new table. Re-runnable.
CREATE TABLE IF NOT EXISTS "quotation_line_measures" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "quotation_line_id" uuid NOT NULL,
  "row_no" integer NOT NULL,
  "place" text,
  "nos" numeric(12, 3) DEFAULT '1' NOT NULL,
  "length" numeric(12, 3),
  "breadth" numeric(12, 3),
  "height" numeric(12, 3),
  "qty" numeric(14, 3) NOT NULL,
  "deduction" boolean DEFAULT false NOT NULL,
  CONSTRAINT "quotation_line_measures_row_unique" UNIQUE ("quotation_line_id", "row_no")
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "quotation_line_measures" ADD CONSTRAINT "quotation_line_measures_quotation_line_id_quotation_lines_id_fk" FOREIGN KEY ("quotation_line_id") REFERENCES "public"."quotation_lines"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "quotation_line_measures" ADD CONSTRAINT "quotation_line_measures_sign_check" CHECK (("deduction" and "qty" < 0) or (not "deduction" and "qty" > 0));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
