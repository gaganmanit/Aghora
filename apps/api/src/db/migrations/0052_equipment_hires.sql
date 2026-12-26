-- Pass 7, 4.2: machinery and shuttering hired for a site, by the day or the month. The site
-- records the on-hire and off-hire dates; the office sees days on hire and the expected charge
-- to check the hire bill against. A new table: no existing rows change.
CREATE TABLE "equipment_hires" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL REFERENCES "projects"("id"),
	"party_id" uuid NOT NULL REFERENCES "parties"("id"),
	"description" text NOT NULL,
	"qty" numeric(14, 3) DEFAULT 1 NOT NULL,
	"rate_paise" bigint NOT NULL,
	"rate_per" text NOT NULL,
	"on_hire" date NOT NULL,
	"off_hire" date,
	"note" text,
	"created_by" uuid NOT NULL REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "equipment_hires_description_check" CHECK (length(trim("description")) >= 2),
	CONSTRAINT "equipment_hires_qty_check" CHECK ("qty" > 0),
	CONSTRAINT "equipment_hires_rate_check" CHECK ("rate_paise" > 0),
	CONSTRAINT "equipment_hires_rate_per_check" CHECK ("rate_per" in ('day', 'month')),
	CONSTRAINT "equipment_hires_dates_check" CHECK ("off_hire" is null or "off_hire" >= "on_hire")
);--> statement-breakpoint
CREATE INDEX "equipment_hires_project_idx" ON "equipment_hires" ("project_id");
