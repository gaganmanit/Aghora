-- Pass 7, 2.6: TDS the client deducted from a booking receipt (194-IA on property, 194C on
-- works). The receipt amount stays the gross credited to the client; the voucher debits bank
-- with the net and 1180 TDS Receivable with the TDS. Existing receipts get 0 and no section.
ALTER TABLE "booking_receipts" ADD COLUMN "tds_paise" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "booking_receipts" ADD COLUMN "tds_section" text;--> statement-breakpoint
ALTER TABLE "booking_receipts" ADD CONSTRAINT "booking_receipts_tds_check" CHECK ("tds_paise" >= 0 AND "tds_paise" < "amount_paise");--> statement-breakpoint
ALTER TABLE "booking_receipts" ADD CONSTRAINT "booking_receipts_tds_section_check" CHECK ("tds_section" in ('194-IA', '194C'));--> statement-breakpoint
ALTER TABLE "booking_receipts" ADD CONSTRAINT "booking_receipts_tds_pair_check" CHECK (("tds_paise" = 0) = ("tds_section" is null));
