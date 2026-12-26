-- Pass 11, 3.7 (research R4, U11): the office gives a site its float (a contra voucher, Dr Site
-- Imprest 1160 for the site, Cr cash or bank). One row per request id, so a retried tap returns the
-- first voucher and never drafts a second. Re-runnable.
CREATE TABLE IF NOT EXISTS "site_float_requests" (
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "request_id" uuid NOT NULL,
  "request_fingerprint" text NOT NULL,
  "voucher_id" uuid NOT NULL UNIQUE REFERENCES "vouchers"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("created_by", "request_id"),
  CONSTRAINT "site_float_requests_fingerprint_check" CHECK ("request_fingerprint" ~ '^[0-9a-f]{64}$')
);
