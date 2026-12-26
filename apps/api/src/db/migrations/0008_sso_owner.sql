ALTER TABLE "users" ALTER COLUMN "phone" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "sso_username" text;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_sso_username_unique" UNIQUE("sso_username");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_sign_in_check" CHECK ("users"."phone" is not null or "users"."sso_username" is not null);