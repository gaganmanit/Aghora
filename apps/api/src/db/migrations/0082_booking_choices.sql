-- Pass 9, 2.5: the client's choices of tiles, fittings and paint after booking, each with the date
-- the site needs it and the allowance in the tier. A choice counts only with the client's reply filed.
CREATE TABLE IF NOT EXISTS "booking_choices" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "booking_id" uuid NOT NULL REFERENCES "bookings"("id"),
  "line_no" integer NOT NULL,
  "name" text NOT NULL,
  "spec" text,
  "needed_by" date,
  "allowance_rate_paise" bigint,
  "allowance_unit" text,
  "qty" numeric(14,3),
  "status" text NOT NULL DEFAULT 'open',
  "choice" text,
  "chosen_rate_paise" bigint,
  "reply_document_id" uuid REFERENCES "dms_documents"("id"),
  "extra_id" uuid REFERENCES "booking_extras"("id"),
  "chosen_at" timestamptz,
  "chosen_by" uuid REFERENCES "users"("id"),
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "booking_choices_status_check" CHECK ("status" in ('open','chosen','withdrawn')),
  CONSTRAINT "booking_choices_chosen_check" CHECK ("status" <> 'chosen' or ("choice" is not null and "reply_document_id" is not null)),
  CONSTRAINT "booking_choices_line_unique" UNIQUE ("booking_id","line_no")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "booking_choices_booking_idx" ON "booking_choices" ("booking_id");--> statement-breakpoint
-- An open choice needed within 5 days escalates to the manager, then the owner (2 days before, and on the day).
INSERT INTO "escalation_rules" ("name", "source", "level1_hours", "level2_hours", "level3_hours", "level1_role", "level2_role", "level3_role")
SELECT 'Client choice needed', 'choice_due', 0, 72, 120, 'manager', 'owner', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'choice_due');
