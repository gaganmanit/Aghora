-- Pass 10, 1.1 (research P1): a supplier bill dated in a locked month is posted on the first open day.
-- The bill date stays as printed (duplicate rule, GSTR-2B, Rule 37, MSME and ageing); the books take
-- the bill on its posting date. Existing bills are posted on their bill date. Safe to re-run.
ALTER TABLE "purchase_bills" ADD COLUMN IF NOT EXISTS "posting_date" date;
--> statement-breakpoint
UPDATE "purchase_bills" SET "posting_date" = "bill_date" WHERE "posting_date" IS NULL;
--> statement-breakpoint
ALTER TABLE "purchase_bills" ALTER COLUMN "posting_date" SET NOT NULL;
--> statement-breakpoint
-- guarded: the books never take a bill before its own date
ALTER TABLE "purchase_bills" DROP CONSTRAINT IF EXISTS "purchase_bills_posting_date_check";
--> statement-breakpoint
ALTER TABLE "purchase_bills" ADD CONSTRAINT "purchase_bills_posting_date_check" CHECK ("posting_date" >= "bill_date");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "purchase_bills_posting_date_idx" ON "purchase_bills" ("posting_date");
