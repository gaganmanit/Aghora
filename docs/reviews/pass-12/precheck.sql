-- Pass 12 production pre-check (plan's review checklist and the review of 26 Dec 2026: C-1, I-1,
-- I-2, I-4 and M-9, and the re-review's deploy note 2 in section 18, narrowed by Pass 13 T-1;
-- migrations 0134-0159; there is no 0138, 0143, 0152 or 0153).
-- READ ONLY. Run before deploying, against the database as it is (production is at 0133), e.g.
--   docker compose exec -T postgres psql -U aghora -d aghora -v ON_ERROR_STOP=1 -f - < precheck.sql
-- Run it again after the deploy: the parts that read a later table or column check first whether
-- it exists. The transaction is read-only and ends in ROLLBACK: it cannot change data.
-- A "works booking" is a booking whose quotation is a works quotation (quotations.kind = 'works').

begin transaction isolation level repeatable read read only;

\echo '== 0. Where the database is: migrations applied, and which Pass 12 changes are there yet'
select count(*) as migrations_applied,
       to_timestamp(max(created_at) / 1000.0) at time zone 'Asia/Kolkata' as last_migration_when
from drizzle.__drizzle_migrations;
select to_regclass('public.job_lines') is not null as has_0134 \gset
select to_regclass('public.job_measurements') is not null as has_0136 \gset
select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'bookings' and column_name = 'billing_mode') as has_0139 \gset
select to_regclass('public.works_bills') is not null as has_0140 \gset
select to_regclass('public.works_final_accounts') is not null as has_0141 \gset
select to_regclass('public.booking_extra_lines') is not null as has_0144 \gset
select to_regclass('public.attendance_shares') is not null as has_0146 \gset
select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'stock_movements' and column_name = 'trade') as has_0147 \gset
select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'qa_templates' and column_name = 'trade') as has_0150 \gset
select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'handovers' and column_name = 'kind') as has_0151 \gset
select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'contractor_profiles' and column_name = 'trade_keys') as has_0154 \gset
select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'measurement_books' and column_name = 'job_measurement_id') as has_0155 \gset
select to_regclass('public.work_order_opening_advances') is not null as has_0156 \gset
select to_regclass('public.voucher_payables') is not null as has_0157 \gset
select to_regclass('public.works_final_account_extras') is not null as has_0158 \gset
select to_regclass('public.works_old_invoice_acks') is not null as has_0159 \gset
select :'has_0134' as has_0134_job_lines, :'has_0136' as has_0136_measurements, :'has_0139' as has_0139_billing_mode,
       :'has_0140' as has_0140_works_bills, :'has_0141' as has_0141_final_accounts, :'has_0144' as has_0144_extra_lines,
       :'has_0146' as has_0146_shares, :'has_0147' as has_0147_trade_tags, :'has_0150' as has_0150_qa_trade,
       :'has_0151' as has_0151_works_handover, :'has_0154' as has_0154_trade_keys, :'has_0155' as has_0155_copied_books,
       :'has_0156' as has_0156_opening_advances, :'has_0157' as has_0157_voucher_payables, :'has_0158' as has_0158_final_extras;

