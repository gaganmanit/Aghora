-- Pass 8 review M-2: a payment voucher made with Pay on a purchase bill or RA bill names that bill,
-- so the bill cannot be cancelled while the payment waits. Older vouchers stay null. Safe to re-run.
ALTER TABLE "vouchers" ADD COLUMN IF NOT EXISTS "payable_kind" text;--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN IF NOT EXISTS "payable_id" uuid;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_payable_check" CHECK (("payable_kind" is null and "payable_id" is null) or ("payable_kind" in ('purchase_bill', 'ra_bill') and "payable_id" is not null and "type" = 'payment'));
EXCEPTION
	WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vouchers_payable_idx" ON "vouchers" ("payable_kind", "payable_id") WHERE "payable_id" is not null;
