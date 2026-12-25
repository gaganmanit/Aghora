-- Pass 11 production pre-check (plan's review checklist, the review of 25 Dec 2026: C-1, I-3, M-6
-- and M-14, and its re-review: N-1, N-2 and the phone nit; migrations 0113-0133; there is no 0116 or
-- 0117).
-- READ ONLY. Run before deploying, against the database as it is (production is at 0112), e.g.
--   docker compose exec -T postgres psql -U aghora -d aghora -v ON_ERROR_STOP=1 -f - < precheck.sql
-- Run it again after the deploy: the parts that read a later table or column check first whether
-- it exists. The transaction is read-only and ends in ROLLBACK: it cannot change data.

begin transaction isolation level repeatable read read only;

\echo '== 0. Where the database is: migrations applied, and which Pass 11 changes are there yet'
select count(*) as migrations_applied,
       to_timestamp(max(created_at) / 1000.0) at time zone 'Asia/Kolkata' as last_migration_when
from drizzle.__drizzle_migrations;
select to_regclass('public.opening_balances') is not null as has_0113 \gset
select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'accounts' and column_name = 'bank_ifsc') as has_0114 \gset
select to_regclass('public.import_runs') is not null as has_0115 \gset
select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'quote_tiers' and column_name = 'checked_at') as has_0119 \gset
select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'projects' and column_name = 'rera_exempt_reason') as has_0120 \gset
select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'quotations' and column_name = 'kind') as has_0122 \gset
select to_regclass('public.headcount_answers') is not null as has_0125 \gset
select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'ra_bills' and column_name = 'posting_date') as has_0126 \gset
select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'attendance' and column_name = 'location_missing') as has_0128 \gset
select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'snags' and column_name = 'place_id') as has_0129 \gset
select to_regclass('public.audit_log_actor_at_idx') is not null as has_0131 \gset
select exists (select 1 from pg_proc where proname = 'ra_bills_fill_posting_date' and prosrc like '%ra_posting_date_aware%') as has_0132 \gset
select :'has_0113' as has_0113_opening, :'has_0114' as has_0114_bank_ifsc, :'has_0115' as has_0115_import_runs,
       :'has_0119' as has_0119_tier_checked, :'has_0120' as has_0120_rera_exempt, :'has_0122' as has_0122_works,
       :'has_0125' as has_0125_headcount, :'has_0126' as has_0126_ra_posting_date, :'has_0128' as has_0128_phones,
       :'has_0129' as has_0129_places, :'has_0131' as has_0131_audit_index, :'has_0132' as has_0132_ra_follow;

-- 1. Row counts of the tables 0113-0133 change or read. 0126 and 0132 rewrite and lock ra_bills
--    (stop the app). 0123 re-adds the stock_movements type check with a full scan. 0128 and 0133
--    update users, and 0128 adds a column to attendance. 0129 adds place_id to snags and
--    qa_inspections. 0131 builds a plain (not concurrent) index on audit_log. 0114 adds two columns to accounts, 0118 and
--    0122 add columns to quotations and widen its accepted check, 0119 adds two to quote_tiers, 0120
--    two to projects, 0123 one to site_assets, and 0125 adds one escalation rule.
\echo '== 1. Row counts of the tables the migrations touch'
select 'accounts' as table_name, count(*) as row_count from accounts
union all select 'attendance', count(*) from attendance
union all select 'audit_log', count(*) from audit_log
union all select 'bookings', count(*) from bookings
union all select 'escalation_rules', count(*) from escalation_rules
union all select 'journal_entries', count(*) from journal_entries
union all select 'projects', count(*) from projects
union all select 'qa_inspections', count(*) from qa_inspections
union all select 'qa_templates', count(*) from qa_templates
union all select 'quotations', count(*) from quotations
union all select 'quote_tiers', count(*) from quote_tiers
union all select 'ra_bills', count(*) from ra_bills
union all select 'site_assets', count(*) from site_assets
union all select 'snags', count(*) from snags
union all select 'stock_movements', count(*) from stock_movements
union all select 'users', count(*) from users
union all select 'work_order_items', count(*) from work_order_items
order by 1;
\echo '== 1b. The new tables (expect absent before the deploy; present after)'
select t.name as table_name, to_regclass('public.' || t.name) is not null as present
from (values ('opening_balances'), ('opening_balance_rows'), ('import_runs'), ('trade_rates'), ('quotation_lines'),
             ('work_order_items_before_erp'), ('headcount_answers'), ('site_float_requests'), ('project_places'),
             ('project_inspection_plan')) as t(name)
