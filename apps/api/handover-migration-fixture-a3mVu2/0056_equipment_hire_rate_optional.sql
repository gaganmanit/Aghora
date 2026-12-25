-- Pass 7 review I-9: a supervisor records a hire without a rate; a manager or the owner enters it
-- later. No charge is worked out until the rate is set. Existing hires all have a rate and a
-- basis, so they pass the new checks.
ALTER TABLE "equipment_hires" ALTER COLUMN "rate_paise" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "equipment_hires" ALTER COLUMN "rate_per" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "equipment_hires" DROP CONSTRAINT "equipment_hires_rate_check";--> statement-breakpoint
ALTER TABLE "equipment_hires" ADD CONSTRAINT "equipment_hires_rate_check" CHECK ("rate_paise" is null or "rate_paise" > 0);--> statement-breakpoint
ALTER TABLE "equipment_hires" ADD CONSTRAINT "equipment_hires_rate_basis_check" CHECK ("rate_paise" is null or "rate_per" is not null);
