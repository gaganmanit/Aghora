-- Pass 7, 3.4: an issued purchase order can be changed with a reason and a fresh approval.
-- The proposed change waits on the order (pending_amendment) until an approver accepts it;
-- each accepted change is kept, numbered, in purchase_order_amendments (append-only).
ALTER TABLE "purchase_orders" ADD COLUMN "amendment_no" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD COLUMN "pending_amendment" jsonb;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_amendment_no_check" CHECK ("purchase_orders"."amendment_no" >= 0);--> statement-breakpoint
CREATE TABLE "purchase_order_amendments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"po_id" uuid NOT NULL REFERENCES "purchase_orders"("id"),
	"amendment_no" integer NOT NULL,
	"reason" text NOT NULL,
	"before" jsonb NOT NULL,
	"after" jsonb NOT NULL,
	"old_total_paise" bigint NOT NULL,
	"new_total_paise" bigint NOT NULL,
	"created_by" uuid NOT NULL REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_by" uuid NOT NULL REFERENCES "users"("id"),
	"approved_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_order_amendments_po_no_unique" UNIQUE ("po_id", "amendment_no"),
	CONSTRAINT "purchase_order_amendments_no_check" CHECK ("amendment_no" >= 1),
	CONSTRAINT "purchase_order_amendments_reason_check" CHECK (length(trim("reason")) >= 5)
);--> statement-breakpoint
CREATE TRIGGER purchase_order_amendments_append_only
  BEFORE UPDATE OR DELETE ON purchase_order_amendments
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();
