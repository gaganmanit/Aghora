-- Pass 8 production pre-check (review of 23 Dec 2026: I-1, I-2, I-4; migrations 0058-0076;
-- re-review deploy note 4: the first escalation run).
-- READ ONLY. Run before deploying, against the database as it is (production is at 0057), e.g.
--   docker compose exec -T postgres psql -U aghora -d aghora -v ON_ERROR_STOP=1 -f - < precheck.sql
-- It can be run again after the deploy: the parts that need a later table or column check first
-- whether it exists. The transaction is read-only and ends in ROLLBACK: it cannot change data.

begin transaction isolation level repeatable read read only;

-- 1. I-1, site cash. From Pass 8 every line on 1160 (site cash) names its site, and a
--    supervisor's "Cash at site" is the sum of 1160 lines tagged with that site. Cash put on 1160
--    before, with no site, shows to office users on the Site cash page as "Site cash not assigned
--    to a site: ₹x", with a link to a correcting journal. Nothing is assigned by guesswork.
--    Note the amount for the owner; it is moved by a journal after the deploy.
\echo '== 1a. Posted 1160 lines with no site, and the balance they leave unassigned'
select count(*) as untagged_lines,
       coalesce(sum(l.debit_paise), 0) as untagged_debit_paise,
       coalesce(sum(l.credit_paise), 0) as untagged_credit_paise,
       coalesce(sum(l.debit_paise - l.credit_paise), 0) as unassigned_balance_paise
from journal_lines l
join accounts a on a.id = l.account_id
where a.system_key = '1160' and l.project_id is null;

\echo '== 1b. Posted 1160 balance by site (what each supervisor will see)'
select p.code as project, coalesce(sum(l.debit_paise - l.credit_paise), 0) as cash_at_site_paise, count(*) as lines
from journal_lines l
join accounts a on a.id = l.account_id
join projects p on p.id = l.project_id
where a.system_key = '1160'
group by p.code
order by p.code;

-- Vouchers not yet posted with an untagged 1160 line are refused at their next step after the deploy
-- ("Site cash (1160) is kept site by site..."). Expect 0; otherwise the accountant edits each
-- draft to choose the site, or sends it back, before approving.
\echo '== 1c. Open vouchers with a 1160 line and no site on the line or the voucher (expect 0)'
select v.type, v.status, count(distinct v.id) as vouchers
from vouchers v
join voucher_lines vl on vl.voucher_id = v.id
join accounts a on a.id = vl.account_id
where a.system_key = '1160' and vl.project_id is null and v.project_id is null
  and v.status in ('draft', 'submitted', 'verified')
group by v.type, v.status
order by v.type, v.status;

-- 2. I-2, debit notes. The supplier's credit note number and date are needed before approval
--    only when the note has tax and the supplier has a GSTIN. The columns start with 0059, so
--    every note waiting today has none: those that need one wait for it after the deploy.
\echo '== 2. Debit notes submitted or verified, and how many will need the supplier credit note'
select d.status,
       count(*) as notes,
       count(*) filter (where pt.gstin is not null and d.cgst_paise + d.sgst_paise + d.igst_paise > 0) as need_supplier_note,
       coalesce(sum(d.total_paise), 0) as total_paise
from debit_notes d
join parties pt on pt.id = d.party_id
where d.status in ('submitted', 'verified')
group by d.status
order by d.status;

-- 3. I-4. Migration 0074 sets compliance.start_period to the month it runs, only if it is null or
--    missing. A month the owner has set is kept. Expect no row or null before the deploy.
\echo '== 3. compliance.start_period now'
select key, value from settings where key = 'compliance.start_period';

-- 4. Migration 0060 adds account 3300 "Profit transferred to partners" under the 3000 group,
--    unless the code or system key 3300 is already taken. Expect the group present and 0 taken.
\echo '== 4. Partners group 3000 present, and 3300 already taken (expect true, 0)'
select exists (select 1 from accounts where system_key = '3000') as partners_group_present,
       (select count(*) from accounts where code = '3300' or system_key = '3300') as code_3300_taken;

