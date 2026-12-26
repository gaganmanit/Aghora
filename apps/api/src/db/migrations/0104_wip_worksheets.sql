-- Pass 10, 2.5: work in progress at 31 March (percentage of completion; CA to confirm). Two
-- system accounts, each per project: 1196 "Unbilled work (work in progress)" under 1100 and 2180
-- "Billed ahead of work" under 2100. On a fresh database the seed adds them (the groups are seeded
-- after migrations run); here each is added where its group exists and neither the code nor the
-- system key is taken. wip_worksheets keeps one worksheet per year and booking: the typed cost to
-- finish, the figures behind it, and the draft journal with its 1 April reversal (both or neither).
-- Re-runnable.
INSERT INTO "accounts" ("code", "system_key", "name", "kind", "parent_id", "is_group", "requires_project")
SELECT '1196', '1196', 'Unbilled work (work in progress)', 'asset', g."id", false, true
FROM "accounts" g
WHERE g."system_key" = '1100'
  AND NOT EXISTS (SELECT 1 FROM "accounts" a WHERE a."code" = '1196' OR a."system_key" = '1196');--> statement-breakpoint
INSERT INTO "accounts" ("code", "system_key", "name", "kind", "parent_id", "is_group", "requires_project")
SELECT '2180', '2180', 'Billed ahead of work', 'liability', g."id", false, true
FROM "accounts" g
WHERE g."system_key" = '2100'
  AND NOT EXISTS (SELECT 1 FROM "accounts" a WHERE a."code" = '2180' OR a."system_key" = '2180');--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "wip_worksheets" (
  "fy" text NOT NULL,
  "booking_id" uuid NOT NULL REFERENCES "bookings"("id"),
  "to_finish_paise" bigint NOT NULL,
  "computed" jsonb NOT NULL,
  "voucher_id" uuid UNIQUE REFERENCES "vouchers"("id"),
  "reversal_voucher_id" uuid UNIQUE REFERENCES "vouchers"("id"),
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("fy", "booking_id"),
  CONSTRAINT "wip_worksheets_to_finish_check" CHECK ("to_finish_paise" >= 0),
  CONSTRAINT "wip_worksheets_pair_check" CHECK (("voucher_id" is null) = ("reversal_voucher_id" is null))
);
