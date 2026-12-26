-- Pass 9 production pre-check (review of 23 Dec 2026: C-1, I-1, I-2, I-3, I-4, I-5 and the Minors;
-- re-review of 24 Dec: N-1 to N-3 and advances paid the old way; migrations 0077-0093; there is no
-- 0080 or 0084).
-- READ ONLY. Run before deploying, against the database as it is (production is at 0076), e.g.
--   docker compose exec -T postgres psql -U aghora -d aghora -v ON_ERROR_STOP=1 -f - < precheck.sql
-- It can be run again after the deploy: the parts that read a later table or column check first
-- whether it exists. The transaction is read-only and ends in ROLLBACK: it cannot change data.

begin transaction isolation level repeatable read read only;

\echo '== 0. Where the database is: migrations applied, and whether the Pass 9 columns exist yet'
select count(*) as migrations_applied,
       to_timestamp(max(created_at) / 1000.0) at time zone 'Asia/Kolkata' as last_migration_when
from drizzle.__drizzle_migrations;
select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'grns' and column_name = 'purchase_order_id' and is_nullable = 'YES') as has_0077 \gset
select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'handovers' and column_name = 'booking_id') as has_0091 \gset
select to_regclass('public.labourer_requests') is not null as has_0092 \gset
select :'has_0077' as has_0077_waiting_deliveries, :'has_0091' as has_0091_handover_booking, :'has_0092' as has_0092_request_ids;

-- 1. Review I-3. After the deploy the PAN-vs-GSTIN rule applies only when the PAN or the GSTIN is
--    changed: these parties can still be edited and deactivated, and office users see "PAN does not
--    match the GSTIN" on them. Note them for the accountant to correct one by one.
\echo '== 1. Parties whose PAN differs from GSTIN characters 3 to 12 (office users will see a warning)'
select p.type, p.name, upper(btrim(p.pan)) as pan, upper(btrim(p.gstin)) as gstin,
       substr(upper(btrim(p.gstin)), 3, 10) as pan_in_gstin, p.active
from parties p
where p.gstin is not null and p.pan is not null and btrim(p.gstin) <> '' and btrim(p.pan) <> ''
  and upper(btrim(p.pan)) <> substr(upper(btrim(p.gstin)), 3, 10)
order by p.type, p.name;

-- 2. 0077 lets a delivery be saved with no order (and its lines with no order line) while it waits
--    as a draft. Its check "an order is needed unless draft or cancelled" must hold for every
--    existing delivery: all have an order today, because the column is NOT NULL until 0077.
\echo '== 2a. Deliveries by status, and the posted ones the 0077 check reads'
select status, count(*) as deliveries, count(*) filter (where purchase_order_id is null) as without_order
from grns group by status order by status;
\echo '== 2b. Deliveries that would fail grns_order_needed_check (expect 0)'
select count(*) as would_fail
from grns where purchase_order_id is null and status not in ('draft', 'cancelled');
\echo '== 2c. Delivery lines 0077 touches: lines with no order line (expect 0 before the deploy), by delivery status'
select g.status, count(l.*) as lines, count(*) filter (where l.po_line_id is null) as lines_without_order_line
from grn_lines l join grns g on g.id = l.grn_id
group by g.status order by g.status;
\if :has_0077
\echo '== 2d. After the deploy: deliveries waiting for an order, and orders made from them'
select g.status, count(*) as waiting,
       count(*) filter (where exists (select 1 from purchase_orders po where po.from_grn_id = g.id and po.status <> 'cancelled')) as with_live_order,
       count(*) filter (where exists (select 1 from purchase_orders po where po.from_grn_id = g.id and po.status <> 'cancelled' and po.po_date > g.grn_date)) as order_dated_after_delivery_expect_0
from grns g where g.purchase_order_id is null group by g.status order by g.status;
\endif

