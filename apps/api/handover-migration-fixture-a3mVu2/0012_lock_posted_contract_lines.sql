-- Hand-written: once a measurement book is verified (posted) or an RA bill is posted, their
-- lines are the record the money rests on. Changing them is refused in the database too;
-- corrections are a new measurement (deduction rows) or a cancelled and re-raised bill.
CREATE FUNCTION reject_locked_child() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_status text;
  parent_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    parent_id := (to_jsonb(OLD) ->> TG_ARGV[1])::uuid;
  ELSE
    parent_id := (to_jsonb(NEW) ->> TG_ARGV[1])::uuid;
  END IF;
  EXECUTE format('SELECT status FROM %I WHERE id = $1', TG_ARGV[0]) INTO parent_status USING parent_id;
  IF parent_status IN ('posted', 'cancelled') THEN
    RAISE EXCEPTION '% rows of a % document are locked', TG_TABLE_NAME, parent_status;
  END IF;
  IF TG_OP = 'UPDATE' AND (to_jsonb(OLD) ->> TG_ARGV[1]) IS DISTINCT FROM (to_jsonb(NEW) ->> TG_ARGV[1]) THEN
    EXECUTE format('SELECT status FROM %I WHERE id = $1', TG_ARGV[0]) INTO parent_status USING (to_jsonb(OLD) ->> TG_ARGV[1])::uuid;
    IF parent_status IN ('posted', 'cancelled') THEN
      RAISE EXCEPTION '% rows of a % document are locked', TG_TABLE_NAME, parent_status;
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER measurement_lines_locked
  BEFORE INSERT OR UPDATE OR DELETE ON measurement_lines
  FOR EACH ROW EXECUTE FUNCTION reject_locked_child('measurement_books', 'mb_id');
--> statement-breakpoint
CREATE TRIGGER ra_bill_lines_locked
  BEFORE INSERT OR UPDATE OR DELETE ON ra_bill_lines
  FOR EACH ROW EXECUTE FUNCTION reject_locked_child('ra_bills', 'ra_bill_id');
--> statement-breakpoint
CREATE TRIGGER ra_bill_deductions_locked
  BEFORE INSERT OR UPDATE OR DELETE ON ra_bill_deductions
  FOR EACH ROW EXECUTE FUNCTION reject_locked_child('ra_bills', 'ra_bill_id');
