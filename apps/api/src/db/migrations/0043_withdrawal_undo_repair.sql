-- Pass 7, 2.1: before this pass, withdrawing a booking's last signed copy left it executed.
-- Repair each turnkey booking still booked whose every signed copy is withdrawn: it waits for
-- the signed agreement again (agreement date cleared, hold untouched), an eligible commission
-- goes back to accrued, and an audit row records the repair. Approved and paid commissions are
-- not touched: the app blocks paying an approved one until a copy is recorded, and paid money
-- is recovered by a business decision, not here. Production had 0 signed copies at the Pass 6
-- deploy, so this is expected to change 0 rows. A second run finds nothing left to repair.
WITH "target" AS (
  SELECT b."id", b."agreement_date"
  FROM "bookings" b
  WHERE b."stage" = 'booked'
    AND b."kind" = 'turnkey'
    AND EXISTS (SELECT 1 FROM "signed_construction_agreements" c WHERE c."booking_id" = b."id")
    AND NOT EXISTS (
      SELECT 1 FROM "signed_construction_agreements" c
      LEFT JOIN "signed_agreement_withdrawals" w ON w."signed_agreement_id" = c."id"
      WHERE c."booking_id" = b."id" AND w."signed_agreement_id" IS NULL
    )
  FOR UPDATE OF b
), "reverted" AS (
  UPDATE "commissions" c SET "status" = 'accrued', "updated_at" = now()
  FROM "target" t
  WHERE c."booking_id" = t."id" AND c."status" = 'eligible'
  RETURNING c."booking_id"
), "moved" AS (
  UPDATE "bookings" b SET "stage" = 'pre_booking', "agreement_date" = NULL, "updated_at" = now()
  FROM "target" t
  WHERE b."id" = t."id"
  RETURNING b."id"
)
INSERT INTO "audit_log" ("actor_id", "role", "action", "entity", "entity_id", "before", "after")
SELECT NULL, NULL, 'withdrawal_repair', 'bookings', t."id"::text,
  jsonb_build_object('stage', 'booked', 'agreementDate', t."agreement_date"),
  jsonb_build_object(
    'stage', 'pre_booking',
    'agreementDate', NULL,
    'commissionReturnedToAccrued', EXISTS (SELECT 1 FROM "reverted" r WHERE r."booking_id" = t."id")
  )
FROM "target" t
JOIN "moved" m ON m."id" = t."id";