order by 1;

-- 2. 0128 (review M-6). An Indian mobile saved as +91..., 91... (12 digits) or 0... becomes its ten
--    digits, unless another user has (or would get) the same ten digits. Such a pair is left as it
--    is. Sign-in tries both, so neither is locked out, but the owner should change one phone before
--    the deploy so each person has their own number. 0133 (re-review nit) does the same for a mobile
--    saved with spaces, dashes or brackets ("+91 98000 00008"), so 2b reads those as their ten digits too.
\echo '== 2a. Users by how their phone is saved'
select case when phone is null then 'no phone'
            when phone ~ '^[6-9][0-9]{9}$' then 'ten digits'
            when phone ~ '^\+91[6-9][0-9]{9}$' then '+91 and ten digits'
            when phone ~ '^91[6-9][0-9]{9}$' then '91 and ten digits'
            when phone ~ '^0[6-9][0-9]{9}$' then '0 and ten digits'
            when regexp_replace(phone, '[[:space:]()-]', '', 'g') ~ '^(\+?91|0)?[6-9][0-9]{9}$' then 'spaces, dashes or brackets (0133: ten digits)'
            else 'other (kept as it is)' end as saved_as,
       count(*) as users, count(*) filter (where active) as active_users
from users group by 1 order by 1;
\echo '== 2b. Phone clash pairs 0128 and 0133 would leave (expect 0; otherwise change one phone of each pair first)'
with mobile as (
  select id, name, role, active, phone, right(regexp_replace(phone, '\D', '', 'g'), 10) as ten
  from users where regexp_replace(phone, '[[:space:]()-]', '', 'g') ~ '^(\+?91|0)?[6-9][0-9]{9}$'
)
select count(*) as clash_pairs_expect_0 from (select ten from mobile group by ten having count(*) > 1) c;
with mobile as (
  select id, name, role, active, phone, right(regexp_replace(phone, '\D', '', 'g'), 10) as ten
  from users where regexp_replace(phone, '[[:space:]()-]', '', 'g') ~ '^(\+?91|0)?[6-9][0-9]{9}$'
)
select m.ten as ten_digits, m.name, m.role, m.active, m.phone as saved_as
from mobile m where m.ten in (select ten from mobile group by ten having count(*) > 1)
order by m.ten, m.name;

-- 3. 0128 adds attendance.location_missing (false on every existing row).
\echo '== 3. Attendance rows (each gets location_missing false)'
select count(*) as attendance_rows, min(date) as first_day, max(date) as last_day from attendance;
\if :has_0128
\echo '== 3b. After the deploy: attendance saved with no location'
select count(*) filter (where location_missing) as location_missing, count(*) as rows from attendance;
\endif

-- 4. Review C-1. The opening is dated on or before the first posted entry; once it is posted, nothing
--    else posts before its date. Production has no opening yet; expect 0 entries on production today.
\echo '== 4a. Posted journal entries, and the earliest date (an opening must be on or before it)'
select count(*) as journal_entries, min(date) as earliest_entry_date, max(date) as latest_entry_date from journal_entries;
\echo '== 4b. Entries by source, with the earliest date of each'
select source_type, count(*) as entries, min(date) as earliest, max(date) as latest
from journal_entries group by source_type order by earliest, source_type;
\if :has_0113
\echo '== 4c. After the deploy: openings by status'
select status, as_of, doc_no, created_at at time zone 'Asia/Kolkata' as created_at from opening_balances order by created_at;
\echo '== 4d. After the deploy: entries dated before the posted opening, other than the opening and its reversal (C-1; expect 0)'
select count(*) as before_opening_expect_0
from journal_entries e, opening_balances o
where o.status = 'posted' and e.date < o.as_of and e.source_type <> 'opening_balance';
\echo '== 4e. After the deploy: posted supplier bills whose number is in the opening''s old dues for that party (C-1; expect 0)'
select count(*) as bill_in_opening_expect_0
from purchase_bills b
join opening_balance_rows r on r.section = 'party_dues' and r.party_id = b.party_id and r.doc_no is not null
  and upper(regexp_replace(r.doc_no, '[^A-Za-z0-9]', '', 'g')) = upper(regexp_replace(b.bill_no, '[^A-Za-z0-9]', '', 'g'))
