-- Pass 8, 1.1: the cheque or UTR number of a payment, receipt or contra voucher. Optional, up
-- to 40 characters, stored as typed (bank matching normalises it). IF NOT EXISTS keeps the
-- migration re-runnable; existing vouchers keep null.
ALTER TABLE "vouchers" ADD COLUMN IF NOT EXISTS "instrument_ref" text;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_instrument_ref_check"
    CHECK ("instrument_ref" IS NULL OR length("instrument_ref") BETWEEN 1 AND 40);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
