-- Pass 11, 4.1 (research R1, U9): an Indian mobile saved as +91…, 91… (12 digits) or 0… becomes its
-- ten digits, unless another user already has (or would get) the same ten digits. Clashes are left as
-- they are and listed by the pre-check. Sign-in looks up the ten digits, then the phone as typed.
UPDATE "users" u SET "phone" = right(regexp_replace(u."phone", '\D', '', 'g'), 10)
WHERE u."phone" ~ '^(\+?91|0)[6-9][0-9]{9}$'
  AND (SELECT count(*) FROM "users" o
       WHERE right(regexp_replace(o."phone", '\D', '', 'g'), 10) = right(regexp_replace(u."phone", '\D', '', 'g'), 10)
         AND o."phone" ~ '^(\+?91|0)?[6-9][0-9]{9}$') = 1;
--> statement-breakpoint
-- Pass 11, 4.2 (research R2, U5, U10): attendance saved at a fenced site without a position is kept
-- and marked, never refused, so the office sees whose phone needs its location turned on.
ALTER TABLE "attendance" ADD COLUMN IF NOT EXISTS "location_missing" boolean NOT NULL DEFAULT false;