-- 5. Migrations 0061, 0066, 0070, 0072 and 0073 add one escalation rule for each new source,
--    only where the source has none. Lists any that already exist (expect none before the deploy).
\echo '== 5. Escalation rules already on the new sources (expect none before the deploy)'
select source, count(*) as rules
from escalation_rules
where source in ('itc_180_days', 'indent_not_ordered', 'jv_tranche_due', 'stage_late', 'cube_test_due', 'cube_below_grade', 'statutory_due')
group by source
order by source;

-- 6. Migration 0059 replaces the GST reconciliation side check with a wider one (a debit note is
--    a fourth side). Every row that meets the old check meets the new one. Expect 0.
\echo '== 6. GST reconciliation rows with no side at all (expect 0)'
select count(*) as recon_rows_without_side
from gst_recon_items
where record_id is null and bill_id is null and ra_bill_id is null;

-- 7. Migration 0071 checks a labourer's skill only when one is set; the column is new. Migration
--    0064 checks the lost and declined reason codes only when set; the columns are new. Migration
--    0065 allows a RERA account only on a development project, and 0075 one project per account;
--    both columns start with 0065. These show the values after the deploy (columns missing before).
\echo '== 7. Values the new checks cover (before the deploy the columns do not exist)'
select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'projects' and column_name = 'rera_account_id') as has_rera \gset
\if :has_rera
select count(*) filter (where rera_account_id is not null) as projects_with_rera_account,
       count(*) filter (where rera_account_id is not null and type <> 'development') as rera_not_development,
       (select count(*) from (select rera_account_id from projects where rera_account_id is not null group by rera_account_id having count(*) > 1) d) as rera_accounts_shared
from projects;
\else
\echo 'No rera_account_id column yet: nothing to check.'
\endif

-- 8. Month close (I-3): documents not yet posted, by type. Every document type that posts is
--    listed; a month with any of them open can be locked by the owner only.
\echo '== 8. Documents not yet posted, by type'
select 'voucher' as doc_type, status, count(*) from vouchers where status in ('draft', 'submitted', 'verified') group by status
union all select 'purchase_bill', status, count(*) from purchase_bills where status in ('draft', 'submitted', 'verified') group by status
union all select 'sales_invoice', status, count(*) from sales_invoices where status in ('draft', 'submitted', 'verified') group by status
union all select 'debit_note', status, count(*) from debit_notes where status in ('draft', 'submitted', 'verified') group by status
union all select 'ra_bill', status, count(*) from ra_bills where status in ('draft', 'submitted', 'verified') group by status
union all select 'wage_sheet', status, count(*) from wage_sheets where status in ('draft', 'submitted', 'verified') group by status
union all select 'grn', status, count(*) from grns where status in ('draft', 'submitted', 'verified') group by status
union all select 'wastage', status, count(*) from wastage_logs where status in ('draft', 'submitted', 'verified') group by status
union all select 'stock_audit', status, count(*) from stock_audits where status in ('draft', 'submitted', 'verified') group by status
union all select 'asset_writeoff', status, count(*) from asset_writeoffs where status in ('draft', 'submitted', 'verified') group by status
union all select 'stock_transfer', status, count(*) from stock_transfers where status in ('draft', 'submitted', 'verified') group by status
order by 1, 2;

\echo '== 8b. Site cash entries not yet posted (the table starts with 0069)'
select to_regclass('public.site_cash_entries') is not null as has_site_cash \gset
\if :has_site_cash
select status, count(*) from site_cash_entries where status in ('draft', 'submitted', 'verified') group by status order by status;
\else
\echo 'No site_cash_entries table yet: nothing open.'
\endif

