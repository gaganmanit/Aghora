-- Hand-written: a lead's activity log is append-only, like the journal and the stock ledger.
CREATE TRIGGER lead_activities_append_only
  BEFORE UPDATE OR DELETE ON lead_activities
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();
--> statement-breakpoint
CREATE TRIGGER lead_activities_no_truncate
  BEFORE TRUNCATE ON lead_activities
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();
