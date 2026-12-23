-- Pass 8, 2.1: priced extra work a client asks for after the agreement. No demand until an owner
-- or manager records that the client agreed (with the client's reply filed in Documents).
CREATE TABLE IF NOT EXISTS "booking_extras" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "booking_id" uuid NOT NULL REFERENCES "bookings"("id"),
  "extra_no" integer NOT NULL,
  "description" text NOT NULL,
  "amount_paise" bigint NOT NULL,
  "status" text DEFAULT 'proposed' NOT NULL,
  "agreed_note" text,
  "agreed_by" uuid REFERENCES "users"("id"),
  "agreed_at" timestamp with time zone,
  "agreed_document_id" uuid REFERENCES "dms_documents"("id"),
  "sales_invoice_id" uuid REFERENCES "sales_invoices"("id"),
  "demanded_at" timestamp with time zone,
  "due_date" date,
  "withdrawn_reason" text,
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "booking_extras_no_unique" UNIQUE ("booking_id", "extra_no"),
  CONSTRAINT "booking_extras_description_check" CHECK (length(trim("description")) >= 3),
  CONSTRAINT "booking_extras_amount_check" CHECK ("amount_paise" > 0),
  CONSTRAINT "booking_extras_status_check" CHECK ("status" in ('proposed', 'agreed', 'withdrawn')),
  CONSTRAINT "booking_extras_agreed_check" CHECK (("status" = 'agreed') = ("agreed_at" is not null)),
  CONSTRAINT "booking_extras_invoice_check" CHECK ("sales_invoice_id" is null or "status" = 'agreed'),
  CONSTRAINT "booking_extras_demand_check" CHECK (("sales_invoice_id" is null) = ("demanded_at" is null))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "booking_extras_booking_idx" ON "booking_extras" ("booking_id");
