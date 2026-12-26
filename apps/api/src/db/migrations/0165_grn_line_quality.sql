-- Pass 13, 1.6: brand, grade, batch and test certificate on deliveries of items that need one.
ALTER TABLE "items" ADD COLUMN IF NOT EXISTS "needs_certificate" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE "grn_lines" ADD COLUMN IF NOT EXISTS "brand" text;
--> statement-breakpoint
ALTER TABLE "grn_lines" ADD COLUMN IF NOT EXISTS "grade" text;
--> statement-breakpoint
ALTER TABLE "grn_lines" ADD COLUMN IF NOT EXISTS "batch" text;
--> statement-breakpoint
ALTER TABLE "grn_lines" ADD COLUMN IF NOT EXISTS "certificate_file_id" uuid;
--> statement-breakpoint
ALTER TABLE "grn_lines" ADD COLUMN IF NOT EXISTS "no_certificate_reason" text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "pour_grn_lines" (
  "sample_id" uuid NOT NULL REFERENCES "concrete_cube_samples"("id"),
  "grn_line_id" uuid NOT NULL REFERENCES "grn_lines"("id"),
  PRIMARY KEY ("sample_id","grn_line_id")
);
