-- Hand-written: ledger and audit integrity triggers (registered in meta/_journal.json).

-- 1. Append-only tables. Any UPDATE or DELETE statement is rejected, even one that
--    matches no rows. Corrections are made by posting reversal entries.
CREATE FUNCTION reject_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER journal_entries_append_only
  BEFORE UPDATE OR DELETE ON journal_entries
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();
--> statement-breakpoint
CREATE TRIGGER journal_lines_append_only
  BEFORE UPDATE OR DELETE ON journal_lines
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();
--> statement-breakpoint
CREATE TRIGGER audit_log_append_only
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();
--> statement-breakpoint

-- 2. Double-entry balance, checked at COMMIT (deferred) so an entry and its lines can
--    be inserted in any order within one transaction. Every entry must have at least
--    two lines and sum(debit_paise) = sum(credit_paise). Fired by each new line and by
--    each new entry (so an entry with no lines is rejected too).
CREATE FUNCTION journal_entry_check_balanced() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_entry_id uuid;
  v_entry_no text;
  v_lines bigint;
  v_debit numeric;
  v_credit numeric;
BEGIN
  IF TG_TABLE_NAME = 'journal_entries' THEN
    v_entry_id := NEW.id;
  ELSE
    v_entry_id := NEW.entry_id;
  END IF;

  SELECT count(*), coalesce(sum(debit_paise), 0), coalesce(sum(credit_paise), 0)
    INTO v_lines, v_debit, v_credit
    FROM journal_lines
   WHERE entry_id = v_entry_id;

  SELECT entry_no INTO v_entry_no FROM journal_entries WHERE id = v_entry_id;

  IF v_lines < 2 THEN
    RAISE EXCEPTION 'journal entry % must have at least 2 lines (has %)', v_entry_no, v_lines
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_debit <> v_credit THEN
    RAISE EXCEPTION 'journal entry % is unbalanced: debit % paise, credit % paise',
      v_entry_no, v_debit, v_credit
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER journal_lines_balanced
  AFTER INSERT ON journal_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION journal_entry_check_balanced();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER journal_entries_balanced
  AFTER INSERT ON journal_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION journal_entry_check_balanced();
