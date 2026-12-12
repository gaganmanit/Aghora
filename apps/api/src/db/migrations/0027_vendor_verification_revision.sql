ALTER TABLE "parties" ADD COLUMN "verification_revision" uuid;--> statement-breakpoint
ALTER TABLE "vendor_verifications" ADD COLUMN "verification_revision" uuid;