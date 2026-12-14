-- An owner can withdraw a wrongly uploaded signed agreement PDF (code check 14 Dec 2026, M-8).
-- Signed copies stay append-only: no row is updated or deleted. A withdrawal is its own
-- append-only row with a reason. A booking's signed copy is its one copy without a
-- withdrawal, so a corrected copy can be recorded after a withdrawal.
-- Adding a column and changing the key are not UPDATE or DELETE statements, so the
-- append-only triggers on signed_construction_agreements do not fire.
ALTER TABLE "signed_construction_agreements" ADD COLUMN "id" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "signed_construction_agreements" DROP CONSTRAINT "signed_construction_agreements_pkey";--> statement-breakpoint
ALTER TABLE "signed_construction_agreements" ADD CONSTRAINT "signed_construction_agreements_pkey" PRIMARY KEY ("id");--> statement-breakpoint
CREATE INDEX "signed_construction_agreements_booking_idx" ON "signed_construction_agreements" USING btree ("booking_id","recorded_at");--> statement-breakpoint
CREATE TABLE "signed_agreement_withdrawals" (
	"signed_agreement_id" uuid PRIMARY KEY NOT NULL,
	"booking_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"withdrawn_by" uuid NOT NULL,
	"withdrawn_by_name" text NOT NULL,
	"withdrawn_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "signed_agreement_withdrawals_reason_check" CHECK (length(btrim("signed_agreement_withdrawals"."reason")) between 5 and 500)
);
--> statement-breakpoint
ALTER TABLE "signed_agreement_withdrawals" ADD CONSTRAINT "signed_agreement_withdrawals_signed_agreement_id_signed_construction_agreements_id_fk" FOREIGN KEY ("signed_agreement_id") REFERENCES "public"."signed_construction_agreements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signed_agreement_withdrawals" ADD CONSTRAINT "signed_agreement_withdrawals_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signed_agreement_withdrawals" ADD CONSTRAINT "signed_agreement_withdrawals_withdrawn_by_users_id_fk" FOREIGN KEY ("withdrawn_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "signed_agreement_withdrawals_booking_idx" ON "signed_agreement_withdrawals" USING btree ("booking_id");--> statement-breakpoint
CREATE TRIGGER signed_agreement_withdrawals_append_only
  BEFORE UPDATE OR DELETE ON signed_agreement_withdrawals
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();--> statement-breakpoint
CREATE TRIGGER signed_agreement_withdrawals_no_truncate
  BEFORE TRUNCATE ON signed_agreement_withdrawals
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();
