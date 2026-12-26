-- Pass 7 re-review N-4: a PO change proposed before c7eff2b's fix was saved without an "id", so it
-- can be neither approved nor rejected (decisions now name the change by id) and it blocks any new
-- change. Give each such waiting change a random id. Only changes without one are touched, so a
-- second run does nothing. Production is at 0039 and has no waiting changes: this is a no-op there.
UPDATE "purchase_orders"
SET "pending_amendment" = "pending_amendment" || jsonb_build_object('id', gen_random_uuid())
WHERE "pending_amendment" IS NOT NULL AND NOT ("pending_amendment" ? 'id');--> statement-breakpoint
-- Pass 7 re-review N-2: the owner's one-time "earlier payments checked" on a wage sheet from before
-- Pass 7 is recorded on the sheet (who and when), so the accountant can then make the payment
-- voucher and the owner approves it as checker. New nullable columns; IF NOT EXISTS keeps the
-- migration re-runnable.
ALTER TABLE "wage_sheets" ADD COLUMN IF NOT EXISTS "earlier_payments_confirmed_by" uuid REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "wage_sheets" ADD COLUMN IF NOT EXISTS "earlier_payments_confirmed_at" timestamp with time zone;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "wage_sheets" ADD CONSTRAINT "wage_sheets_earlier_payments_confirmed_check"
    CHECK (("earlier_payments_confirmed_by" IS NULL) = ("earlier_payments_confirmed_at" IS NULL));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
