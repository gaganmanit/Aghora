-- Pass 10, 1.8: balance confirmations as on a date (31 March). The books' figure is stored when the
-- reply is recorded, so a later back-dated entry shows the confirmation as changed since. Re-runnable.
CREATE TABLE IF NOT EXISTS "balance_confirmations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "party_id" uuid NOT NULL REFERENCES "parties"("id"),
  "as_of" date NOT NULL,
  "balance_paise" bigint NOT NULL,
  "retention_paise" bigint NOT NULL DEFAULT 0,
  "status" text NOT NULL,
  "reply_document_id" uuid REFERENCES "dms_documents"("id"),
  "note" text,
  "recorded_by" uuid NOT NULL REFERENCES "users"("id"),
  "recorded_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "balance_confirmations_status_check" CHECK ("status" in ('confirmed','differs')),
  CONSTRAINT "balance_confirmations_reply_check" CHECK ("status" <> 'confirmed' or "reply_document_id" is not null),
  CONSTRAINT "balance_confirmations_note_check" CHECK ("status" <> 'differs' or length(btrim(coalesce("note", ''))) >= 3),
  CONSTRAINT "balance_confirmations_unique" UNIQUE ("party_id", "as_of")
);
