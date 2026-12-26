CREATE TABLE construction_agreements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quotation_id uuid NOT NULL REFERENCES quotations(id),
  revision integer NOT NULL,
  basis text NOT NULL,
  draft jsonb NOT NULL,
  quote_snapshot jsonb NOT NULL,
  taxable_paise bigint NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT construction_agreements_quote_revision_unique UNIQUE (quotation_id, revision),
  CONSTRAINT construction_agreements_revision_check CHECK (revision > 0),
  CONSTRAINT construction_agreements_taxable_check CHECK (taxable_paise > 0 AND taxable_paise <= 10000000000000)
);
--> statement-breakpoint
CREATE TRIGGER construction_agreements_append_only
  BEFORE UPDATE OR DELETE ON construction_agreements
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();
--> statement-breakpoint
CREATE TRIGGER construction_agreements_no_truncate
  BEFORE TRUNCATE ON construction_agreements
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();
