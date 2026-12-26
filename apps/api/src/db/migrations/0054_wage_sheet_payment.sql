-- Pass 7, 4.5: a posted wage sheet is paid in one payment voucher (with advance set-off).
ALTER TABLE "wage_sheets" ADD COLUMN "payment_voucher_id" uuid REFERENCES "vouchers"("id");
