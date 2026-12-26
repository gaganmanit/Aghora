-- Pass 8, 3.3: a posted hire bill linked to the hire it is for, with the part of the bill that is
-- for this hire, so the hire shows what was billed against the expected charge.
CREATE TABLE IF NOT EXISTS "equipment_hire_bills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"hire_id" uuid NOT NULL REFERENCES "equipment_hires"("id"),
	"purchase_bill_id" uuid NOT NULL REFERENCES "purchase_bills"("id"),
	"amount_paise" bigint NOT NULL,
	"created_by" uuid NOT NULL REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "equipment_hire_bills_amount_check" CHECK ("amount_paise" > 0),
	CONSTRAINT "equipment_hire_bills_unique" UNIQUE ("hire_id", "purchase_bill_id")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "equipment_hire_bills_bill_idx" ON "equipment_hire_bills" ("purchase_bill_id");