-- 1. Row counts of the tables 0134-0158 change or read (review M-9: 0147 adds checks to
--    stock_movements and site_cash_entries, validated with a full scan, and 0151 drops and re-adds
--    the handovers dlp_source check: both take locks, so stop the app). 0134 inserts job lines from
--    quotation_lines; 0139 adds columns to bookings and booking_stages; 0142 adds two escalation
--    rules; 0144 adds three columns to booking_extras; 0145 one to quotations and bookings; 0147 one
--    to project_tasks and three to site_cash_entries; 0150 one to qa_templates and tags the starter
--    codes; 0151 one to quotations and one (NOT NULL, default 'unit') to handovers; 0154 one (NOT
--    NULL, default '{}') to contractor_profiles and one to rate_card_items, with a GIN index; 0155
--    two to work_order_items and one to measurement_books.
\echo '== 1. Row counts of the tables the migrations touch'
select 'booking_extras' as table_name, count(*) as row_count from booking_extras
union all select 'booking_stages', count(*) from booking_stages
union all select 'bookings', count(*) from bookings
union all select 'contractor_profiles', count(*) from contractor_profiles
union all select 'escalation_rules', count(*) from escalation_rules
union all select 'handovers', count(*) from handovers
union all select 'measurement_books', count(*) from measurement_books
union all select 'opening_balance_rows', count(*) from opening_balance_rows
union all select 'project_tasks', count(*) from project_tasks
union all select 'projects', count(*) from projects
union all select 'qa_templates', count(*) from qa_templates
union all select 'quotation_lines', count(*) from quotation_lines
union all select 'quotations', count(*) from quotations
union all select 'ra_bills', count(*) from ra_bills
union all select 'rate_card_items', count(*) from rate_card_items
union all select 'sales_invoices', count(*) from sales_invoices
union all select 'site_cash_entries', count(*) from site_cash_entries
union all select 'stock_movements', count(*) from stock_movements
union all select 'vouchers', count(*) from vouchers
union all select 'work_order_items', count(*) from work_order_items
order by 1;
\echo '== 1b. The new tables (expect absent before the deploy; present after)'
select t.name as table_name, to_regclass('public.' || t.name) is not null as present
from (values ('job_lines'), ('quotation_line_measures'), ('job_measurements'), ('job_measurement_rows'), ('works_bills'),
             ('works_bill_lines'), ('works_final_accounts'), ('works_final_account_lines'), ('works_final_account_credit_notes'),
             ('booking_extra_lines'), ('attendance_shares'), ('trade_rate_norms'), ('client_material_moves'),
             ('work_order_opening_advances'), ('voucher_payables'), ('party_payment_requests'), ('works_final_account_extras')) as t(name)
order by 1;

-- 2. 0134 copies the quotation lines of every works booking that is not cancelled into job_lines.
\echo '== 2a. Works quotations by status and outcome'
select status, coalesce(outcome, '-') as outcome, count(*) as quotations from quotations where kind = 'works' group by 1, 2 order by 1, 2;
\echo '== 2b. Works bookings that are not cancelled, with their quotation lines (0134 copies each line)'
select b.booking_no, b.stage, p.code as project, count(l.id) as quotation_lines
from bookings b join quotations q on q.id = b.quotation_id join projects p on p.id = b.project_id
left join quotation_lines l on l.quotation_id = q.id
where q.kind = 'works' and b.stage <> 'cancelled'
group by b.booking_no, b.stage, p.code order by b.booking_no;
\echo '== 2c. Bookings by kind of quotation and stage (turnkey bookings get no job lines)'
select coalesce(q.kind, 'no quotation') as quotation_kind, b.stage, count(*) as bookings
from bookings b left join quotations q on q.id = b.quotation_id group by 1, 2 order by 1, 2;
\if :has_0134
\echo '== 2d. After the deploy: works bookings whose job lines (quoted) differ from their quotation lines (expect 0)'
select count(*) as differ_expect_0 from (
  select b.id from bookings b join quotations q on q.id = b.quotation_id
  where q.kind = 'works' and b.stage <> 'cancelled'
    and (select count(*) from quotation_lines l where l.quotation_id = q.id)
        <> (select count(*) from job_lines j where j.booking_id = b.id and j.source = 'quoted')) d;
\echo '== 2e. After the deploy: job lines on bookings that are not works bookings (turnkey; expect 0)'
select count(*) as turnkey_job_lines_expect_0
from job_lines j join bookings b on b.id = j.booking_id left join quotations q on q.id = b.quotation_id
where coalesce(q.kind, 'turnkey') <> 'works';
\endif

-- 3. 0139 adds booking_stages.works_trigger and bookings.billing_mode, both null on existing rows: an
--    existing works booking reads as billed by stages, and its stages are matched by name.
\echo '== 3. Stages of works bookings that are not cancelled, and their demands'
select b.booking_no, s.line_no, s.name, s.amount_paise, coalesce(i.status, 'not demanded') as demand
from booking_stages s join bookings b on b.id = s.booking_id join quotations q on q.id = b.quotation_id
left join sales_invoices i on i.id = s.sales_invoice_id
where q.kind = 'works' and b.stage <> 'cancelled'
order by b.booking_no, s.line_no;
\if :has_0139
\echo '== 3b. After the deploy: works bookings by billing mode (null reads as by stages), and stages by trigger'
select coalesce(b.billing_mode, 'null (by stages)') as billing_mode, count(*) as works_bookings
from bookings b join quotations q on q.id = b.quotation_id where q.kind = 'works' and b.stage <> 'cancelled' group by 1 order by 1;
select coalesce(s.works_trigger, 'null (by name)') as works_trigger, count(*) as stages
from booking_stages s join bookings b on b.id = s.booking_id join quotations q on q.id = b.quotation_id
where q.kind = 'works' group by 1 order by 1;
\endif

