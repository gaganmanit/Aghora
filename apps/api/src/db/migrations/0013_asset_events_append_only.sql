-- Hand-written: an asset's history is append-only, like the stock ledger.
CREATE TRIGGER site_asset_events_append_only
  BEFORE UPDATE OR DELETE ON site_asset_events
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();
--> statement-breakpoint
CREATE TRIGGER site_asset_events_no_truncate
  BEFORE TRUNCATE ON site_asset_events
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();
