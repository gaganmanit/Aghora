-- Pass 7 re-review N-4: a PO change proposed before c7eff2b's fix was saved without an "id", so it
-- can be neither approved nor rejected (decisions now name the change by id) and it blocks any new
-- change. Give each such waiting change a random id. Only changes without one are touched, so a
-- second run does nothing. Production is at 0039 and has no waiting changes: this is a no-op there.
UPDATE "purchase_orders"
SET "pending_amendment" = "pending_amendment" || jsonb_build_object('id', gen_random_uuid())
WHERE "pending_amendment" IS NOT NULL AND NOT ("pending_amendment" ? 'id');
