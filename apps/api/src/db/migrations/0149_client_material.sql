-- Pass 12, 3.9: material the client supplies (tiles, sanitaryware), received, used, returned or broken, by quantity only.
CREATE TABLE IF NOT EXISTS "client_material_moves" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "booking_id" uuid NOT NULL REFERENCES "bookings"("id"),
  "project_id" uuid NOT NULL REFERENCES "projects"("id"),
  "material" text NOT NULL,
  "unit" text NOT NULL,
  "moved_on" date NOT NULL,
  "kind" text NOT NULL,
  "qty" numeric(14,3) NOT NULL,
  "photo_document_id" uuid REFERENCES "dms_documents"("id"),
  "note" text,
  "request_id" uuid, "request_fingerprint" text,
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "client_material_moves_kind_check" CHECK ("kind" in ('received','used','returned','broken')),
  CONSTRAINT "client_material_moves_qty_check" CHECK ("qty" > 0),
  CONSTRAINT "client_material_moves_photo_check" CHECK ("kind" not in ('received','broken') or "photo_document_id" is not null),
  CONSTRAINT "client_material_moves_request_check" CHECK (("request_id" is null and "request_fingerprint" is null) or ("request_id" is not null and "request_fingerprint" ~ '^[0-9a-f]{64}$'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "client_material_moves_request_unique" ON "client_material_moves" ("created_by", "request_id") WHERE "request_id" is not null;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "client_material_moves_booking_idx" ON "client_material_moves" ("booking_id", "moved_on");