-- 3. Review I-1. Pay advance pays a work order's agreed advance less what was paid against that
--    order with Pay advance (payable_kind 'work_order_advance', from 0087). An advance paid before
--    Pass 9 by an ordinary payment is not linked to any order: the dialog shows it as "not linked
--    to any work order" (a warning), and the office checks it before paying again.
\echo '== 3a. Issued work orders with an agreed advance (open orders first), and the contractor''s 1140 balance on the site'
with adv as (
  select l.party_id, l.project_id, sum(l.debit_paise - l.credit_paise) as net_paise
  from journal_lines l join accounts a on a.id = l.account_id
  where a.system_key = '1140' and l.party_id is not null
  group by l.party_id, l.project_id
)
select w.doc_no, w.title, c.name as contractor, p.code as project, w.work_status, w.advance_paise as agreed_advance_paise,
       coalesce(adv.net_paise, 0) as contractor_1140_on_site_paise,
       count(*) over (partition by w.contractor_id, w.project_id) as orders_with_advance_on_site
from work_orders w
join parties c on c.id = w.contractor_id
join projects p on p.id = w.project_id
left join adv on adv.party_id = w.contractor_id and adv.project_id = w.project_id
where w.status = 'posted' and coalesce(w.advance_paise, 0) > 0
order by (w.work_status = 'open') desc, p.code, c.name, w.doc_no;
\echo '== 3b. Payment vouchers already linked to a payable, by kind and status (work_order_advance only after 0087)'
select payable_kind, status, count(*) as vouchers
from vouchers where payable_kind is not null group by payable_kind, status order by payable_kind, status;
\echo '== 3c. Vouchers that would fail the 0087 vouchers_payable_check (expect 0)'
select count(*) as would_fail
from vouchers
where not ((payable_kind is null and payable_id is null)
        or (payable_kind in ('purchase_bill', 'ra_bill', 'work_order_advance') and payable_id is not null and type = 'payment'));

-- 4. Review C-1 and I-2. A handover is issued only when the client owes nothing, or the owner ticks
--    "Hand over with ₹x due" with a note. Owed is everything agreed (stages and agreed extras, with
--    GST) not yet received, including a demand raised and still in approval. A handover that does
--    not match exactly one live booking of its project is refused until the office picks the
--    booking (or the owner records that it is for no booking, with a reason). After 0091 the
--    booking the office chose, or the owner's "no booking", is used as the app uses it. Owed is
--    blank where no booking is read.
\echo '== 4. Open handovers: the booking they match, and what the client still owes on it'
with live as (
  select b.id, b.booking_no, b.project_id, b.agreement_value_paise, b.gst_bps,
         lower(regexp_replace(btrim(u.unit_no), '\s+', ' ', 'g')) as unit_key
  from bookings b left join units u on u.id = b.unit_id
  where b.stage <> 'cancelled'
),
h as (
  -- booking_id and no_booking_reason exist from 0091; read through to_jsonb so this runs before it too.
  select h.id, h.doc_no, h.status, h.unit, h.project_id,
         lower(regexp_replace(btrim(h.unit), '\s+', ' ', 'g')) as unit_key,
         (to_jsonb(h) ->> 'booking_id')::uuid as linked_booking_id,
         to_jsonb(h) ->> 'no_booking_reason' as no_booking_reason
  from handovers h where h.status in ('draft', 'submitted', 'verified')
),
matched as (
  select h.*,
         (select count(*) from live where live.project_id = h.project_id) as live_bookings,
         (select count(*) from live where live.project_id = h.project_id and live.unit_key = h.unit_key) as by_unit,
         (select count(*) from live where live.project_id = h.project_id and live.unit_key is null) as without_unit,
         case when h.linked_booking_id is not null then h.linked_booking_id
              when h.no_booking_reason is not null then null
              else coalesce((select live.id from live where live.project_id = h.project_id and live.unit_key = h.unit_key
                             and (select count(*) from live l2 where l2.project_id = h.project_id and l2.unit_key = h.unit_key) = 1),
                            (select live.id from live where live.project_id = h.project_id and live.unit_key is null
                             and (select count(*) from live l2 where l2.project_id = h.project_id and l2.unit_key = h.unit_key) = 0
                             and (select count(*) from live l2 where l2.project_id = h.project_id and l2.unit_key is null) = 1)) end as booking_id
  from h
),
money as (
  select m.id,
         b.booking_no,
         b.agreement_value_paise + round(b.agreement_value_paise * b.gst_bps / 10000.0)::bigint as agreed_with_gst_paise,
         coalesce((select sum(x.amount_paise + round(x.amount_paise * b.gst_bps / 10000.0)::bigint) from booking_extras x where x.booking_id = b.id and x.status = 'agreed'), 0) as extras_with_gst_paise,
         coalesce((select sum(r.amount_paise) from booking_receipts r join vouchers v on v.id = r.voucher_id
                   where r.booking_id = b.id and r.kind in ('payment', 'token') and v.status = 'posted'), 0) as received_paise,
         (select count(*) from booking_stages s left join sales_invoices si on si.id = s.sales_invoice_id
          where s.booking_id = b.id and si.id is not null and si.status in ('draft', 'submitted', 'verified')) as stage_demands_in_approval
  from matched m join bookings b on b.id = m.booking_id
)
select m.doc_no, m.status, p.code as project, m.unit, m.live_bookings, m.by_unit, m.without_unit,
       case when m.linked_booking_id is not null then 'booking chosen by the office'
            when m.no_booking_reason is not null then 'no booking (owner): ' || m.no_booking_reason
            when m.booking_id is not null then 'one booking'
            when m.live_bookings = 0 then 'no live booking: owner records "no booking" with a reason'
            else 'unclear: the office picks the booking' end as after_deploy,
       money.booking_no, money.agreed_with_gst_paise, money.extras_with_gst_paise, money.received_paise,
       -- Blank, not 0, where no booking is read (unclear, or none): nothing is known to be owed or not.
       case when money.id is null then null
            else greatest(0, money.agreed_with_gst_paise + money.extras_with_gst_paise - money.received_paise) end as owed_paise,
       money.stage_demands_in_approval
