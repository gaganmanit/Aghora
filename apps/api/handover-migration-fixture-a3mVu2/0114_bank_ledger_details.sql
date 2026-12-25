-- Pass 11, 1.2: a bank ledger added from the screen keeps the account's IFSC and the last digits
-- of its number, so the same account is not added twice. Both optional. Re-runnable.
ALTER TABLE "accounts" ADD COLUMN IF NOT EXISTS "bank_ifsc" text;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN IF NOT EXISTS "bank_last_digits" text;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "accounts" ADD CONSTRAINT "accounts_bank_ifsc_check" CHECK ("bank_ifsc" is null or "bank_ifsc" ~ '^[A-Z]{4}0[A-Z0-9]{6}$');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "accounts" ADD CONSTRAINT "accounts_bank_last_digits_check" CHECK ("bank_last_digits" is null or "bank_last_digits" ~ '^[0-9]{4,6}$');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
