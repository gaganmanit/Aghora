-- Pass 8, 1.4: partners' year-end entries. Account 3300 "Profit transferred to partners" takes
-- each year's profit after interest and remuneration as it is credited to the partners' current
-- accounts; partner_year_ends keeps one journal per financial year with the working behind it.
-- On a fresh database the seed adds 3300 (the 3000 group is seeded after migrations run); here it
-- is added where the group exists and neither the code nor the system key is taken. Re-runnable.
INSERT INTO "accounts" ("code", "system_key", "name", "kind", "parent_id", "is_group")
SELECT '3300', '3300', 'Profit transferred to partners', 'equity', g."id", false
FROM "accounts" g
WHERE g."system_key" = '3000'
  AND NOT EXISTS (SELECT 1 FROM "accounts" a WHERE a."code" = '3300' OR a."system_key" = '3300');--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "partner_year_ends" (
  "fy" text PRIMARY KEY,
  "voucher_id" uuid NOT NULL UNIQUE REFERENCES "vouchers"("id"),
  "computed" jsonb NOT NULL,
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now()
);
