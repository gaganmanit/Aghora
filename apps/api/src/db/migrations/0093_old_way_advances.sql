-- Pass 9 re-review, the owner's ruling on advances paid the old way: Pay advance must never offer the
-- full agreed advance again when it was already paid by an ordinary payment voucher. Where such a
-- payment can be tied to exactly one work order, it is linked to that order here:
-- - a posted payment voucher that names no payable, whose every 1140 Contractor Advances line is for
--   one contractor on one site, with a net debit (the advance paid);
-- - that contractor has exactly one issued work order on that site with an agreed advance;
-- - the order's agreed advance still covers it, counting what is linked to the order already and the
--   older payments linked here first (by date and voucher number).
-- Anything else stays unlinked: Pay advance then refuses for that contractor on that site until the
-- office links the payment with "Link to work order". The ledger is not touched: only the voucher's
-- payable_kind and payable_id are set. Each link is recorded in audit_log as
-- 'link_work_order_advance' (by 'migration 0093'). Safe to re-run: a linked voucher is no longer a
-- candidate, so a second run links nothing and records nothing. The pre-check section 13 lists the
-- same candidates before the deploy.
WITH adv AS (
  SELECT id FROM accounts WHERE system_key = '1140'
),
old_way AS (
  SELECT v.id AS voucher_id, v.doc_no, v.date,
         (array_agg(l.party_id))[1] AS contractor_id, (array_agg(l.project_id))[1] AS project_id,
         sum(l.debit_paise - l.credit_paise) AS amount_paise
  FROM vouchers v
  JOIN journal_lines l ON l.entry_id = v.journal_entry_id AND l.account_id IN (SELECT id FROM adv)
  WHERE v.type = 'payment' AND v.status = 'posted' AND v.payable_kind IS NULL
  GROUP BY v.id, v.doc_no, v.date
  HAVING count(DISTINCT l.party_id) = 1 AND count(DISTINCT l.project_id) = 1
     AND bool_and(l.party_id IS NOT NULL AND l.project_id IS NOT NULL)
     AND sum(l.debit_paise - l.credit_paise) > 0
),
orders AS (
  SELECT o.voucher_id, count(w.id) AS orders, (array_agg(w.id))[1] AS work_order_id
  FROM old_way o
  LEFT JOIN work_orders w ON w.contractor_id = o.contractor_id AND w.project_id = o.project_id AND w.status = 'posted' AND w.advance_paise > 0
  GROUP BY o.voucher_id
),
taken AS (
  SELECT w.id AS work_order_id, coalesce(sum(vl.debit_paise - vl.credit_paise), 0) AS paise
  FROM work_orders w
  JOIN vouchers v ON v.payable_kind = 'work_order_advance' AND v.payable_id = w.id AND v.status IN ('draft', 'submitted', 'verified', 'posted')
  JOIN voucher_lines vl ON vl.voucher_id = v.id AND vl.account_id IN (SELECT id FROM adv) AND vl.party_id = w.contractor_id
  GROUP BY w.id
),
plan AS (
  SELECT o.voucher_id, o.amount_paise, x.orders, w.id AS work_order_id, w.doc_no AS work_order_no, w.advance_paise AS agreed_paise,
         coalesce(t.paise, 0) + sum(o.amount_paise) OVER (PARTITION BY w.id ORDER BY o.date, o.doc_no) AS running_paise
  FROM old_way o
  JOIN orders x ON x.voucher_id = o.voucher_id
  LEFT JOIN work_orders w ON w.id = x.work_order_id AND x.orders = 1
  LEFT JOIN taken t ON t.work_order_id = w.id
),
linked AS (
  UPDATE vouchers v SET payable_kind = 'work_order_advance', payable_id = plan.work_order_id
  FROM plan
  WHERE v.id = plan.voucher_id AND v.payable_kind IS NULL AND plan.orders = 1 AND plan.running_paise <= plan.agreed_paise
  RETURNING v.id, plan.work_order_id, plan.work_order_no, plan.amount_paise
)
INSERT INTO audit_log (actor_id, role, action, entity, entity_id, before, after)
SELECT NULL, NULL, 'link_work_order_advance', 'vouchers', linked.id::text,
       jsonb_build_object('payableKind', NULL, 'payableId', NULL),
       jsonb_build_object('payableKind', 'work_order_advance', 'payableId', linked.work_order_id, 'workOrderNo', linked.work_order_no,
                          'amountPaise', linked.amount_paise, 'by', 'migration 0093')
FROM linked;
