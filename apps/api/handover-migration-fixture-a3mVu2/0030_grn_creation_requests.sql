ALTER TABLE "grns" ADD COLUMN "request_id" uuid;--> statement-breakpoint
ALTER TABLE "grns" ADD COLUMN "request_fingerprint" text;--> statement-breakpoint
CREATE UNIQUE INDEX "grns_request_unique" ON "grns" USING btree ("created_by","request_id") WHERE "grns"."request_id" is not null;--> statement-breakpoint
ALTER TABLE "grns" ADD CONSTRAINT "grns_request_check" CHECK (("grns"."request_id" is null and "grns"."request_fingerprint" is null) or ("grns"."request_id" is not null and "grns"."request_fingerprint" is not null and "grns"."request_fingerprint" ~ '^[a-f0-9]{64}$'));