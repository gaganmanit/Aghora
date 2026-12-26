-- Pass 9, 3.4: a payment voucher made with Pay advance names the work order whose agreed advance it
-- pays, as Pay names a bill (0076). Safe to re-run.
ALTER TABLE "vouchers" DROP CONSTRAINT IF EXISTS "vouchers_payable_check";--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_payable_check" CHECK (("payable_kind" is null and "payable_id" is null) or ("payable_kind" in ('purchase_bill', 'ra_bill', 'work_order_advance') and "payable_id" is not null and "type" = 'payment'));
