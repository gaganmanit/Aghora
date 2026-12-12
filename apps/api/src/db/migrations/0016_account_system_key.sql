ALTER TABLE "accounts" ADD COLUMN "system_key" text;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_system_key_unique" UNIQUE("system_key");--> statement-breakpoint
-- Hand-written backfill. Every code below was in the seed that production runs (migrations 0000-0010),
-- and that seed upserted each of them by code on every start, so the row on each of these codes is
-- the seed's own account. The accounts added after 0010 (1400, 1410, 1450, 2400, 5310, 5610, 5620,
-- 5630, 5640, 5710) are not marked here: the seed adopts one only if the ledger on its code is
-- identical to the seed's definition, and otherwise puts the system account on a free code.
UPDATE "accounts" SET "system_key" = "code"
WHERE "party_id" IS NULL AND "system_key" IS NULL AND "code" IN (
  '1000','1100','1110','1120','1130','1140','1150','1160','1170','1171','1172','1180','1190','1195',
  '1200','1210','1220',
  '2000','2100','2110','2120','2130','2131','2132','2140','2150','2160','2170',
  '3000','3100','3200',
  '4000','4100','4200',
  '5000','5100','5200','5300','5400','5500','5600','5800','5850','5900','5950','5960'
);
