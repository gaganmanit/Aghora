ALTER TABLE "site_assets" ADD COLUMN "cost_in_books" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Assets taken from site stock and capitalised were posted to 1210 / 1220.
UPDATE "site_assets" SET "cost_in_books" = true WHERE "source" = 'site_stock' AND "capitalised" AND "journal_entry_id" IS NOT NULL;--> statement-breakpoint
-- Direct entries linked to a posted bill with a line on the asset's ledger.
UPDATE "site_assets" a SET "cost_in_books" = true
WHERE a."source" = 'direct' AND a."capitalised" AND a."purchase_bill_id" IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM "purchase_bills" b
    JOIN "purchase_bill_lines" l ON l."bill_id" = b."id"
    JOIN "accounts" ac ON ac."id" = l."account_id"
    WHERE b."id" = a."purchase_bill_id" AND b."status" = 'posted'
      AND ac."system_key" = CASE a."category" WHEN 'machinery' THEN '1210' ELSE '1220' END
  );
