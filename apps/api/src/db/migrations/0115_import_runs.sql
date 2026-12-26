-- Pass 11, 1.6: every list brought in (items, parties, labourers, opening stock, a rate card) is
-- run once per request id: a retry of the same list answers what the first run answered, and a
-- changed list under the same id is refused. Re-runnable.
CREATE TABLE IF NOT EXISTS "import_runs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "kind" text NOT NULL,
  "scope" text,
  "request_id" uuid NOT NULL,
  "request_fingerprint" text NOT NULL,
  "rows_total" integer NOT NULL,
  "rows_added" integer NOT NULL,
  "rows_skipped" integer NOT NULL,
  "result" jsonb NOT NULL,
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "import_runs_kind_check" CHECK ("kind" in ('items','parties','labourers','opening_stock','rate_card')),
  CONSTRAINT "import_runs_fingerprint_check" CHECK ("request_fingerprint" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "import_runs_counts_check" CHECK ("rows_added" >= 0 and "rows_skipped" >= 0 and "rows_added" + "rows_skipped" <= "rows_total")
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "import_runs_request_unique" ON "import_runs" ("created_by", "request_id");
