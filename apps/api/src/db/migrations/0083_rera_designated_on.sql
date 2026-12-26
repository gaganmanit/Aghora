-- Pass 9, 2.6: the RERA account counts money from the day it was designated (owner decision 2).
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "rera_account_from" date;--> statement-breakpoint
-- An account already chosen dates from the audit row that chose it (India date), or today if none.
UPDATE "projects" p SET "rera_account_from" = coalesce(
  (SELECT max((a."at" AT TIME ZONE 'Asia/Kolkata')::date) FROM "audit_log" a
    WHERE a."entity" = 'projects' AND a."entity_id" = p."id"::text AND a."action" = 'rera'
      AND a."after"->>'reraAccountId' = p."rera_account_id"::text
      AND (a."before"->>'reraAccountId') IS DISTINCT FROM (a."after"->>'reraAccountId')),
  (now() AT TIME ZONE 'Asia/Kolkata')::date)
WHERE p."rera_account_id" IS NOT NULL AND p."rera_account_from" IS NULL;
