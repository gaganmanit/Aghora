-- Pass 10 production pre-check (review of 24 Dec 2026: I-1 to I-6 and M-1 to M-14, and the
-- re-review's N-3; migrations 0094-0112; there is no 0099 or 0109).
-- READ ONLY. Run before deploying, against the database as it is (production is at 0093), e.g.
--   docker compose exec -T postgres psql -U aghora -d aghora -v ON_ERROR_STOP=1 -f - < precheck.sql
-- It can be run again after the deploy: the parts that read a later table or column check first
-- whether it exists. The transaction is read-only and ends in ROLLBACK: it cannot change data.

begin transaction isolation level repeatable read read only;

\echo '== 0. Where the database is: migrations applied, and which Pass 10 changes are there yet'
select count(*) as migrations_applied,
       to_timestamp(max(created_at) / 1000.0) at time zone 'Asia/Kolkata' as last_migration_when
from drizzle.__drizzle_migrations;
select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'purchase_bills' and column_name = 'posting_date') as has_0094 \gset
select to_regclass('public.gst_set_offs') is not null as has_0095 \gset
select to_regclass('public.wip_worksheets') is not null as has_0104 \gset
select to_regclass('public.tds_certificates') is not null as has_0111 \gset
select exists (select 1 from pg_trigger where tgname = 'purchase_bills_fill_posting_date' and not tgisinternal) as has_0112 \gset
select :'has_0094' as has_0094_posting_date, :'has_0095' as has_0095_set_offs, :'has_0104' as has_0104_wip,
       :'has_0111' as has_0111_tds_certificates, :'has_0112' as has_0112_posting_date_fill;

-- 1. Row counts of the tables 0094-0112 change or read. 0094 and 0112 rewrite and lock
--    purchase_bills, 0111 re-checks compliance_filings, 0100/0105/0106/0110 add columns to bookings,
--    equipment_hires, work_orders and handovers. 0096 and 0104 add accounts; 0098, 0100, 0105, 0106,
--    0108 and 0110 add escalation rules. The rest are new tables (0 rows before the deploy).
\echo '== 1. Row counts of the tables the migrations touch'
select 'purchase_bills' as table_name, count(*) as row_count from purchase_bills
union all select 'compliance_filings', count(*) from compliance_filings
union all select 'bookings', count(*) from bookings
union all select 'equipment_hires', count(*) from equipment_hires
union all select 'work_orders', count(*) from work_orders
union all select 'handovers', count(*) from handovers
union all select 'accounts', count(*) from accounts
union all select 'escalation_rules', count(*) from escalation_rules
union all select 'fiscal_periods (locked)', count(*) from fiscal_periods where locked_at is not null
union all select 'dms_documents', count(*) from dms_documents
union all select 'vouchers', count(*) from vouchers
union all select 'sales_invoices', count(*) from sales_invoices
order by 1;
\echo '== 1b. The new tables (expect absent before the deploy; their rows after it)'
select t.name as table_name, to_regclass('public.' || t.name) is not null as present
from (values ('gst_portal_credit'), ('gst_set_offs'), ('depreciation_runs'), ('balance_confirmations'), ('sales_credit_notes'),
             ('sales_credit_note_lines'), ('booking_credits'), ('booking_final_accounts'), ('client_tds_checks'), ('wip_worksheets'),
             ('site_cash_counts'), ('tds_certificates'), ('compliance_own_dates')) as t(name)
order by 1;

-- 2. 0094 gives every existing purchase bill a posting date equal to its bill date (the books
--    already took each bill on its bill date, so no figure moves), then makes it NOT NULL with the
--    check posting_date >= bill_date. All existing bills are back-filled; the table is locked while
--    it runs (stop the app).
\echo '== 2a. Purchase bills 0094 back-fills, by financial year and status'
select fy, status, count(*) as bills, min(bill_date) as first_bill_date, max(bill_date) as last_bill_date,
       sum(total_paise) as total_paise