from matched m
join projects p on p.id = m.project_id
left join money on money.id = m.id
order by p.code, m.unit;
\if :has_0091
\echo '== 4b. After the deploy: handovers linked to a booking or marked "no booking"'
select status, count(*) filter (where booking_id is not null) as linked, count(*) filter (where no_booking_reason is not null) as no_booking
from handovers group by status order by status;
\endif

-- 5. 0083 dates each RERA account from the audit row that chose it (India date), or the deploy day.
\echo '== 5. Projects with a RERA account and the date 0083 will count it from'
select p.code, a.code as account,
       (select max((au.at at time zone 'Asia/Kolkata')::date) from audit_log au
         where au.entity = 'projects' and au.entity_id = p.id::text and au.action = 'rera'
           and au.after->>'reraAccountId' = p.rera_account_id::text
           and (au.before->>'reraAccountId') is distinct from (au.after->>'reraAccountId')) as designated_on_from_audit
from projects p join accounts a on a.id = p.rera_account_id
where p.rera_account_id is not null
order by p.code;

-- 6. 0086 and 0092 re-add checks on stock_movements (ACCESS EXCLUSIVE lock and a full scan; stop
--    the app during the migration as usual). Every existing row must pass them.
\echo '== 6a. Stock movements by type (0086 allows GRN_IN, ISSUE, WASTAGE, TRANSFER_IN, TRANSFER_OUT, ADJUSTMENT, RETURN)'
select type, count(*) as movements, count(*) filter (where contractor_id is not null) as with_contractor,
       count(*) filter (where request_id is not null) as with_request_id
from stock_movements group by type order by type;
\echo '== 6b. Rows that would fail the 0086 type, contractor or 0092 request checks (expect 0 each)'
select count(*) filter (where type not in ('GRN_IN', 'ISSUE', 'WASTAGE', 'TRANSFER_IN', 'TRANSFER_OUT', 'ADJUSTMENT', 'RETURN')) as bad_type,
       count(*) filter (where contractor_id is not null and type not in ('ISSUE', 'RETURN')) as bad_contractor,
       count(*) filter (where request_id is not null and upper(type) not in ('ISSUE', 'RETURN')) as bad_request_type,
       count(*) filter (where (request_id is null) <> (request_fingerprint is null)) as bad_request_pair
from stock_movements;

