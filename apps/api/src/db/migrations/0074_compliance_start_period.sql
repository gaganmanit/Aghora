-- Pass 8 review I-4: track monthly returns from the month of this deploy (IST), not from the first
-- journal, so the first escalation run does not raise a ticket for every month since then. Only an
-- empty (null) or missing setting is filled; a month the owner chose is kept. Safe to re-run.
INSERT INTO "settings" ("key", "value")
VALUES ('compliance.start_period', to_jsonb(to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM')))
ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value"
WHERE "settings"."value" = 'null'::jsonb;
