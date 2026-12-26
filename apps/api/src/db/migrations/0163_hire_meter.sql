-- Pass 13, 1.4: hire by the hour or by the trip, with the site's meter readings.
ALTER TABLE "equipment_hires" DROP CONSTRAINT IF EXISTS "equipment_hires_rate_per_check";
--> statement-breakpoint
ALTER TABLE "equipment_hires" ADD CONSTRAINT "equipment_hires_rate_per_check" CHECK ("rate_per" in ('day','month','hour','trip'));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hire_meter_logs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "hire_id" uuid NOT NULL REFERENCES "equipment_hires"("id"),
  "date" date NOT NULL,
  "meter_start" numeric(12,1),
  "meter_end" numeric(12,1),
  "trips" integer,
  "idle_hours" numeric(6,1),
  "note" text,
  "request_id" uuid,
  "request_fingerprint" text,
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "hire_meter_logs_reading_check" CHECK ((("meter_start" is not null and "meter_end" is not null and "meter_end" >= "meter_start") and "trips" is null) or ("meter_start" is null and "meter_end" is null and "trips" > 0)),
  CONSTRAINT "hire_meter_logs_idle_check" CHECK ("idle_hours" is null or "idle_hours" >= 0),
  CONSTRAINT "hire_meter_logs_request_check" CHECK (("request_id" is null and "request_fingerprint" is null) or ("request_id" is not null and "request_fingerprint" ~ '^[0-9a-f]{64}$'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "hire_meter_logs_day_unique" ON "hire_meter_logs" ("hire_id","date");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "hire_meter_logs_request_unique" ON "hire_meter_logs" ("created_by","request_id") WHERE "request_id" is not null;