from purchase_bills group by fy, status order by fy, status;
\echo '== 2b. Bills that could stop 0094 (expect 0: a bill with no bill date cannot be back-filled)'
select count(*) as would_fail from purchase_bills where bill_date is null;
\echo '== 2c. Bills dated in a month that is locked today (back-filled to the bill date like every other; listed for the record)'
select b.fy, to_char(b.bill_date, 'YYYY-MM') as month, b.status, count(*) as bills
from purchase_bills b
join fiscal_periods f on f.month = date_trunc('month', b.bill_date)::date and f.locked_at is not null
group by 1, 2, 3 order by 1, 2, 3;
\if :has_0094
\echo '== 2d. After the deploy: bills with no posting date (expect 0) or one before the bill date (expect 0), and late bills'
select count(*) filter (where posting_date is null) as without_posting_date_expect_0,
       count(*) filter (where posting_date < bill_date) as before_bill_date_expect_0,
       count(*) filter (where posting_date > bill_date) as posted_late,
       count(*) filter (where posting_date > bill_date and extract(year from posting_date - interval '3 months') <> extract(year from bill_date - interval '3 months')) as late_into_another_fy
from purchase_bills;
\endif

-- 3. Review I-1. A filed GSTR-3B's set-off journal is dated the month's last day; when that month
--    is locked it is dated the first open day after it (the GST month is kept on the set-off). The
--    months below are filed and locked: their set-off, when made after the deploy, takes the first
--    open day. Nothing has to be unlocked.
\echo '== 3a. GSTR-3B filings, with whether the month is locked and the day its set-off journal would take'
select c.period, c.filed_on, c.reference, (f.locked_at is not null) as month_locked,
       case when f.locked_at is null then (date_trunc('month', (c.period || '-01')::date) + interval '1 month - 1 day')::date
            else (select min(d)::date from generate_series(date_trunc('month', (c.period || '-01')::date) + interval '1 month', now() + interval '400 days', interval '1 month') d
                  where not exists (select 1 from fiscal_periods x where x.month = d::date and x.locked_at is not null)) end as set_off_journal_date
from compliance_filings c
left join fiscal_periods f on f.month = (c.period || '-01')::date
where c.kind = 'gstr3b'
order by c.period;
\echo '== 3b. Locked months, oldest first'
select to_char(month, 'YYYY-MM') as month, locked_at at time zone 'Asia/Kolkata' as locked_at
from fiscal_periods where locked_at is not null order by month;
\if :has_0095
\echo '== 3c. After the deploy: set-offs by month, their journal and payment, and the journal date (I-1, I-2)'
select s.period, j.doc_no as journal, j.status as journal_status, j.date as journal_date,
       p.doc_no as payment, p.status as payment_status,
       (j.date > (date_trunc('month', (s.period || '-01')::date) + interval '1 month - 1 day')::date) as dated_after_month_end
from gst_set_offs s
join vouchers j on j.id = s.journal_voucher_id
left join vouchers p on p.id = s.payment_voucher_id
order by s.period;
\echo '== 3d. Set-offs whose journal is cancelled while their GST payment is not (I-2; expect 0)'
select count(*) as payment_left_without_journal_expect_0
from gst_set_offs s
join vouchers j on j.id = s.journal_voucher_id
join vouchers p on p.id = s.payment_voucher_id
where j.status = 'cancelled' and p.status <> 'cancelled';
\endif

-- 4. 0111 replaces the filing kinds check with one that adds advance_tax. Every existing filing must
--    already be one of the old kinds.
\echo '== 4a. Filings by kind'
select kind, count(*) as filings, min(period) as first_period, max(period) as last_period
from compliance_filings group by kind order by kind;
\echo '== 4b. Filings that would fail the 0111 compliance_filings_kind_check (expect 0)'
select count(*) as would_fail from compliance_filings
where kind not in ('gstr1', 'gstr3b', 'tds_deposit', 'tds_return', 'iff', 'advance_tax');

-- 5. Review M-7. TDS certificates are listed when a quarter's statement is marked filed. A quarter
--    marked filed before Pass 10 has no list: its row shows "List not made yet" until the accountant
--    presses Make list (after the deploy).
\echo '== 5a. TDS statements filed before the deploy (each needs Make list afterwards)'
select period as quarter, filed_on, reference from compliance_filings where kind = 'tds_return' order by period;
\if :has_0111
\echo '== 5b. After the deploy: filed quarters and how many certificates are listed for each'
select c.period as quarter, c.filed_on, count(t.id) as certificates_listed,
       count(t.id) filter (where t.given_on is not null) as given
