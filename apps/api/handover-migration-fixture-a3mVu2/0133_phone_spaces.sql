-- Pass 11 re-review nit: 0128 moved a phone saved as +91..., 91... or 0... to its ten digits, but left
-- one saved with spaces, dashes or brackets ("+91 98000 00008") as it was, so that user signed in only
-- by typing it as saved. Sign-in takes those out (normaliseIndianMobile), so this does the same: an
-- Indian mobile with spaces, dashes or brackets becomes its ten digits, unless another user already
-- has (or would get) the same ten digits. Such a clash is left as it is and listed by the pre-check
-- (section 2b). Any other number (a foreign one, a toll-free one) is kept as saved. Re-runnable.
UPDATE "users" u SET "phone" = right(regexp_replace(u."phone", '\D', '', 'g'), 10)
WHERE u."phone" ~ '[[:space:]()-]'
  AND regexp_replace(u."phone", '[[:space:]()-]', '', 'g') ~ '^(\+?91|0)?[6-9][0-9]{9}$'
  AND (SELECT count(*) FROM "users" o
       WHERE regexp_replace(o."phone", '[[:space:]()-]', '', 'g') ~ '^(\+?91|0)?[6-9][0-9]{9}$'
         AND right(regexp_replace(o."phone", '\D', '', 'g'), 10) = right(regexp_replace(u."phone", '\D', '', 'g'), 10)) = 1;
