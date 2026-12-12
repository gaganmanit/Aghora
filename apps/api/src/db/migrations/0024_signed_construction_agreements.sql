-- Paper signatures are verified by an approver. Keep the exact file in the same transaction
-- as the evidence, the booking and commission eligibility, including in pg_dump backups.
CREATE TABLE signed_construction_agreements (
  booking_id uuid PRIMARY KEY REFERENCES bookings(id),
  quotation_id uuid NOT NULL REFERENCES quotations(id),
  quotation_version integer NOT NULL CHECK (quotation_version > 0),
  agreement_revision integer NOT NULL CHECK (agreement_revision >= 0),
  tier text NOT NULL CHECK (tier IN ('essential','smart','premium')),
  taxable_paise bigint NOT NULL CHECK (taxable_paise > 0),
  client_signer text NOT NULL CHECK (length(btrim(client_signer)) BETWEEN 1 AND 150),
  aghora_signer text NOT NULL CHECK (length(btrim(aghora_signer)) BETWEEN 1 AND 150),
  client_signed_on date NOT NULL,
  aghora_signed_on date NOT NULL,
  recorded_by uuid NOT NULL REFERENCES users(id),
  recorder_name text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  pdf bytea NOT NULL,
  bytes integer NOT NULL CHECK (bytes BETWEEN 1 AND 15728640 AND bytes = octet_length(pdf)),
  sha256 text NOT NULL CONSTRAINT signed_construction_agreements_digest_unique UNIQUE,
  CONSTRAINT signed_construction_agreements_digest_check CHECK (sha256 = encode(sha256(pdf),'hex'))
);
--> statement-breakpoint
CREATE TRIGGER signed_construction_agreements_append_only
  BEFORE UPDATE OR DELETE ON signed_construction_agreements
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();
--> statement-breakpoint
CREATE TRIGGER signed_construction_agreements_no_truncate
  BEFORE TRUNCATE ON signed_construction_agreements
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();