-- 4. Review C-1. A stage demanded before the ERP (a client_stages row of kind 'stage' in an opening
--    that is not cancelled). With the fix, the works final account counts it as billed (an advance
--    stage also as advance billed), and the switch to billing by measurement is refused while one
--    exists. More than 0 is expected on live data and safe now; it was the case the review found.
\echo '== 4a. Works bookings with a stage demanded before the ERP (review C-1)'
select count(distinct b.id) as works_bookings_with_before_erp_stages
from opening_balance_rows r join opening_balances o on o.id = r.opening_id
join bookings b on b.id::text = r.ref->>'bookingId' join quotations q on q.id = b.quotation_id
where o.status <> 'cancelled' and r.section = 'client_stages' and r.ref->>'kind' = 'stage' and q.kind = 'works';
\echo '== 4b. Those rows: booking, stage, opening, demanded and received (with GST)'
select b.booking_no, b.stage as booking_stage, s.name as stage, s.amount_paise as stage_before_gst, o.status as opening, o.doc_no as opening_no,
       r.doc_no as old_bill, r.doc_date as old_bill_date, (r.ref->>'demandedPaise')::bigint as demanded_paise, (r.ref->>'receivedPaise')::bigint as received_paise
from opening_balance_rows r join opening_balances o on o.id = r.opening_id
join bookings b on b.id::text = r.ref->>'bookingId' join quotations q on q.id = b.quotation_id
left join booking_stages s on s.id::text = r.ref->>'stageId'
where o.status <> 'cancelled' and r.section = 'client_stages' and r.ref->>'kind' = 'stage' and q.kind = 'works'
order by b.booking_no, s.line_no;
\if :has_0139
\echo '== 4c. After the deploy: works bookings billed by measurement with a non-advance stage demanded before the ERP (expect 0)'
select count(*) as measurement_with_before_erp_expect_0
from opening_balance_rows r join opening_balances o on o.id = r.opening_id
join bookings b on b.id::text = r.ref->>'bookingId' join booking_stages s on s.id::text = r.ref->>'stageId'
where o.status <> 'cancelled' and r.section = 'client_stages' and r.ref->>'kind' = 'stage'
  and b.billing_mode = 'measurement' and coalesce(s.works_trigger, '') not in ('on_booking', 'start_of_work');
\endif

-- 5. Review I-1. An extra by quantity (one with lines) demanded on its own invoice while the job is
--    billed by stages. With the fix, the switch to measurement is refused while its demand is live.
--    Extras with lines arrive with 0144, so before the deploy this is 0 by construction.
\if :has_0144
\echo '== 5. After the deploy: works bookings by stages with a demanded extra that has lines (review I-1)'
select b.booking_no, coalesce(b.billing_mode, 'null (by stages)') as billing_mode, e.extra_no, i.status as demand
from booking_extras e join bookings b on b.id = e.booking_id join quotations q on q.id = b.quotation_id
join sales_invoices i on i.id = e.sales_invoice_id
where q.kind = 'works' and coalesce(b.billing_mode, 'stages') = 'stages' and i.status <> 'cancelled'
  and exists (select 1 from booking_extra_lines x where x.extra_id = e.id)
order by b.booking_no, e.extra_no;
\else
\echo '== 5. Before the deploy: extras have no lines yet (0144), so no works booking has a demanded extra with lines: 0'
select 0 as works_bookings_with_demanded_extra_lines;
\endif

-- 6. Review I-2. An agreed lump-sum extra (no lines) not yet demanded on a works booking. With the
--    fix, signing the final account demands it as a draft invoice of its own.
\echo '== 6. Agreed lump-sum extras not yet demanded on works bookings (review I-2)'
\if :has_0144
select b.booking_no, e.extra_no, e.description, e.amount_paise
from booking_extras e join bookings b on b.id = e.booking_id join quotations q on q.id = b.quotation_id
left join sales_invoices i on i.id = e.sales_invoice_id
where q.kind = 'works' and b.stage <> 'cancelled' and e.status = 'agreed' and (e.sales_invoice_id is null or i.status = 'cancelled')
  and not exists (select 1 from booking_extra_lines x where x.extra_id = e.id)
