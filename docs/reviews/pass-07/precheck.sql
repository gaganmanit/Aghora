-- Pass 7 production pre-check (review of 20 Dec 2026: M-12, migrations 0040-0057, I-5;
-- re-review of 22 Dec 2026: N-2, N-4).
-- READ ONLY. Run before deploying, against the database as it is (before the migrations), e.g.
--   docker compose exec -T postgres psql -U aghora -d aghora -v ON_ERROR_STOP=1 -f - < precheck.sql
-- The transaction is read-only and ends in ROLLBACK: it cannot change data. Every query uses
-- only columns that exist before migration 0040; the two parts that need later columns check
-- first whether the column exists.

begin transaction isolation level repeatable read read only;

-- 1. Migration 0045 adds CHECK (tds_paise >= 0 AND tds_paise < amount_paise), with tds_paise
--    defaulting to 0. A receipt with amount_paise <= 0 makes the migration fail and the deploy
--    stop. Expect 0. If not 0, stop and fix the receipt first (the app never allowed it).
\echo '== 1. Booking receipts with amount_paise <= 0 (expect 0)'
select count(*) as receipts_not_positive from booking_receipts where amount_paise <= 0;

-- 2. Migration 0047 re-adds the purchase bill TDS section check with the new sections. Every
--    existing value must be one of them. Expect 0.
\echo '== 2. Purchase bills with a TDS section the new check refuses (expect 0)'
select tds_section, count(*) as bills
from purchase_bills
where tds_section is not null
  and tds_section not in ('194C-IND', '194C-OTH', '194J-PROF', '194J-TECH', '194I-PM', '194I-LB')
group by tds_section;

-- 3. Migration 0043 repairs turnkey bookings left "booked" after every signed copy was withdrawn.
--    Expect 0 (production had no signed copies at the Pass 6 deploy). Any row is moved back to
--    pre_booking with an audit row; tell the owner which bookings before deploying.
\echo '== 3. Bookings that migration 0043 will move back to pre_booking (expect 0)'
select b.id, b.stage, b.agreement_date
from bookings b
where b.stage = 'booked' and b.kind = 'turnkey'
  and exists (select 1 from signed_construction_agreements c where c.booking_id = b.id)
  and not exists (
    select 1 from signed_construction_agreements c
    left join signed_agreement_withdrawals w on w.signed_agreement_id = c.id
    where c.booking_id = b.id and w.signed_agreement_id is null
  );

-- 4. Migration 0047 keeps the owner's TDS rates and adds only missing sections. Shows the
--    current setting so the result can be compared after the deploy.
\echo '== 4. TDS section rates now (kept by 0047)'
select value from settings where key = 'tds.sections';

-- 5. I-5, wage sheets. Before Pass 7 a posted wage sheet was paid by ordinary payment vouchers
--    with no link to the sheet. Migration 0055 marks every sheet not cancelled as paid the old
--    way: "Pay" on it then pays only what is still owed to each labourer (account 2120), and
--    only after the owner has used "Confirm earlier payments checked" on the sheet (N-2,
--    migration 0057). Then the accountant pays and the owner approves the voucher as checker.
\echo '== 5a. Wage sheets by status (0055 marks every one not cancelled)'
select status, count(*) as sheets, coalesce(sum(total_paise), 0) as total_paise
from wage_sheets group by status order by status;

\echo '== 5b. Wage sheets linked to a payment voucher (the link starts with migration 0054)'
select exists (
  select 1 from information_schema.columns
  where table_schema = 'public' and table_name = 'wage_sheets' and column_name = 'payment_voucher_id'
) as has_payment_link \gset
\if :has_payment_link
select count(*) filter (where s.status = 'posted') as posted_sheets,
       count(*) filter (where s.status = 'posted' and s.payment_voucher_id is not null) as linked,
       count(*) filter (where v.status = 'posted') as linked_payment_posted
from wage_sheets s left join vouchers v on v.id = s.payment_voucher_id;
\else
\echo 'No payment link column yet: 0 sheets are linked. Every posted sheet below was paid, if at all, by unlinked vouchers.'
\endif

