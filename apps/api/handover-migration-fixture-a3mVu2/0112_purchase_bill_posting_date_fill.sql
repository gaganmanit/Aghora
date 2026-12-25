-- Pass 10 review M-14: keeps the Pass 9 image able to save purchase bills after 0094, so a rollback of
-- the image without restoring the database still works. Pass 9 code does not know posting_date: a new
-- bill without one is posted on its bill date, and a bill date edited past an unchanged posting date
-- moves the posting date with it (as Pass 10 does for a bill not posted late). A row that Pass 10
-- writes is never changed: the trigger only fills a missing date or one the check would refuse.
-- Re-runnable.
CREATE OR REPLACE FUNCTION purchase_bills_fill_posting_date() RETURNS trigger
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
DROP TRIGGER IF EXISTS purchase_bills_fill_posting_date ON "purchase_bills";
--> statement-breakpoint
CREATE TRIGGER purchase_bills_fill_posting_date
  BEFORE INSERT OR UPDATE ON "purchase_bills"
  FOR EACH ROW EXECUTE FUNCTION purchase_bills_fill_posting_date();