order by b.booking_no, e.extra_no;
\else
select b.booking_no, e.extra_no, e.description, e.amount_paise
from booking_extras e join bookings b on b.id = e.booking_id join quotations q on q.id = b.quotation_id
left join sales_invoices i on i.id = e.sales_invoice_id
where q.kind = 'works' and b.stage <> 'cancelled' and e.status = 'agreed' and (e.sales_invoice_id is null or i.status = 'cancelled')
order by b.booking_no, e.extra_no;
\endif
\echo '== 6b. Extras on works bookings by status and demand'
select e.status, case when e.sales_invoice_id is null then 'not demanded' else coalesce(i.status, '?') end as demand, count(*) as extras
from booking_extras e join bookings b on b.id = e.booking_id join quotations q on q.id = b.quotation_id
left join sales_invoices i on i.id = e.sales_invoice_id where q.kind = 'works' group by 1, 2 order by 1, 2;

-- 7. 0150 tags the starter QA templates with their trade where none is set (EXC, PCC, RCC-FTG,
--    RCC-COL, RCC-SLAB, BRICK, PLASTER, PLUMB-PT, ELEC, WPF, FLOOR); others stay null.
--    seedQaTemplates adds PAINT, FCEIL, DOORWIN and DEMO on start only where the code is absent.
\echo '== 7. QA templates by code'
select code, name, stage, active from qa_templates order by code;
\if :has_0150
\echo '== 7b. After the deploy: QA templates and their trade'
select code, coalesce(trade, 'null') as trade from qa_templates order by code;
\endif

-- 8. 0151 widens handovers_dlp_source_check (adds 'quotation'); every existing row must pass.
\echo '== 8. Handovers by DLP source (each must be null, agreement, development, setting or quotation)'
select coalesce(dlp_source, 'null') as dlp_source, status, count(*) as handovers from handovers group by 1, 2 order by 1, 2;
select count(*) as would_fail_0151_expect_0 from handovers where dlp_source is not null and dlp_source not in ('agreement', 'development', 'setting', 'quotation');

-- 9. 0147 adds nullable trade columns and checks to stock_movements and site_cash_entries (and an
--    item and quantity to site cash). New columns start null, so every existing row passes.
\echo '== 9. Stock movements by type, and site cash entries by kind and status'
select 'stock_movements' as table_name, type as kind, count(*) as row_count from stock_movements group by type
union all select 'site_cash_entries', kind || ' ' || status, count(*) from site_cash_entries group by kind, status
order by 1, 2;
\if :has_0147
\echo '== 9b. After the deploy: rows that break the 0147 checks (expect 0 each)'
select (select count(*) from stock_movements where trade is not null and type not in ('ISSUE', 'RETURN')) as stock_trade_expect_0,
       (select count(*) from site_cash_entries where (item_id is null) <> (item_qty is null) or (item_id is not null and kind <> 'spend')) as cash_item_expect_0;
\endif

-- 10. 4.3: the posted opening's advances paid to contractors (1140), by contractor and project. Each
--     can be applied to a work order (0156) and recovered from its bills.
\echo '== 10. Posted opening rows of contractor advances (1140), by contractor and project'
select pa.name as contractor, coalesce(p.code, 'no project') as project, count(*) as rows, sum(r.debit_paise - r.credit_paise) as advance_paise
from opening_balance_rows r join opening_balances o on o.id = r.opening_id and o.status = 'posted'
join parties pa on pa.id = r.party_id left join projects p on p.id = r.project_id
left join accounts a on a.id = r.account_id
where (r.section = 'party_dues' and r.ref->>'kind' = 'advance_paid') or a.code = '1140'
group by pa.name, p.code order by 1, 2;
\if :has_0156
\echo '== 10b. After the deploy: opening advances applied to work orders'
select count(*) as applied_rows, coalesce(sum(amount_paise), 0) as applied_paise from work_order_opening_advances;
\endif

-- 11. 4.5: RA bills by contractor and financial year, with gross (the 194C year totals; the limits
--     do nothing until the CA fills them in).
\echo '== 11. Posted RA bills by contractor and financial year'
select pa.name as contractor, r.fy, count(*) as bills, sum(r.gross_paise) as gross_paise
from ra_bills r join parties pa on pa.id = r.contractor_id where r.status = 'posted' group by pa.name, r.fy order by 1, 2;

-- 12. 0157 adds voucher_payables for one payment against several bills; vouchers.payable_kind is unchanged.
\echo '== 12. Vouchers with a payable kind, by kind and status'
select payable_kind, status, count(*) as vouchers from vouchers where payable_kind is not null group by 1, 2 order by 1, 2;