from compliance_filings c left join tds_certificates t on t.quarter = c.period
where c.kind = 'tds_return' group by c.period, c.filed_on order by c.period;
\endif

-- 6. 0096 adds 5970 Depreciation under 5000, and 0104 adds 1196 Unbilled work under 1100 and 2180
--    Billed ahead of work under 2100, each only if no account has that code or key. A code already
--    used by another account would make the insert skip, and the app would not find its account.
\echo '== 6a. The parent groups (expect 3 rows, all groups)'
select system_key, code, name, is_group from accounts where system_key in ('5000', '1100', '2100') order by system_key;
\echo '== 6b. Accounts already using 5970, 1196 or 2180 (expect none before; after, one each with the same key)'
select code, system_key, name, kind, is_group from accounts
where code in ('5970', '1196', '2180') or system_key in ('5970', '1196', '2180') order by code;

-- 7. Escalation rules 0098-0110 add, each only if its source has no rule yet.
\echo '== 7. Rules for the Pass 10 sources (expect none before; one each after)'
select source, name, level1_role, level2_role, level3_role from escalation_rules
where source in ('msme_year_end', 'completion_near', 'hire_overdue', 'retention_due', 'wages_unpaid', 'dlp_ticket_overdue', 'dlp_ending')
order by source;

-- 8. New columns with checks on existing rows: all start null, so the checks hold. Listed for the
--    record (0100 bookings dates, 0105 expected off-hire, 0106 close acknowledgement, 0110 handovers).
\echo '== 8a. Bookings by stage, hires on or off hire, issued work orders and handovers by status (the rows that get the new columns)'
select 'bookings' as table_name, stage as status, count(*) as row_count from bookings group by stage
union all select 'equipment_hires', case when off_hire is null then 'on hire' else 'off hire' end, count(*) from equipment_hires group by 2
union all select 'work_orders', work_status, count(*) from work_orders where status = 'posted' group by work_status
union all select 'handovers', status, count(*) from handovers group by status
order by 1, 2;
\echo '== 8b. Hires whose off-hire date is before their on-hire date (expect 0; the 0105 check reads the new column only)'
select count(*) as off_before_on_expect_0 from equipment_hires where off_hire is not null and off_hire < on_hire;
\echo '== 8c. Development handovers by status (review M-10: a draft''s defect period is checked again on submit)'
select h.status, count(*) as handovers
from handovers h join projects p on p.id = h.project_id
where p.type = 'development' group by h.status order by h.status;

-- 9. Review I-4. The year-end work in progress journal and its 1 April reversal are made as a pair.
\if :has_0104
\echo '== 9. After the deploy: WIP pairs whose reversal is posted while the 31 March journal is not (expect 0)'
select count(*) as reversal_without_journal_expect_0
from wip_worksheets w
join vouchers m on m.id = w.voucher_id
join vouchers r on r.id = w.reversal_voucher_id
where r.status = 'posted' and m.status <> 'posted';
\endif

-- 10. Review M-14. After 0112 a purchase bill saved without a posting date (the Pass 9 image) is
--     posted on its bill date. Before 0112 a rollback of the image needs the database restored.
\echo '== 10. The posting date fill trigger (expect false before the deploy, true after)'
select :'has_0112' as posting_date_fill_trigger;

-- 11. Re-review N-3 (rollback window only). With the Pass 9 image, moving a draft bill's date earlier
--     leaves its posting date behind, and Pass 9 then posts the journal on the bill date. Run this
--     after any roll-forward from a Pass 9 image: a posted bill whose journal is not dated its posting
--     date counts its input tax and TDS in the wrong month. Correct any row listed before going on.
\if :has_0094
\echo '== 11. After the deploy: posted purchase bills whose journal date is not their posting date (N-3; expect 0)'
select count(*) as journal_not_on_posting_date_expect_0
from purchase_bills b join journal_entries e on e.id = b.journal_entry_id
where b.status = 'posted' and e.date <> b.posting_date;
select b.id, b.bill_no, b.bill_date, b.posting_date, e.entry_no, e.date as journal_date
from purchase_bills b join journal_entries e on e.id = b.journal_entry_id
where b.status = 'posted' and e.date <> b.posting_date
order by b.bill_date, b.bill_no;
\endif

rollback;