join opening_balances o on o.id = r.opening_id and o.status = 'posted'
where b.status = 'posted';
-- Re-review N-1: the opening's approval refuses (409 OPENING_BILLS_IN_APP) while one of its old bills
-- is also in the app, and a bill's approval refuses one the posted opening holds (BILL_IN_OPENING).
-- This lists them for an opening that is not cancelled (a draft too), and bills in any state but
-- cancelled: supplier bills, and RA bills by the contractor's own bill number. The same party, bill
-- number and financial year, as the app matches them. Run it before approving the opening.
\echo '== 4f. After the deploy: bills in the app that are also old bills in the opening''s dues (N-1; expect 0)'
select count(*) as bill_in_opening_dues_expect_0 from (
  select b.id
  from purchase_bills b
  join opening_balance_rows r on r.section = 'party_dues' and r.party_id = b.party_id and r.ref->>'kind' = 'bill'
    and upper(regexp_replace(r.doc_no, '[^A-Za-z0-9]', '', 'g')) = upper(regexp_replace(b.bill_no, '[^A-Za-z0-9]', '', 'g'))
    and (r.doc_date is null or to_char(r.doc_date - interval '3 months', 'YY') || '-' || to_char(r.doc_date + interval '9 months', 'YY')
                             = to_char(b.bill_date - interval '3 months', 'YY') || '-' || to_char(b.bill_date + interval '9 months', 'YY'))
  join opening_balances o on o.id = r.opening_id and o.status <> 'cancelled'
  where b.status <> 'cancelled'
  union all
  select b.id
  from ra_bills b
  join work_orders w on w.id = b.work_order_id
  join opening_balance_rows r on r.section = 'party_dues' and r.party_id = w.contractor_id and r.ref->>'kind' = 'bill'
    and upper(regexp_replace(r.doc_no, '[^A-Za-z0-9]', '', 'g')) = upper(regexp_replace(b.contractor_bill_no, '[^A-Za-z0-9]', '', 'g'))
    and (r.doc_date is null or to_char(r.doc_date - interval '3 months', 'YY') || '-' || to_char(r.doc_date + interval '9 months', 'YY')
                             = to_char(b.bill_date - interval '3 months', 'YY') || '-' || to_char(b.bill_date + interval '9 months', 'YY'))
  join opening_balances o on o.id = r.opening_id and o.status <> 'cancelled'
  where b.status <> 'cancelled' and coalesce(btrim(b.contractor_bill_no), '') <> ''
) m;
select 'supplier bill' as kind, b.bill_no, b.bill_date, b.status, p.name as party, r.doc_no as opening_doc_no, o.status as opening_status
from purchase_bills b join parties p on p.id = b.party_id
join opening_balance_rows r on r.section = 'party_dues' and r.party_id = b.party_id and r.ref->>'kind' = 'bill'
  and upper(regexp_replace(r.doc_no, '[^A-Za-z0-9]', '', 'g')) = upper(regexp_replace(b.bill_no, '[^A-Za-z0-9]', '', 'g'))
  and (r.doc_date is null or to_char(r.doc_date - interval '3 months', 'YY') || '-' || to_char(r.doc_date + interval '9 months', 'YY')
                           = to_char(b.bill_date - interval '3 months', 'YY') || '-' || to_char(b.bill_date + interval '9 months', 'YY'))
join opening_balances o on o.id = r.opening_id and o.status <> 'cancelled'
where b.status <> 'cancelled'
union all
select 'RA bill', b.contractor_bill_no, b.bill_date, b.status, p.name, r.doc_no, o.status
from ra_bills b join work_orders w on w.id = b.work_order_id join parties p on p.id = w.contractor_id
join opening_balance_rows r on r.section = 'party_dues' and r.party_id = w.contractor_id and r.ref->>'kind' = 'bill'
  and upper(regexp_replace(r.doc_no, '[^A-Za-z0-9]', '', 'g')) = upper(regexp_replace(b.contractor_bill_no, '[^A-Za-z0-9]', '', 'g'))
  and (r.doc_date is null or to_char(r.doc_date - interval '3 months', 'YY') || '-' || to_char(r.doc_date + interval '9 months', 'YY')
                           = to_char(b.bill_date - interval '3 months', 'YY') || '-' || to_char(b.bill_date + interval '9 months', 'YY'))
join opening_balances o on o.id = r.opening_id and o.status <> 'cancelled'
where b.status <> 'cancelled' and coalesce(btrim(b.contractor_bill_no), '') <> ''
order by 5, 2;
\endif

