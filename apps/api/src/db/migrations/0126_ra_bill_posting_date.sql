-- Pass 11, 3.8 (carry-over from Passes 9 and 10): an RA bill dated in a locked month is posted on
-- the first open day, as 0094 and 0112 did for supplier bills. The bill date stays as printed (MSME
-- due dates, ageing, the print); the books and the GST working take the posting date. Existing bills
-- are posted on their bill date. The trigger keeps an older image able to save RA bills after this
-- migration (a rollback of the image without restoring the database). Re-runnable.
ALTER TABLE "ra_bills" ADD COLUMN IF NOT EXISTS "posting_date" date;
--> statement-breakpoint
UPDATE "ra_bills" SET "posting_date" = "bill_date" WHERE "posting_date" IS NULL;
--> statement-breakpoint
ALTER TABLE "ra_bills" ALTER COLUMN "posting_date" SET NOT NULL;
--> statement-breakpoint
-- guarded: the books never take a bill before its own date
ALTER TABLE "ra_bills" DROP CONSTRAINT IF EXISTS "ra_bills_posting_date_check";
--> statement-breakpoint
ALTER TABLE "ra_bills" ADD CONSTRAINT "ra_bills_posting_date_check" CHECK ("posting_date" >= "bill_date");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ra_bills_posting_date_idx" ON "ra_bills" ("posting_date");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION ra_bills_fill_posting_date() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.posting_date IS NULL THEN
    NEW.posting_date := NEW.bill_date;
  ELSIF TG_OP = 'UPDATE' AND NEW.posting_date IS NOT DISTINCT FROM OLD.posting_date AND NEW.posting_date < NEW.bill_date THEN
    NEW.posting_date := NEW.bill_date;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS ra_bills_fill_posting_date ON "ra_bills";
--> statement-breakpoint
CREATE TRIGGER ra_bills_fill_posting_date
  BEFORE INSERT OR UPDATE ON "ra_bills"
  FOR EACH ROW EXECUTE FUNCTION ra_bills_fill_posting_date();
