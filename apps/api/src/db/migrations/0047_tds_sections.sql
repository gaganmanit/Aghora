-- Pass 7, 3.3: purchase bills may deduct TDS under 194J (professional or technical fees) and
-- 194I (machinery hire or land and building rent). Rates are for the CA to confirm. Rates
-- the owner already set (194C) are kept; only missing sections are added.
ALTER TABLE "purchase_bills" DROP CONSTRAINT IF EXISTS "purchase_bills_tds_section_check";--> statement-breakpoint
ALTER TABLE "purchase_bills" ADD CONSTRAINT "purchase_bills_tds_section_check" CHECK ("purchase_bills"."tds_section" is null or "purchase_bills"."tds_section" in ('194C-IND', '194C-OTH', '194J-PROF', '194J-TECH', '194I-PM', '194I-LB'));--> statement-breakpoint
UPDATE "settings" SET "value" = '{"194J-PROF":1000,"194J-TECH":200,"194I-PM":200,"194I-LB":1000}'::jsonb || "value" WHERE "key" = 'tds.sections' AND jsonb_typeof("value") = 'object';
