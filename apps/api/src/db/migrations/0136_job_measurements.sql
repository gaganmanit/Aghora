-- Pass 12, 1.4 and 1.5: the client's measurement book against the job's lines. A sheet is recorded on
-- site with a photo, verified by an owner or a manager who did not make it (JM/{fy}/{seq}), and may then
-- carry the client's signed copy, filed in Documents. No money is stored here: bills read the job's
-- lines. Add-only: two new tables. Re-runnable.
CREATE TABLE IF NOT EXISTS "job_measurements" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "doc_no" text,
  "booking_id" uuid NOT NULL,
  "project_id" uuid NOT NULL,
  "measured_on" date NOT NULL,
  "note" text,
  "status" text DEFAULT 'draft' NOT NULL,
  "verified_at" timestamp with time zone,
  "signed_document_id" uuid,
  "signed_by" uuid,
  "signed_at" timestamp with time zone,
  "request_id" uuid,
  "request_fingerprint" text,
  "created_by" uuid NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "job_measurements_doc_no_unique" UNIQUE ("doc_no")
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "job_measurements" ADD CONSTRAINT "job_measurements_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "job_measurements" ADD CONSTRAINT "job_measurements_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "job_measurements" ADD CONSTRAINT "job_measurements_signed_document_id_dms_documents_id_fk" FOREIGN KEY ("signed_document_id") REFERENCES "public"."dms_documents"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "job_measurements" ADD CONSTRAINT "job_measurements_signed_by_users_id_fk" FOREIGN KEY ("signed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "job_measurements" ADD CONSTRAINT "job_measurements_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "job_measurements" ADD CONSTRAINT "job_measurements_status_check" CHECK ("status" in ('draft','submitted','verified','posted','cancelled'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "job_measurements" ADD CONSTRAINT "job_measurements_numbered_check" CHECK ("status" <> 'posted' or ("doc_no" is not null and "verified_at" is not null));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "job_measurements" ADD CONSTRAINT "job_measurements_signed_check" CHECK ((("signed_document_id" is null) = ("signed_at" is null)) and (("signed_at" is null) = ("signed_by" is null)) and ("signed_document_id" is null or "status" = 'posted'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "job_measurements" ADD CONSTRAINT "job_measurements_request_check" CHECK (("request_id" is null and "request_fingerprint" is null) or ("request_id" is not null and "request_fingerprint" ~ '^[0-9a-f]{64}$'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "job_measurements_request_unique" ON "job_measurements" ("created_by", "request_id") WHERE "request_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_measurements_booking_idx" ON "job_measurements" ("booking_id", "status");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "job_measurement_rows" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "measurement_id" uuid NOT NULL,
  "row_no" integer NOT NULL,
  "job_line_id" uuid NOT NULL,
  "place" text,
  "nos" numeric(12, 3) DEFAULT '1' NOT NULL,
  "length" numeric(12, 3),
  "breadth" numeric(12, 3),
  "height" numeric(12, 3),
  "qty" numeric(14, 3) NOT NULL,
  "deduction" boolean DEFAULT false NOT NULL,
  CONSTRAINT "job_measurement_rows_row_unique" UNIQUE ("measurement_id", "row_no")
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "job_measurement_rows" ADD CONSTRAINT "job_measurement_rows_measurement_id_job_measurements_id_fk" FOREIGN KEY ("measurement_id") REFERENCES "public"."job_measurements"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "job_measurement_rows" ADD CONSTRAINT "job_measurement_rows_job_line_id_job_lines_id_fk" FOREIGN KEY ("job_line_id") REFERENCES "public"."job_lines"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "job_measurement_rows" ADD CONSTRAINT "job_measurement_rows_sign_check" CHECK (("deduction" and "qty" < 0) or (not "deduction" and "qty" > 0));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_measurement_rows_line_idx" ON "job_measurement_rows" ("job_line_id");
