-- Pass 9, 4.5 (research D1): the quarterly TDS statement (26Q) and invoice furnishing (IFF) can be
-- marked filed, and a filing may be for a financial-year quarter (YYYY-Qn) as well as a month.
-- Existing rows (monthly GSTR-1, GSTR-3B and TDS deposits) pass both checks unchanged. Safe to re-run.
ALTER TABLE "compliance_filings" DROP CONSTRAINT IF EXISTS "compliance_filings_kind_check";--> statement-breakpoint
ALTER TABLE "compliance_filings" ADD CONSTRAINT "compliance_filings_kind_check" CHECK ("kind" in ('gstr1', 'gstr3b', 'tds_deposit', 'tds_return', 'iff'));--> statement-breakpoint
ALTER TABLE "compliance_filings" DROP CONSTRAINT IF EXISTS "compliance_filings_period_check";--> statement-breakpoint
ALTER TABLE "compliance_filings" ADD CONSTRAINT "compliance_filings_period_check" CHECK ("period" ~ '^[0-9]{4}-(0[1-9]|1[0-2]|Q[1-4])$');
