-- Pass 6 production pre-check (code check 14 Dec 2026, M-1 and M-5).
-- READ ONLY. Run before deploying, e.g.
--   docker compose exec -T postgres psql -U aghora -d aghora -v ON_ERROR_STOP=1 -f - < precheck.sql
-- The transaction is read-only and ends in ROLLBACK: it cannot change data.

begin transaction isolation level repeatable read read only;

-- 1. Purchase bills that approval will now refuse (PO_PROJECT_MISMATCH or
--    PO_LINE_PROJECT_MISMATCH): a bill or a line linked to a purchase order but charged to
--    another site. Approval re-runs the purchase order check on bills verified before it
--    existed. Fix each one: send it back to draft, move the line to the order's site,
--    submit again. Posted bills are not affected.
\echo '== 1a. Open bills (not posted) that the purchase order site check will refuse, by status'
select b.status, count(distinct b.id) as bills
from purchase_bills b
join purchase_orders po on po.id = b.purchase_order_id
left join purchase_bill_lines l on l.bill_id = b.id and l.po_line_id is not null
where b.status in ('draft', 'submitted', 'verified')
  and (b.project_id is distinct from po.project_id
       or coalesce(l.project_id, b.project_id) is distinct from po.project_id)
group by b.status
order by b.status;

\echo '== 1b. The same bills, one row per affected line'
select b.status, b.bill_no, v.name as vendor, b.bill_date, po.doc_no as purchase_order,
       po_site.code as order_site, l.line_no, line_site.code as line_site
from purchase_bills b
join parties v on v.id = b.party_id
join purchase_orders po on po.id = b.purchase_order_id
join projects po_site on po_site.id = po.project_id
left join purchase_bill_lines l on l.bill_id = b.id and l.po_line_id is not null
left join projects line_site on line_site.id = coalesce(l.project_id, b.project_id)
where b.status in ('draft', 'submitted', 'verified')
  and (b.project_id is distinct from po.project_id
       or coalesce(l.project_id, b.project_id) is distinct from po.project_id)
order by b.status desc, b.bill_date, b.bill_no, l.line_no;

-- 2. Retention payable (account 2150) held without a project or a contractor. Releases are
--    checked per project and contractor, so these balances can never be released against a
--    named contractor (RETENTION_EXCEEDED). Move each one with a journal voucher from
--    Reports > Retention to tag (Dr 2150 untagged, Cr 2150 project + contractor); the
--    voucher goes through the normal submit, verify and approve steps.
\echo '== 2. Untagged retention balances (credit positive = held)'
select coalesce(p.code, '(no project)') as project,
       coalesce(c.name, '(no contractor)') as contractor,
       sum(jl.credit_paise - jl.debit_paise) as held_paise,
       count(*) as lines,
       min(je.date) as first_entry,
       max(je.date) as last_entry
from journal_lines jl
join journal_entries je on je.id = jl.entry_id
join accounts a on a.id = jl.account_id
left join projects p on p.id = jl.project_id
left join parties c on c.id = jl.party_id
where a.code = '2150'
  and (jl.project_id is null or jl.party_id is null)
group by p.code, c.name
having sum(jl.credit_paise - jl.debit_paise) <> 0
order by p.code nulls first, c.name nulls first;

\echo '== 2b. For comparison: retention held per project and contractor'
select coalesce(p.code, '(no project)') as project, coalesce(c.name, '(no contractor)') as contractor,
       sum(jl.credit_paise - jl.debit_paise) as held_paise
from journal_lines jl
join accounts a on a.id = jl.account_id
left join projects p on p.id = jl.project_id
left join parties c on c.id = jl.party_id
where a.code = '2150'
group by p.code, c.name
having sum(jl.credit_paise - jl.debit_paise) <> 0
order by 1, 2;

rollback;
