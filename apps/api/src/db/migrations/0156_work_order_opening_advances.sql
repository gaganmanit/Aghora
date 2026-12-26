-- Pass 12, 4.3 (Pass 11 review M-5, second half): an advance paid to a contractor before the ERP, in
-- the posted opening, applied to one of his work orders and recovered from its RA bills. The voucher,
-- the opening and its journal entry are not changed. Add-only; runs twice.
CREATE TABLE IF NOT EXISTS "work_order_opening_advances" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "work_order_id" uuid NOT NULL REFERENCES "work_orders"("id"),
  "opening_row_id" uuid NOT NULL REFERENCES "opening_balance_rows"("id"),
  "amount_paise" bigint NOT NULL,
  "recovery_bps" integer NOT NULL,
  "applied_by" uuid NOT NULL REFERENCES "users"("id"),
  "applied_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "work_order_opening_advances_amount_check" CHECK ("amount_paise" > 0 and "recovery_bps" between 1 and 10000)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "work_order_opening_advances_order_idx" ON "work_order_opening_advances" ("work_order_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "work_order_opening_advances_row_idx" ON "work_order_opening_advances" ("opening_row_id");
