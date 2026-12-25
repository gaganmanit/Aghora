-- Pass 11 review M-14: the RA bill rollback trap, as Pass 10's N-3 was for purchase bills. After 0126,
-- an image rolled back to Pass 10 knows nothing of ra_bills.posting_date. If it moves a draft's bill
-- date earlier, the posting date stayed behind, and Pass 10 then posted the journal on the bill date,
-- so the journal and posting_date disagree. This replaces 0126's fill function: as before, a missing
-- posting date is filled from the bill date, and one the check would refuse moves with the bill date.
-- Also, when the bill date changes, the posting date is unchanged and the bill was posted on its own
-- date, the posting date follows the bill date, unless the writer sets posting dates itself (this
-- pass's code sets aghora.ra_posting_date_aware for its transaction). A bill posted late keeps its
-- posting date. The function is replaced and the 0126 trigger made again on it, so the file runs on
-- its own. Re-runnable.
CREATE OR REPLACE FUNCTION ra_bills_fill_posting_date() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.posting_date IS NULL THEN
    NEW.posting_date := NEW.bill_date;
  ELSIF TG_OP = 'UPDATE' AND NEW.posting_date IS NOT DISTINCT FROM OLD.posting_date THEN
    IF NEW.posting_date < NEW.bill_date THEN
      NEW.posting_date := NEW.bill_date;
    ELSIF NEW.bill_date IS DISTINCT FROM OLD.bill_date
      AND OLD.posting_date = OLD.bill_date
      AND coalesce(current_setting('aghora.ra_posting_date_aware', true), '') <> 'on' THEN
      NEW.posting_date := NEW.bill_date;
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS ra_bills_fill_posting_date ON "ra_bills";
--> statement-breakpoint
CREATE TRIGGER ra_bills_fill_posting_date
  BEFORE INSERT OR UPDATE ON "ra_bills"
  FOR EACH ROW EXECUTE FUNCTION ra_bills_fill_posting_date();
