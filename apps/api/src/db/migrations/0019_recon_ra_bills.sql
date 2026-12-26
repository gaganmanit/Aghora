ALTER TABLE "gst_recon_items" DROP CONSTRAINT "gst_recon_items_side_check";--> statement-breakpoint
ALTER TABLE "gst_recon_items" ADD COLUMN "ra_bill_id" uuid;--> statement-breakpoint
ALTER TABLE "gst_recon_items" ADD CONSTRAINT "gst_recon_items_ra_bill_id_ra_bills_id_fk" FOREIGN KEY ("ra_bill_id") REFERENCES "public"."ra_bills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gst_recon_items_ra_bill_idx" ON "gst_recon_items" USING btree ("ra_bill_id");--> statement-breakpoint
ALTER TABLE "gst_recon_items" ADD CONSTRAINT "gst_recon_items_side_check" CHECK ("gst_recon_items"."record_id" is not null or "gst_recon_items"."bill_id" is not null or "gst_recon_items"."ra_bill_id" is not null);