-- 5. 1.1 bank ledgers: a new bank account is added under 1120 on the next free code from 1121.
\echo '== 5. Bank ledgers under 1120, and the codes 1121-1149 already in use (by any ledger)'
select a.code, a.name, a.is_cash_bank, a.active
from accounts a
where a.parent_id = (select id from accounts where system_key = '1120') or a.code between '1121' and '1149'
order by a.code;

-- 6. 3.1 opening stock is refused on a site that already has a stock movement.
\echo '== 6. Projects with stock movements (opening stock will be refused there)'
select p.code, p.name, count(m.id) as movements, min(m.date) as first_movement
from projects p join stock_movements m on m.project_id = p.id
group by p.id, p.code, p.name order by p.code;
\echo '== 6b. Stock movements that would fail the 0123 stock_movements_type_check (expect 0)'
select count(*) as would_fail_expect_0 from stock_movements
where type not in ('GRN_IN', 'ISSUE', 'WASTAGE', 'TRANSFER_IN', 'TRANSFER_OUT', 'ADJUSTMENT', 'RETURN', 'OPENING');

-- 7. 0126 gives every RA bill a posting date equal to its bill date (each was posted on its bill
--    date), then makes it NOT NULL with the check posting_date >= bill_date and a fill trigger. 0132
--    replaces the trigger's function (review M-14).
\echo '== 7a. RA bills 0126 back-fills, by financial year and status'
select fy, status, count(*) as ra_bills, min(bill_date) as first_bill_date, max(bill_date) as last_bill_date
from ra_bills group by fy, status order by fy, status;
\echo '== 7b. RA bills that could stop 0126 (expect 0: a bill with no bill date cannot be back-filled)'
select count(*) as would_fail_expect_0 from ra_bills where bill_date is null;
\echo '== 7c. RA bills dated in a month that is locked today (back-filled to the bill date like every other; listed for the record)'
select b.fy, to_char(b.bill_date, 'YYYY-MM') as month, b.status, count(*) as ra_bills
from ra_bills b
join fiscal_periods f on f.month = date_trunc('month', b.bill_date)::date and f.locked_at is not null
group by 1, 2, 3 order by 1, 2, 3;
\echo '== 7d. Posted RA bills whose journal is not on their bill date (expect 0: 0126 takes the bill date as the posting date)'
select count(*) as journal_not_on_bill_date_expect_0
from ra_bills b join journal_entries e on e.id = b.journal_entry_id
where b.status = 'posted' and e.date <> b.bill_date;
\if :has_0126
\echo '== 7e. After the deploy: RA bills with no posting date (expect 0) or one before the bill date (expect 0), and late bills'
select count(*) filter (where posting_date is null) as without_posting_date_expect_0,
       count(*) filter (where posting_date < bill_date) as before_bill_date_expect_0,
       count(*) filter (where posting_date > bill_date) as posted_late
from ra_bills;
\echo '== 7f. After the deploy: the fill trigger present (expect true), and its 0132 function (expect true)'
select exists (select 1 from pg_trigger where tgname = 'ra_bills_fill_posting_date' and not tgisinternal) as fill_trigger_expect_true,
       :'has_0132' as follows_bill_date_expect_true;
\echo '== 7g. M-14 roll-forward: RA bills whose journal date differs from their posting date (expect 0)'
select count(*) as journal_not_on_posting_date_expect_0
from ra_bills b join journal_entries e on e.id = b.journal_entry_id
where e.date <> b.posting_date;
select b.id, b.doc_no, b.bill_date, b.posting_date, e.entry_no, e.date as journal_date
from ra_bills b join journal_entries e on e.id = b.journal_entry_id
where e.date <> b.posting_date
order by b.bill_date, b.doc_no;
\endif

-- 8. 2.5: a unit on a development project is booked only once the project has a RERA number or a
--    recorded exemption. Existing bookings are not touched.
\echo '== 8. Development projects with bookings but no RERA number (and no exemption, after the deploy)'
\if :has_0120
select p.code, p.name, p.status, count(b.id) filter (where b.stage <> 'cancelled') as live_bookings, count(b.id) as all_bookings
from projects p left join bookings b on b.project_id = p.id
where p.type = 'development' and coalesce(btrim(p.rera_no), '') = '' and p.rera_exempt_reason is null
group by p.id, p.code, p.name, p.status order by p.code;
\else
select p.code, p.name, p.status, count(b.id) filter (where b.stage <> 'cancelled') as live_bookings, count(b.id) as all_bookings
from projects p left join bookings b on b.project_id = p.id
where p.type = 'development' and coalesce(btrim(p.rera_no), '') = ''
group by p.id, p.code, p.name, p.status order by p.code;
\endif

