-- Pass 7, 2.7: units kept for the landowners under an area-share JV. Every existing unit is
-- for sale; a landowner unit cannot be booked.
ALTER TABLE "units" ADD COLUMN "share" text DEFAULT 'sale' NOT NULL;--> statement-breakpoint
ALTER TABLE "units" ADD CONSTRAINT "units_share_check" CHECK ("share" in ('sale', 'landowner'));--> statement-breakpoint
ALTER TABLE "units" ADD COLUMN "landowner_note" text;