-- 9. Payment links (0076, review M-1/M-2). A voucher made with Pay on a bill keeps the bill; before
--    the deploy the columns do not exist. After it, every link must point at a live bill.
\echo '== 9. Payment vouchers linked to a bill (columns start with 0076)'
select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'vouchers' and column_name = 'payable_id') as has_payable \gset
\if :has_payable
select v.payable_kind, v.status, count(*) as vouchers,
       count(*) filter (where v.payable_kind = 'purchase_bill' and not exists (select 1 from purchase_bills b where b.id = v.payable_id)) as missing_bill,
       count(*) filter (where v.payable_kind = 'ra_bill' and not exists (select 1 from ra_bills r where r.id = v.payable_id)) as missing_ra_bill
from vouchers v where v.payable_id is not null group by v.payable_kind, v.status order by 1, 2;
\else
\echo 'No payable columns yet: nothing linked.'
\endif

-- 10. Row counts of the tables the migrations change, for the deploy record (run with the API
--     stopped, as the runbook says). The new tables are counted only once they exist.
\echo '== 10. Row counts of the tables the migrations alter'
select 'vouchers' as t, count(*) from vouchers
union all select 'gstr2b_records', count(*) from gstr2b_records
union all select 'gstr2b_imports', count(*) from gstr2b_imports
union all select 'debit_notes', count(*) from debit_notes
union all select 'gst_recon_items', count(*) from gst_recon_items
union all select 'accounts', count(*) from accounts
union all select 'escalation_rules', count(*) from escalation_rules
union all select 'leads', count(*) from leads
union all select 'quotations', count(*) from quotations
union all select 'projects', count(*) from projects
union all select 'stock_movements', count(*) from stock_movements
union all select 'dpr_materials', count(*) from dpr_materials
union all select 'parties', count(*) from parties
union all select 'snags', count(*) from snags
union all select 'dms_documents', count(*) from dms_documents
union all select 'settings', count(*) from settings
order by 1;

\echo '== 10b. Tables the migrations add (null: not there yet)'
select t, case when to_regclass('public.' || t) is null then null
               else (xpath('/row/c/text()', query_to_xml('select count(*) as c from public.' || quote_ident(t), false, true, '')))[1]::text::bigint end as rows
from unnest(array['partner_year_ends', 'booking_extras', 'equipment_hire_bills', 'site_cash_entries', 'concrete_cube_samples', 'dms_acknowledgements', 'compliance_filings']) as t
order by t;

\echo '== 11. Migrations applied (production: 57 before the deploy, 75 after; there is no 0062)'
select count(*) as applied from drizzle.__drizzle_migrations;

