-- Pass 7 review I-5: before Pass 7 a wage sheet was paid with ordinary payment vouchers that are
-- not linked to it. Every sheet that exists when this runs (and is not cancelled) is marked, so
-- "Pay" on it pays only what is still owed and needs the owner to confirm after seeing the
-- earlier payments to its labourers.
ALTER TABLE "wage_sheets" ADD COLUMN "legacy_payment" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "wage_sheets" SET "legacy_payment" = true WHERE "status" <> 'cancelled' AND "payment_voucher_id" IS NULL;