-- 7. Review I-5. The material check now reads the stock record (issues less returns) to the
--    contractor, not the daily reports. Issues to contractors so far, by site, for the record.
\echo '== 7. Material issued to contractors from site stock, by site (what the material check will read)'
select p.code as project, count(*) as issues, count(distinct m.contractor_id) as contractors, count(distinct m.item_id) as items
from stock_movements m join projects p on p.id = m.project_id
where m.type = 'ISSUE' and m.contractor_id is not null
group by p.code order by p.code;

-- 7b. Re-review N-3. The owner's ruling: the stock record is the truth where it exists, and material
--     from issues that named no contractor (every issue before 0051, and "direct work" issues) that a
--     posted daily report gave to a contractor still counts. The material check is the tagged issues
--     less their returns, plus what the reports gave beyond the tagged issues, up to what untagged
--     issues put on the site. Rows here are contractors (with an open issued order on the site) whose
--     posted reports give more than their tagged issues: that difference is counted from the
--     untagged issues. Before the re-review fix the next RA bill would have left it out.
\echo '== 7b. Daily reports giving a contractor more than the issues tagged to them (counted from untagged issues after the deploy)'
with dpr as (
  select d.project_id, m.contractor_id, m.item_id, sum(m.qty) qty
  from dpr_materials m join daily_reports d on d.id = m.dpr_id
  where d.status = 'posted' and m.contractor_id is not null group by 1,2,3),
stk as (
  select project_id, contractor_id, item_id, -sum(qty) qty
  from stock_movements where type in ('ISSUE','RETURN') and contractor_id is not null group by 1,2,3)
select p.code, c.name, i.name item, dpr.qty dpr_qty, coalesce(stk.qty,0) stock_qty
from dpr join projects p on p.id = dpr.project_id join parties c on c.id = dpr.contractor_id join items i on i.id = dpr.item_id
left join stk using (project_id, contractor_id, item_id)
where exists (select 1 from work_orders w where w.contractor_id = dpr.contractor_id and w.project_id = dpr.project_id and w.status = 'posted' and w.work_status = 'open')
  and dpr.qty > coalesce(stk.qty,0)
order by 1,2,3;

-- 8. 0090 re-adds the compliance_filings checks. Every existing row must pass.
\echo '== 8. Filings that would fail the 0090 kind or period checks (expect 0)'
select count(*) filter (where kind not in ('gstr1', 'gstr3b', 'tds_deposit', 'tds_return', 'iff')) as bad_kind,
       count(*) filter (where period !~ '^[0-9]{4}-(0[1-9]|1[0-2]|Q[1-4])$') as bad_period,
       count(*) as filings
from compliance_filings;

-- 9. 0089 adds the owner's dues acknowledgement to handovers; issued handovers keep it empty.
\echo '== 9. Handovers by status (0089 and 0091 add nullable columns only)'
select status, count(*) as handovers from handovers group by status order by status;

-- 10. Pass 9, 4.1: a labourer added at site waits for the office's daily rate; a wage sheet is
--     refused until it is set. Labourers already without a rate are listed for the office.
\echo '== 10. Active labourers with no daily rate (the "New on site, rate to set" list)'
select name, phone, created_at::date as added_on from parties
where type = 'labour' and active and (daily_rate_paise is null or daily_rate_paise <= 0)
order by name;

-- 11. Review M-3. The quarterly TDS working keeps a deduction in its own quarter when it is
--     cancelled in a later one, and shows a negative "correction statement needed" row in the
--     quarter of the cancellation. These are the deductions cancelled after their quarter.
\echo '== 11. TDS deductions (2140 credits) whose reversal falls in a later quarter'
select je.entry_no, je.date as deducted_on, r.date as cancelled_on, l.credit_paise as tds_paise
from journal_lines l
join accounts a on a.id = l.account_id and a.system_key = '2140'
join journal_entries je on je.id = l.entry_id and je.reversal_of is null
join journal_entries r on r.reversal_of = je.id
where l.credit_paise > 0
  and date_trunc('quarter', je.date - interval '3 months') <> date_trunc('quarter', r.date - interval '3 months')
order by je.date;

