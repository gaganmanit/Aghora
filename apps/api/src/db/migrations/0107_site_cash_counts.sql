-- Pass 10, 3.5: a count of the cash at a site against the books. A count records and never
-- posts; the accountant books any shortage or excess with an ordinary voucher. The book figure is
-- read by the server when the count is saved. A difference needs a reason. A phone's retry with
-- the same request id returns the first count. Re-runnable.
CREATE TABLE IF NOT EXISTS "site_cash_counts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "project_id" uuid NOT NULL REFERENCES "projects"("id"),
  "counted_on" date NOT NULL,
  "book_paise" bigint NOT NULL,
  "counted_paise" bigint NOT NULL,
  "difference_paise" bigint NOT NULL,
  "reason" text,
  "request_id" uuid, "request_fingerprint" text,
  "counted_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "site_cash_counts_counted_check" CHECK ("counted_paise" >= 0),
  CONSTRAINT "site_cash_counts_difference_check" CHECK ("difference_paise" = "counted_paise" - "book_paise"),
  CONSTRAINT "site_cash_counts_reason_check" CHECK ("difference_paise" = 0 or length(btrim(coalesce("reason", ''))) >= 5),
  CONSTRAINT "site_cash_counts_request_check" CHECK (("request_id" is null and "request_fingerprint" is null) or ("request_id" is not null and "request_fingerprint" ~ '^[0-9a-f]{64}$'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "site_cash_counts_request_unique" ON "site_cash_counts" ("counted_by", "request_id") WHERE "request_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "site_cash_counts_project_idx" ON "site_cash_counts" ("project_id", "counted_on");
