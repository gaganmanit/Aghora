-- Pass 9, 4.3 (research QA1): a handover issued while the client still owes money (due or not yet
-- demanded) records the owner's acknowledgement: the figure, the note and who acknowledged it. The
-- three are set together or not at all. Safe to re-run.
ALTER TABLE "handovers" ADD COLUMN IF NOT EXISTS "dues_ack_paise" bigint;--> statement-breakpoint
ALTER TABLE "handovers" ADD COLUMN IF NOT EXISTS "dues_ack_note" text;--> statement-breakpoint
ALTER TABLE "handovers" ADD COLUMN IF NOT EXISTS "dues_ack_by" uuid;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "handovers" ADD CONSTRAINT "handovers_dues_ack_by_users_id_fk" FOREIGN KEY ("dues_ack_by") REFERENCES "users"("id");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "handovers" DROP CONSTRAINT IF EXISTS "handovers_dues_ack_check";--> statement-breakpoint
ALTER TABLE "handovers" ADD CONSTRAINT "handovers_dues_ack_check" CHECK (
  ("dues_ack_paise" is null and "dues_ack_note" is null and "dues_ack_by" is null)
  or ("dues_ack_paise" > 0 and length(btrim(coalesce("dues_ack_note", ''))) > 0 and "dues_ack_by" is not null));