-- 12. First escalation run (re-review deploy note 4). Migrations 0061 and 0070 add active rules
--     for these sources, and each ticket's "since" is taken from the document's own dates, so old
--     items open tickets that are already old and can reach the owner on the first run. If the
--     counts are large, raise the rules' level hours or pause them on the Escalations screen for
--     the first day. "Today" is the date in India. The owner's level uses the rule's level-3 hours
--     once the rule exists, and the default otherwise (168, 168 and 72 hours).
\echo '== 12a. itc_180_days: posted bills with input credit and an amount still to pay'
with today as (select (now() at time zone 'Asia/Kolkata')::date as d),
owed as (
  -- What each supplier or contractor is owed on the creditors ledgers (2110, 2120, ...).
  select jl.party_id, -sum(jl.debit_paise - jl.credit_paise) as owed_paise
  from journal_lines jl
  join accounts a on a.id = jl.account_id
  join journal_entries je on je.id = jl.entry_id
  cross join today
  where a.kind = 'liability' and a.control_party_type ~ '(^|,)(vendor|contractor)(,|$)'
    and jl.party_id is not null and je.date <= today.d
  group by jl.party_id
),
docs as (
  select 'purchase_bill' as kind, b.id, b.party_id, b.bill_date as date, b.created_at, b.payable_paise as amount_paise
  from purchase_bills b cross join today where b.status = 'posted' and b.bill_date <= today.d
  union all
  select 'ra_bill', r.id, r.contractor_id, r.bill_date, r.created_at, r.net_payable_paise
  from ra_bills r cross join today where r.status = 'posted' and r.bill_date <= today.d and r.net_payable_paise > 0
),
open_docs as (
  -- As the app does it: what a party is owed sits on its newest bills, so payments settle the oldest.
  select d.kind, d.id,
         greatest(0, least(d.amount_paise, greatest(coalesce(o.owed_paise, 0), 0)
           - coalesce(sum(d.amount_paise) over (partition by d.party_id order by d.date desc, d.created_at desc, d.id desc
                                                rows between unbounded preceding and 1 preceding), 0))) as open_paise
  from docs d left join owed o on o.party_id = d.party_id
),
itc as (
  select b.id, b.bill_date, sum(l.cgst_paise + l.sgst_paise + l.igst_paise) as itc_paise
  from purchase_bills b
  join purchase_bill_lines l on l.bill_id = b.id and l.itc_eligible
  where b.status = 'posted'
  group by b.id, b.bill_date
  having sum(l.cgst_paise + l.sgst_paise + l.igst_paise) > 0
),
rule as (select coalesce((select min(level3_hours) from escalation_rules where source = 'itc_180_days'), 168) as owner_hours)
select count(*) filter (where today.d - itc.bill_date > 150) as over_150_days,
       count(*) filter (where today.d - itc.bill_date >= 165) as tickets_first_run,
       count(*) filter (where (today.d - itc.bill_date - 165) * 24 >= rule.owner_hours) as reach_owner_first_run,
       count(*) filter (where today.d - itc.bill_date > 180) as past_day_180,
       coalesce(sum(od.open_paise) filter (where today.d - itc.bill_date > 150), 0) as over_150_days_open_paise
from itc
join open_docs od on od.kind = 'purchase_bill' and od.id = itc.id and od.open_paise > 0
cross join today cross join rule;

\echo '== 12b. stage_late: pending stages of open, issued work orders past their due date'
with today as (select (now() at time zone 'Asia/Kolkata')::date as d),
rule as (select coalesce((select min(level3_hours) from escalation_rules where source = 'stage_late'), 168) as owner_hours)
select count(*) as stage_late_candidates,
       count(distinct w.project_id) as sites,
       count(*) filter (where (today.d - m.due_date - 1) * 24 >= rule.owner_hours) as reach_owner_first_run
from work_order_milestones m
join work_orders w on w.id = m.work_order_id
cross join today cross join rule
where w.status = 'posted' and w.work_status = 'open' and m.status = 'pending' and m.due_date < today.d;

\echo '== 12c. indent_not_ordered: approved indents with a line not fully ordered by the day before it is needed'
with today as (select (now() at time zone 'Asia/Kolkata')::date as d),
rule as (select coalesce((select min(level3_hours) from escalation_rules where source = 'indent_not_ordered'), 72) as owner_hours),
ordered as (
  -- As the indent page counts orders: every order not cancelled; a short-closed one for what it received.
  select pol.indent_line_id,
         sum(case when po.receipt_status = 'short_closed' then coalesce(pol.received_qty, 0) else pol.qty end) as qty
  from purchase_order_lines pol
  join purchase_orders po on po.id = pol.po_id
  where po.status <> 'cancelled' and pol.indent_line_id is not null
  group by pol.indent_line_id
)
select count(distinct i.id) as indent_not_ordered_candidates,
       count(*) as lines_short,
       count(distinct i.project_id) as sites,
       count(distinct i.id) filter (where (today.d - i.required_by + 1) * 24 >= rule.owner_hours) as reach_owner_first_run
from indents i
join indent_lines il on il.indent_id = i.id
join projects p on p.id = i.project_id
left join ordered o on o.indent_line_id = il.id
cross join today cross join rule
where i.status = 'posted' and i.required_by <= today.d + 1 and coalesce(o.qty, 0) < il.qty;

rollback;