-- 12. Row counts of the tables Pass 9 reads or changes.
\echo '== 12. Row counts'
select t, case when to_regclass('public.' || t) is null then null
               else (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I', t), false, true, '')))[1]::text::bigint end as row_count
from unnest(array['parties', 'projects', 'grns', 'grn_lines', 'purchase_orders', 'stock_movements', 'work_orders', 'vouchers', 'voucher_lines',
                  'journal_entries', 'journal_lines', 'bookings', 'booking_stages', 'booking_extras', 'booking_receipts', 'sales_invoices',
                  'handovers', 'compliance_filings', 'site_cash_entries', 'booking_choices', 'project_cess', 'labourer_requests']) as t
order by t;

-- 13. Re-review, the owner's ruling on advances paid the old way (migration 0093). A posted payment
--     voucher naming no payable, whose 1140 lines are all for one contractor on one site with a net
--     debit, is linked by 0093 to that contractor's one issued work order on the site with an agreed
--     advance, while the agreed advance covers it (older payments first). Every other one stays
--     unlinked, and Pay advance refuses for that contractor on that site until the office uses
--     "Link to work order" (owner or accountant). Tell the accountant which ones before the deploy.
\echo '== 13. Advances paid the old way: what 0093 links, and what stays for the office to link'
with adv as (
  select id from accounts where system_key = '1140'
),
old_way as (
  select v.id as voucher_id, v.doc_no, v.date,
         (array_agg(l.party_id))[1] as contractor_id, (array_agg(l.project_id))[1] as project_id,
         sum(l.debit_paise - l.credit_paise) as amount_paise
  from vouchers v
  join journal_lines l on l.entry_id = v.journal_entry_id and l.account_id in (select id from adv)
  where v.type = 'payment' and v.status = 'posted' and v.payable_kind is null
  group by v.id, v.doc_no, v.date
  having count(distinct l.party_id) = 1 and count(distinct l.project_id) = 1
     and bool_and(l.party_id is not null and l.project_id is not null)
     and sum(l.debit_paise - l.credit_paise) > 0
),
orders as (
  select o.voucher_id, count(w.id) as orders, (array_agg(w.id))[1] as work_order_id
  from old_way o
  left join work_orders w on w.contractor_id = o.contractor_id and w.project_id = o.project_id and w.status = 'posted' and w.advance_paise > 0
  group by o.voucher_id
),
taken as (
  select w.id as work_order_id, coalesce(sum(vl.debit_paise - vl.credit_paise), 0) as paise
  from work_orders w
  join vouchers v on v.payable_kind = 'work_order_advance' and v.payable_id = w.id and v.status in ('draft', 'submitted', 'verified', 'posted')
  join voucher_lines vl on vl.voucher_id = v.id and vl.account_id in (select id from adv) and vl.party_id = w.contractor_id
  group by w.id
),
plan as (
  select o.voucher_id, o.amount_paise, x.orders, w.id as work_order_id, w.doc_no as work_order_no, w.advance_paise as agreed_paise,
         coalesce(t.paise, 0) + sum(o.amount_paise) over (partition by w.id order by o.date, o.doc_no) as running_paise
  from old_way o
  join orders x on x.voucher_id = o.voucher_id
  left join work_orders w on w.id = x.work_order_id and x.orders = 1
  left join taken t on t.work_order_id = w.id
)
select o.doc_no as voucher, o.date, c.name as contractor, p.code as project, o.amount_paise, plan.orders as orders_with_advance,
       plan.work_order_no, plan.agreed_paise,
       case when plan.orders = 1 and plan.running_paise <= plan.agreed_paise then 'links to ' || plan.work_order_no
            when plan.orders = 0 then 'stays unlinked: no issued work order with an agreed advance'
            when plan.orders > 1 then 'stays unlinked: ' || plan.orders || ' work orders with an agreed advance, the office links it'
            else 'stays unlinked: more than is left of the agreed advance, the office links it' end as after_0093
from old_way o
join plan on plan.voucher_id = o.voucher_id
join parties c on c.id = o.contractor_id
join projects p on p.id = o.project_id
order by p.code, c.name, o.date, o.doc_no;

rollback;
