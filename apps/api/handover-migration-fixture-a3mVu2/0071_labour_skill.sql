-- Pass 8, 4.2: a labourer's skill, checked against the minimum daily wage the owner enters (warning only).
ALTER TABLE "parties" ADD COLUMN IF NOT EXISTS "skill" text;
--> statement-breakpoint
ALTER TABLE "parties" DROP CONSTRAINT IF EXISTS "parties_skill_check";
--> statement-breakpoint
ALTER TABLE "parties" ADD CONSTRAINT "parties_skill_check" CHECK ("skill" IS NULL OR "skill" IN ('unskilled', 'semi_skilled', 'skilled', 'highly_skilled'));
