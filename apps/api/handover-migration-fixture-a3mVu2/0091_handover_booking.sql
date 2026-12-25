-- Pass 9 review I-2: the booking a handover is for, chosen by the office when the handover's unit
-- does not match exactly one live booking of the project. Until then the dues gate refuses to issue
-- (HANDOVER_BOOKING_UNCLEAR) instead of assuming nothing is owed. The owner may instead record
-- that the handover is for no booking (a clubhouse), with a reason. Nullable; safe to re-run.
ALTER TABLE "handovers" ADD COLUMN IF NOT EXISTS "booking_id" uuid;--> statement-breakpoint
ALTER TABLE "handovers" ADD COLUMN IF NOT EXISTS "no_booking_reason" text;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "handovers" ADD CONSTRAINT "handovers_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