-- 9. 2.3 quote tiers: a tier with no cost rate shows no margin; "checked" is new in 0119.
\echo '== 9. Quote tiers with no cost rate'
select tier, label, rate_paise, cost_rate_paise from quote_tiers where cost_rate_paise is null order by tier;
\if :has_0119
\echo '== 9b. After the deploy: quote tiers checked (none before the owner checks them)'
select count(*) filter (where checked_at is not null) as checked, count(*) as tiers from quote_tiers;
\endif

-- 10. 0122 adds quotations.kind = 'turnkey' to every quotation and widens quotations_accepted_check
--     to: a works quotation has no tier; a turnkey one has a tier exactly when it is accepted. Every
--     existing quotation must already pass the turnkey half. The count is the check itself: a CHECK
--     passes a row it reads as null, as on every quotation with no outcome yet (re-review N-2), so
--     those are not counted. Before 0122 there is no kind column, and to_jsonb reads it as null.
\echo '== 10. Quotations by status and outcome; those that would fail the 0122 accepted check (expect 0)'
select status, coalesce(outcome, '-') as outcome, count(*) as quotations from quotations group by 1, 2 order by 1, 2;
select count(*) as would_fail_expect_0 from quotations q
where not coalesce(case when to_jsonb(q)->>'kind' = 'works' then q.accepted_tier is null
                        else (q.outcome = 'accepted') = (q.accepted_tier is not null) end, true);
\if :has_0122
\echo '== 10b. After the deploy: quotations by kind'
select kind, count(*) as quotations from quotations group by kind order by kind;
\endif

-- 11. Design 11 (Getting started) reads the company settings. Values that are set are not printed.
\echo '== 11. Company settings design 11 reads (set or not; "no row" means the app adds it, empty, when it starts)'
select k.key,
       case when s.key is null then 'no row'
            when k.key in ('company.name', 'compliance.start_period') then s.value::text
            when s.value = 'null'::jsonb or s.value = '""'::jsonb then 'not set' else 'set' end as value
from (values ('company.name'), ('company.address'), ('company.gstin'), ('company.pan'), ('company.tan'), ('company.client_bank'), ('compliance.start_period')) as k(key)
left join settings s on s.key = k.key
order by k.key;

-- 12. 4.6: an escalation level whose role has no active user goes to the owner. 0125 adds one rule.
\echo '== 12a. Escalation levels whose role has no active user (their alerts now go to the owner)'
select r.source, r.name, l.level, l.role
from escalation_rules r
cross join lateral (values (1, r.level1_role), (2, r.level2_role), (3, r.level3_role)) as l(level, role)
where l.role is not null and not exists (select 1 from users u where u.role = l.role and u.active)
order by r.source, l.level;
\echo '== 12b. The headcount_reached rule (expect 0 before the deploy, 1 after)'
select count(*) as headcount_rules from escalation_rules where source = 'headcount_reached';

-- 13. 0131 builds an index on audit_log (actor_id, at) without CONCURRENTLY: it blocks writes to
--     audit_log while it builds. Stop the app.
\echo '== 13. audit_log rows, and the index (expect false before, true after)'
select count(*) as audit_log_rows, :'has_0131' as actor_index_present from audit_log;

-- 14. Dashboard designs: users who chose their own design keep it (not moved to Getting started).
\echo '== 14. The company default design, the role defaults, and users with their own design'
select key, value from settings where key in ('dashboard.default_design', 'dashboard.role_defaults') order by key;
select p.value as design, count(*) as users from user_preferences p where p.key = 'dashboard.design' group by p.value order by 1;

-- 15. 0129 adds a null place_id to snags and qa_inspections; 0130 reads the active QA templates.
\echo '== 15. Snags and inspections (each gets a null place), and active QA templates'
select 'snags' as table_name, status, count(*) as row_count from snags group by status
union all select 'qa_inspections', status, count(*) from qa_inspections group by status
union all select 'qa_templates', case when active then 'active' else 'inactive' end, count(*) from qa_templates group by active
order by 1, 2;

-- 16. Checks added on existing rows by 0114, 0118, 0119 and 0120 start on null columns, so they hold.
--     0121 widens the import_runs kind check: every existing run must already be one of the kinds.
\if :has_0115
\echo '== 16. Import runs that would fail the 0121 import_runs_kind_check (expect 0)'
select count(*) as would_fail_expect_0 from import_runs
where kind not in ('items', 'parties', 'labourers', 'opening_stock', 'rate_card', 'trade_rates');
\endif

rollback;
