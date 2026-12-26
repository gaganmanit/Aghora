-- Pass 13, 2.1 (research Q1): an optional line on a works quotation, and the options the client
-- took at booking. An optional line is left out of the quotation's taxable value, GST and total;
-- only a chosen one becomes a job line. Every existing line reads as included. Only adds; runs twice.
ALTER TABLE "quotation_lines" ADD COLUMN IF NOT EXISTS "optional" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "booking_chosen_options" (
  "booking_id" uuid NOT NULL REFERENCES "bookings"("id"),
  "quotation_line_id" uuid NOT NULL REFERENCES "quotation_lines"("id"),
  PRIMARY KEY ("booking_id","quotation_line_id")
);
