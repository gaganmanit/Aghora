-- Pass 7, 3.6: a supplier's MSME type and Udyam number, for the 45-day payment watch
-- (section 43B(h): micro and small suppliers). Existing parties get neither.
ALTER TABLE "parties" ADD COLUMN "msme_type" text;--> statement-breakpoint
ALTER TABLE "parties" ADD COLUMN "udyam_no" text;--> statement-breakpoint
ALTER TABLE "parties" ADD CONSTRAINT "parties_msme_type_check" CHECK ("parties"."msme_type" is null or "parties"."msme_type" in ('micro', 'small', 'medium'));--> statement-breakpoint
ALTER TABLE "parties" ADD CONSTRAINT "parties_udyam_no_check" CHECK ("parties"."udyam_no" is null or "parties"."udyam_no" ~ '^UDYAM-[A-Z]{2}-[0-9]{2}-[0-9]{7}$');
