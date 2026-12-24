-- Pass 10, 2.3: the client's final account at handover: the floors as measured jointly, the rate,
-- and when signed, the signed scan, its date and every figure as signed (snapshot). It does not
-- change the booking value or raise a demand. One per booking. Re-runnable.
CREATE TABLE IF NOT EXISTS "booking_final_accounts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "booking_id" uuid NOT NULL UNIQUE REFERENCES "bookings"("id"),
  "floors" jsonb NOT NULL,
  "rate_paise" bigint NOT NULL,
  "rate_note" text,
  "measurement_document_id" uuid REFERENCES "dms_documents"("id"),
  "status" text NOT NULL DEFAULT 'draft',
  "signed_document_id" uuid REFERENCES "dms_documents"("id"),
  "signed_on" date,
  "snapshot" jsonb,
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "booking_final_accounts_rate_check" CHECK ("rate_paise" > 0),
  CONSTRAINT "booking_final_accounts_status_check" CHECK ("status" in ('draft','signed')),
  CONSTRAINT "booking_final_accounts_signed_check" CHECK ("status" <> 'signed' or ("signed_document_id" is not null and "signed_on" is not null and "snapshot" is not null))
);