-- 13. 2.6: a works job's project code from the client's surname; codes that share a stem. 4.8: the
--     works jobs list leaves closed projects out by default.
\echo '== 13a. Project codes that share a stem (TK-SHARMA and TK-SHARMA-2)'
select regexp_replace(code, '-[0-9]+$', '') as stem, string_agg(code, ', ' order by code) as codes
from projects group by 1 having count(*) > 1 order by 1;
\echo '== 13b. Projects by status'
select status, count(*) as projects from projects group by status order by 1;

-- 14. 0142 adds two escalation rules (expect none before, one each after).
\echo '== 14. Escalation rules for the two works reminders (expect 0 and 0 before; 1 and 1 after)'
select s.source, count(r.id) as rules
from (values ('works_measured_not_billed'), ('works_final_account_due')) as s(source)
left join escalation_rules r on r.source = s.source group by s.source order by 1;

-- 15. 4.1 and 0154: contractors' trades from the list; old free text is kept, not converted.
\echo '== 15. Contractor profiles with free-text trades'
select count(*) as profiles, count(*) filter (where coalesce(btrim(trades), '') <> '') as with_free_text_trades from contractor_profiles;
\if :has_0154
\echo '== 15b. After the deploy: contractor profiles by number of trades from the list'
select cardinality(trade_keys) as trades_from_list, count(*) as profiles from contractor_profiles group by 1 order by 1;
\endif

-- 16. 3.4 (0146): half days shared across jobs start empty; existing half-day rows are unchanged.
\echo '== 16. Attendance by status, and project tasks (0147 gives each a null trade)'
select status, count(*) as attendance_rows from attendance group by status order by 1;
select count(*) as project_tasks from project_tasks;

-- 17. After the deploy: works bills, final accounts and what signing raised.
\if :has_0141
\echo '== 17. After the deploy: works bills by kind and invoice status, and final accounts by status'
select wb.kind, i.status, count(*) as bills, sum(wb.taxable_paise) as taxable_paise
from works_bills wb join sales_invoices i on i.id = wb.sales_invoice_id group by 1, 2 order by 1, 2;
select status, count(*) as final_accounts from works_final_accounts group by status order by 1;
\endif
\if :has_0158
\echo '== 17b. After the deploy: extras demanded on signing (0158)'
select count(*) as extra_demands from works_final_account_extras;
\endif

-- 18. Re-review deploy note 2, narrowed by Pass 13 T-1. An old client invoice entered in an opening
--     that is not cancelled as dues (party_dues, kind 'invoice') that could be for a works job: on
--     the site of a works booking of that client that is not cancelled, in an opening that starts on
--     or after the booking date (a job booked after the start day cannot have been billed before the
--     ERP; a row with no site no longer counts). Such a row keeps only what was still due on the
--     start day, so the works final account cannot count it as billed. Signing that booking's final
--     account is refused (409 WORKS_FINAL_ACCOUNT_OLD_INVOICE) until the row is corrected in the
--     opening, while the opening is not approved, or, once it is approved, until the owner checks it
--     on the final account with a reason (once per booking; 18b lists the checks after the deploy).
--     Rows listed are not a deploy blocker: note them for the owner.
\echo '== 18. Old client invoices in the opening dues that could be for a works job: on its site, opening on or after the booking date'
select b.booking_no, r.doc_no, r.doc_date, r.debit_paise, o.status, o.as_of, b.booking_date
from opening_balance_rows r join opening_balances o on o.id = r.opening_id and o.status <> 'cancelled'
join bookings b on b.client_party_id = r.party_id and b.project_id = r.project_id and b.booking_date <= o.as_of
join quotations q on q.id = b.quotation_id
where r.section = 'party_dues' and r.ref->>'kind' = 'invoice' and q.kind = 'works' and b.stage <> 'cancelled'
order by b.booking_no, r.doc_no;
\if :has_0159
\echo '== 18b. After the deploy: old invoices the owner checked for a works job (0159)'
select b.booking_no, a.doc_no, u.name as checked_by, a.acknowledged_at at time zone 'Asia/Kolkata' as checked_at, a.reason
from works_old_invoice_acks a join bookings b on b.id = a.booking_id join users u on u.id = a.acknowledged_by
order by b.booking_no, a.doc_no;
\endif

rollback;