-- 5c. For each posted sheet: its labourers, their wages on it, what is still owed on 2120 now,
--     and the posted payment vouchers that debit 2120 for those labourers on or after the
--     sheet's first day. A sheet whose labourers owe nothing will show "Paid by earlier
--     vouchers" and refuse Pay.
\echo '== 5c. Posted wage sheets: wages, owed now and earlier payments to the same labourers'
with owed as (
  select jl.party_id, sum(jl.credit_paise - jl.debit_paise) as owed_paise
  from journal_lines jl
  join accounts a on a.id = jl.account_id
  where a.code = '2120' and jl.party_id is not null
  group by jl.party_id
), paid as (
  select s.id as sheet_id, count(distinct v.id) as payment_vouchers, coalesce(sum(vl.debit_paise), 0) as paid_paise
  from wage_sheets s
  join wage_sheet_lines l on l.sheet_id = s.id
  join voucher_lines vl on vl.party_id = l.party_id and vl.debit_paise > 0
  join accounts a on a.id = vl.account_id and a.code = '2120'
  join vouchers v on v.id = vl.voucher_id and v.status = 'posted' and v.date >= s.from_date
  where s.status = 'posted'
  group by s.id
)
select s.doc_no, p.code as project, s.from_date, s.to_date, s.total_paise,
       count(l.id) as labourers,
       coalesce(sum(greatest(least(o.owed_paise, l.amount_paise), 0)), 0) as still_owed_paise_capped,
       coalesce(max(pd.payment_vouchers), 0) as payment_vouchers_since_from_date,
       coalesce(max(pd.paid_paise), 0) as paid_paise_since_from_date
from wage_sheets s
join projects p on p.id = s.project_id
join wage_sheet_lines l on l.sheet_id = s.id
left join owed o on o.party_id = l.party_id
left join paid pd on pd.sheet_id = s.id
where s.status = 'posted'
group by s.id, s.doc_no, p.code, s.from_date, s.to_date, s.total_paise
order by s.from_date, s.doc_no;

\echo '== 5d. Totals: posted sheets, sheets with an earlier payment to their labourers, sheets with nothing owed'
with owed as (
  select jl.party_id, sum(jl.credit_paise - jl.debit_paise) as owed_paise
  from journal_lines jl join accounts a on a.id = jl.account_id
  where a.code = '2120' and jl.party_id is not null
  group by jl.party_id
), per_sheet as (
  select s.id,
         bool_or(exists (
           select 1 from voucher_lines vl
           join accounts a on a.id = vl.account_id and a.code = '2120'
           join vouchers v on v.id = vl.voucher_id and v.status = 'posted' and v.date >= s.from_date
           where vl.party_id = l.party_id and vl.debit_paise > 0
         )) as has_payment,
         coalesce(sum(greatest(least(o.owed_paise, l.amount_paise), 0)), 0) as owed_paise
  from wage_sheets s
  join wage_sheet_lines l on l.sheet_id = s.id
  left join owed o on o.party_id = l.party_id
  where s.status = 'posted'
  group by s.id
)
select count(*) as posted_sheets,
       count(*) filter (where has_payment) as with_earlier_payments,
       count(*) filter (where owed_paise = 0) as nothing_owed
from per_sheet;

-- 6. Migration 0056 makes the hire rate optional. Hires exist only from migration 0052, so
--    before the deploy this table is missing and nothing changes.
\echo '== 6. Equipment hires (the table starts with migration 0052)'
select to_regclass('public.equipment_hires') is not null as has_hires \gset
\if :has_hires
select count(*) as hires, count(*) filter (where rate_paise is null) as without_rate from equipment_hires;
\else
\echo 'No equipment_hires table yet: nothing to check.'
\endif

-- 7. Lock time. Drizzle runs every pending migration in one transaction; the CHECK and
--    REFERENCES statements hold ACCESS EXCLUSIVE locks on these tables until commit. Sizes
--    for the record (run with the API stopped, as the runbook says).
\echo '== 7. Row counts of the tables the migrations alter'
select 'booking_receipts' as t, count(*) from booking_receipts
union all select 'purchase_bills', count(*) from purchase_bills
union all select 'purchase_orders', count(*) from purchase_orders
union all select 'parties', count(*) from parties
union all select 'stock_movements', count(*) from stock_movements
union all select 'units', count(*) from units
union all select 'wage_sheets', count(*) from wage_sheets;

-- 8. N-2: whether the owner may approve a voucher the owner made. Either way a legacy wage sheet
--    can be paid (owner confirms, accountant pays, owner approves); with true the owner may also
--    do it alone. Note the value for the deploy record.
\echo '== 8. Owner self-approval setting'
select value from settings where key='approval.owner_self_approve';

-- 9. N-4: migration 0057 gives an id to a waiting PO change saved without one. The column
--    starts with migration 0048, so before the deploy it is missing and there is nothing to do.
\echo '== 9. Waiting PO changes without an id (0057 fills them; expect the column to be missing)'
select exists (
  select 1 from information_schema.columns
  where table_schema = 'public' and table_name = 'purchase_orders' and column_name = 'pending_amendment'
) as has_pending_change \gset
\if :has_pending_change
select count(*) as pending_without_id from purchase_orders where pending_amendment is not null and not (pending_amendment ? 'id');
\else
\echo 'No pending_amendment column yet: nothing to fill.'
\endif

rollback;
