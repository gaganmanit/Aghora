-- Pass 10, 1.7: depreciation at the year end. Account 5970 "Depreciation" takes the year's charge,
-- credited straight to each asset ledger (written-down value); depreciation_runs keeps one journal
-- per financial year with the sheet behind it. On a fresh database the seed adds 5970 (the 5000
-- group is seeded after migrations run); here it is added where the group exists and neither the
-- code nor the system key is taken. Re-runnable.
INSERT INTO "accounts" ("code", "system_key", "name", "kind", "parent_id", "is_group")
SELECT '5970', '5970', 'Depreciation', 'expense', g."id", false
FROM "accounts" g
WHERE g."system_key" = '5000'
  AND NOT EXISTS (SELECT 1 FROM "accounts" a WHERE a."code" = '5970' OR a."system_key" = '5970');--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "depreciation_runs" (
  "fy" text PRIMARY KEY,
  "voucher_id" uuid NOT NULL UNIQUE REFERENCES "vouchers"("id"),
  "computed" jsonb NOT NULL,
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now()
);
