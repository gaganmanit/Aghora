-- Pass 12 review I-2: the demands that signing a works final account raised for agreed lump-sum
-- extras not yet demanded, so reopening the account discards them with its final bill.
CREATE TABLE IF NOT EXISTS "works_final_account_extras" (
  "final_account_id" uuid NOT NULL REFERENCES "works_final_accounts"("id"),
  "extra_id" uuid NOT NULL REFERENCES "booking_extras"("id"),
  "sales_invoice_id" uuid NOT NULL UNIQUE REFERENCES "sales_invoices"("id"),
  PRIMARY KEY ("final_account_id", "sales_invoice_id")
);
