-- Pass 13, 2.4 (research B2): what a client said on a call about an unpaid demand, with an
-- optional promised date and amount and the next call date. Notes are never edited; a new note
-- supersedes the last. A broken promise is reminded to the note's maker, then the rule's levels.
-- Only adds; runs twice.
CREATE TABLE IF NOT EXISTS "collection_notes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "sales_invoice_id" uuid NOT NULL REFERENCES "sales_invoices"("id"),
  "note" text NOT NULL,
  "promised_on" date,
  "promised_paise" bigint,
  "next_call_on" date,
  "request_id" uuid,
  "request_fingerprint" text,
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "collection_notes_promise_check" CHECK (("promised_on" is null) = ("promised_paise" is null) and ("promised_paise" is null or "promised_paise" > 0)),
  CONSTRAINT "collection_notes_request_check" CHECK (("request_id" is null and "request_fingerprint" is null) or ("request_id" is not null and "request_fingerprint" ~ '^[0-9a-f]{64}$'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "collection_notes_invoice_idx" ON "collection_notes" ("sales_invoice_id","created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "collection_notes_request_unique" ON "collection_notes" ("created_by","request_id") WHERE "request_id" is not null;
--> statement-breakpoint
INSERT INTO "escalation_rules" ("name","source","level1_hours","level2_hours","level3_hours","level1_role","level2_role","level3_role")
SELECT 'Promised payment not received', 'promise_to_pay_due', 48, 120, 240, 'accountant', 'manager', 'owner'
WHERE NOT EXISTS (SELECT 1 FROM "escalation_rules" WHERE "source" = 'promise_to_pay_due');
