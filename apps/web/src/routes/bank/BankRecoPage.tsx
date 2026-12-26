import { can } from '@aghora/shared';
import { focusManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowDownLeft, ArrowUpRight, EyeOff, FileSpreadsheet, Landmark, Link2, Printer, ReceiptText, Scale, Undo2, Upload, WandSparkles } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, type SessionUser } from '../../api';
import { useMe } from '../../auth';
import { useSearchParam } from '../../components/charts';
import { ErrorBanner } from '../../components/ErrorBanner';
import {
  Badge,
  Button,
  Callout,
  Card,
  cn,
  DataTable,
  Dialog,
  EmptyState,
  Field,
  formatDate,
  formatIstDate,
  formatRupees,
  Input,
  Money,
  PageHeader,
  SegmentedTabs,
  Select,
  StatCard,
  Tabs,
  Textarea,
  toast,
  type Column,
} from '../../components/ui';
import { accountLabel, projectLabel, useAccounts, useParties, useProjects } from '../../masterData';
import { todayIst } from '../../workflow';
import { ImportDialog } from './ImportDialog';
import { useRereadAfterRemount } from '../../remount';
import { bankExpected, bankReadObserver, cancelledLink, lineKey, readBankLine, readBankLines, useBankFocusGuard, useBankLineCheck, type BankPin } from './bankSafety';
import { ReleaseVoucherDialog } from './ReleaseVoucherDialog';
import { AddBankButton } from '../masters/AddBankDialog';
import { BANK_KEY, LINE_STATUS, type BankAccount, type BookLine, type Brs, type LineStatus, type Statement, type StatementLine } from './types';
import { CsvButton } from '../reports/controls';

type Tab = 'lines' | 'brs' | 'imports';
const MASTERS_PATH: string = '/masters';
type Filter = 'open' | LineStatus | 'all';

const signed = (paise: number) => (
  <span className={cn('font-medium whitespace-nowrap tabular-nums', paise < 0 ? 'text-red-700' : 'text-emerald-700')}>
    {paise < 0 ? '−' : '+'}
    {formatRupees(Math.abs(paise))}
  </span>
);

function useInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: BANK_KEY });
}

/** Pick the book entry for a statement line: same amount and direction, not yet matched. */
function MatchDialog({ pin, onClose }: { pin: BankPin; onClose: () => void }) {
  const { line, accountId } = pin, safety = useBankLineCheck(pin), submitting = useRef(false);
  const invalidate = useInvalidate();
  const [all, setAll] = useState(false);
  const books = useQuery({
    queryKey: [...BANK_KEY, 'book-lines', accountId, all ? null : line.amountPaise],
    queryFn: () => api<BookLine[]>(`/api/bank/book-lines?accountId=${accountId}&unmatched=1${all ? '' : `&amountPaise=${line.amountPaise}`}`), retry: false, refetchOnWindowFocus: 'always',
  });
  const run = useMutation({
    mutationFn: async (journalLineId: string) => { await safety.check(); return api(`/api/bank/lines/${line.id}/match`, { method: 'POST', body: { journalLineId, expected: bankExpected(pin) } }); },
    onError: () => safety.pause(), onSettled: () => { submitting.current = false; },
    onSuccess: async () => {
      await invalidate();
      toast.success('Matched');
      onClose();
    },
  });
  const days = (d: string) => Math.round(Math.abs(Date.parse(d) - Date.parse(line.date)) / 86_400_000);
  const rows = [...(books.error || safety.blocked ? [] : books.data ?? [])].sort((a, b) => days(a.date) - days(b.date));
  return (
    <Dialog
      title="Match with a book entry"
      icon={Link2}
      size="lg"
      description={
        <>
          {safety.line ? <>{formatDate(safety.line.date)} · {safety.line.description} · {signed(safety.line.amountPaise)}</> : 'Check the current statement line before continuing.'}
        </>
      }
      onClose={onClose}
    >
      <div className="space-y-3">
        <SegmentedTabs
          label="Entries"
          value={all ? 'all' : 'same'}
          onChange={(v) => setAll(v === 'all')}
          tabs={[
            { id: 'same', label: 'Same amount' },
            { id: 'all', label: 'All unmatched' },
          ]}
        />
        <div className="max-h-80 overflow-y-auto rounded-xl border border-slate-200">
          {books.isPending ? (
            <p className="p-6 text-center text-sm text-slate-500">Loading entries…</p>
          ) : rows.length === 0 ? (
            <EmptyState compact icon={ReceiptText} title="No unmatched entry of this amount" description="Raise a voucher for the line instead, or look at all unmatched entries." />
          ) : (
            <ul className="divide-y divide-slate-100">
              {rows.map((b) => (
                <li key={b.journalLineId} className="flex items-center gap-3 px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-slate-900">{b.narration}</p>
                    <p className="text-label text-slate-500 tabular-nums">
                      {b.entryNo} · {formatDate(b.date)}
                      {b.counterparty && ` · ${b.counterparty}`}
                      {days(b.date) > 0 && ` · ${days(b.date)} day${days(b.date) === 1 ? '' : 's'} apart`}
                    </p>
                  </div>
                  {signed(b.amountPaise)}
                  <Button size="sm" variant={b.amountPaise === line.amountPaise ? 'primary' : 'secondary'} disabled={safety.blocked || !!books.error || books.isFetching || run.isPending || b.amountPaise !== line.amountPaise} loading={run.isPending && run.variables === b.journalLineId} onClick={() => { if (!submitting.current && !safety.blocked) { submitting.current = true; run.mutate(b.journalLineId); } }}>
                    Match
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <ErrorBanner error={run.error ?? safety.query.error ?? books.error} />
        <Button variant="secondary" loading={safety.query.isFetching} disabled={run.isPending} onClick={() => void safety.check().catch(() => {})}>Check statement line</Button>
      </div>
    </Dialog>
  );
}

/** A draft payment or receipt for a bank-only line (charges, interest, direct credit), through maker-checker. */
function VoucherDialog({ pin, onClose }: { pin: BankPin; onClose: () => void }) {
  const { line } = pin, safety = useBankLineCheck(pin), submitting = useRef(false);
  const invalidate = useInvalidate();
  const navigate = useNavigate();
  const accounts = (useAccounts().data ?? []).filter((a) => !a.isGroup && !a.isCashBank && a.active);
  const parties = useParties().data ?? [];
  const projects = useProjects().data ?? [];
  const guess = accounts.find((a) => a.systemKey === (line.amountPaise < 0 ? '5850' : '4900'))?.id ?? '';
  const [accountId, setAccountId] = useState(guess);
  const [partyId, setPartyId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [narration, setNarration] = useState(line.description.slice(0, 200));
  const account = accounts.find((a) => a.id === accountId);
  const partyType = account?.controlPartyType?.split(',') ?? [];
  const run = useMutation({
    mutationFn: async () => { await safety.check(); return api<{ voucherId: string }>(`/api/bank/lines/${line.id}/voucher`, { method: 'POST', body: { accountId, partyId: partyId || null, projectId: projectId || null, narration, expected: bankExpected(pin) } }); },
    onError: () => safety.pause(), onSettled: () => { submitting.current = false; },
    onSuccess: async (r) => {
      await invalidate();
      toast.success(`Draft ${line.amountPaise < 0 ? 'payment' : 'receipt'} voucher created`, 'Attach the bank advice and submit it for approval.');
      onClose();
      void navigate({ to: '/vouchers/$id', params: { id: r.voucherId } });
    },
  });
  return (
    <Dialog
      title={line.amountPaise < 0 ? 'Raise a payment voucher' : 'Raise a receipt voucher'}
      icon={ReceiptText}
      size="md"
      description={
        <>
          {safety.line ? <>For {formatDate(safety.line.date)} · {safety.line.description} · {signed(safety.line.amountPaise)}. </> : 'Check the current statement line before continuing. '}It is saved as a draft and goes through approval; once approved, auto-match pairs it with this line.
        </>
      }
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={safety.blocked || !accountId || !narration.trim() || (partyType.length > 0 && !partyId) || (!!account?.requiresProject && !projectId)} loading={run.isPending} onClick={() => { if (!submitting.current && !safety.blocked) { submitting.current = true; run.mutate(); } }}>
            Create draft voucher
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label={line.amountPaise < 0 ? 'Charged to (debit)' : 'Credited to'} required>
          <Select value={accountId} onChange={(e) => { setAccountId(e.target.value); setPartyId(''); }}>
            <option value="">Choose a ledger…</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {accountLabel(a)}
              </option>
            ))}
          </Select>
        </Field>
        {partyType.length > 0 && (
          <Field label="Party" required>
            <Select value={partyId} onChange={(e) => setPartyId(e.target.value)}>
              <option value="">Choose…</option>
              {parties
                .filter((p) => partyType.includes(p.type))
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </Select>
          </Field>
        )}
        <Field label="Project" hint={account?.requiresProject ? 'Required for this ledger' : 'Optional'}>
          <Select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">None</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {projectLabel(p)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Narration" required>
          <Textarea rows={2} value={narration} onChange={(e) => setNarration(e.target.value)} />
        </Field>
        <ErrorBanner error={run.error ?? safety.query.error} />
        <Button variant="secondary" loading={safety.query.isFetching} disabled={run.isPending} onClick={() => void safety.check().catch(() => {})}>Check statement line</Button>
      </div>
    </Dialog>
  );
}

function IgnoreDialog({ pin, onClose }: { pin: BankPin; onClose: () => void }) {
  const { line } = pin, safety = useBankLineCheck(pin), submitting = useRef(false);
  const invalidate = useInvalidate();
  const [reason, setReason] = useState('');
  const run = useMutation({
    mutationFn: async () => { await safety.check(); return api(`/api/bank/lines/${line.id}/ignore`, { method: 'POST', body: { reason, expected: bankExpected(pin) } }); },
    onError: () => safety.pause(), onSettled: () => { submitting.current = false; },
    onSuccess: async () => {
      await invalidate();
      toast.success('Line set aside');
      onClose();
    },
  });
  return (
    <Dialog
      title="Set this line aside"
      icon={EyeOff}
      description="Leave it out of the reconciliation, e.g. an opening balance row or a credit the bank reversed the next day."
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={safety.blocked || !reason.trim()} loading={run.isPending} onClick={() => { if (!submitting.current && !safety.blocked) { submitting.current = true; run.mutate(); } }}>
            Set aside
          </Button>
        </>
      }
    >
      <Field label="Reason" required>
        <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <div className="mt-3">
        <ErrorBanner error={run.error ?? safety.query.error} />
        <Button variant="secondary" loading={safety.query.isFetching} disabled={run.isPending} onClick={() => void safety.check().catch(() => {})}>Check statement line</Button>
      </div>
    </Dialog>
  );
}

function LinesTab({ accountId, canEdit }: { accountId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const invalidate = useInvalidate();
  const actor = useMe().data;
  const epoch = useRef(0);
  const mounted = useRef(true); useEffect(() => { mounted.current = true; return () => { mounted.current = false; epoch.current++; }; }, []);
  const [filter, setFilter] = useState<Filter>('open');
  const [dialog, setDialog] = useState<{ kind: 'match' | 'voucher' | 'ignore' | 'release'; pin: BankPin } | null>(null);
  const lines = useQuery({ queryKey: lineKey(accountId, actor?.id), queryFn: () => readBankLines(accountId, actor?.id, false, bankReadObserver(qc, actor?.id, epoch)), enabled: !!actor, retry: false, refetchOnWindowFocus: false });
  const focusChecking = useBankFocusGuard(lineKey(accountId, actor?.id), lines.refetch, epoch);
  useRereadAfterRemount(lineKey(accountId, actor?.id), lines.refetch, !!actor);
  const pin = (line: StatementLine): BankPin => ({ operatorId: actor!.id, accountId, line: { ...line } });
  const unmatch = useMutation({
    mutationFn: async (opening: BankPin) => { const observed = bankReadObserver(qc, opening.operatorId, epoch); await readBankLine(opening, false, observed); observed.assertCurrent(); if (!mounted.current) throw new ApiError(409, 'BANK_CONTEXT_CHANGED', 'The selected bank account changed.'); return api(`/api/bank/lines/${opening.line.id}/unmatch`, { method: 'POST', body: { expected: bankExpected(opening) } }); },
    onError: () => { void invalidate(); },
    onSuccess: async () => {
      await invalidate();
      toast.success('Unmatched');
    },
  });
  const all = !actor || !can(actor.role, 'reports.view') || lines.error ? [] : lines.data ?? [];
  const pick = (f: Filter) => (l: StatementLine) => (f === 'all' ? true : f === 'open' ? l.status === 'unmatched' || l.status === 'voucher_pending' : l.status === f);
  const rows = all.filter(pick(filter));
  const count = (f: Filter) => lines.error || !actor || !can(actor.role, 'reports.view') ? undefined : all.filter(pick(f)).length;

  const actions = (l: StatementLine) => {
    if (!canEdit || !actor || focusChecking || lines.isFetching || lines.error) return null;
    if (cancelledLink(l)) return <div className="flex justify-end"><Button size="sm" variant="secondary" icon={Undo2} onClick={() => setDialog({ kind: 'release', pin: pin(l) })}>Release cancelled voucher</Button></div>;
    if (l.status === 'unmatched')
      return (
        <div className="flex justify-end gap-1.5">
          <Button size="sm" variant="secondary" icon={Link2} onClick={() => setDialog({ kind: 'match', pin: pin(l) })}>
            Match
          </Button>
          <Button size="sm" variant="ghost" icon={ReceiptText} onClick={() => setDialog({ kind: 'voucher', pin: pin(l) })}>
            Voucher
          </Button>
          <Button size="sm" variant="ghost" icon={EyeOff} aria-label="Set aside" onClick={() => setDialog({ kind: 'ignore', pin: pin(l) })} />
        </div>
      );
    if (l.status === 'matched' || l.status === 'ignored')
      return (
        <div className="flex justify-end">
          <Button size="sm" variant="ghost" icon={Undo2} loading={unmatch.isPending && unmatch.variables?.line.id === l.id} onClick={() => unmatch.mutate(pin(l))}>
            {l.status === 'ignored' ? 'Bring back' : 'Unmatch'}
          </Button>
        </div>
      );
    return null;
  };

  const linkCell = (l: StatementLine): ReactNode => {
    if (l.status === 'matched')
      return (
        <div className="leading-5">
          <p className="font-medium text-slate-900 tabular-nums">{l.entryNo}</p>
          <p className="max-w-[14rem] truncate text-label text-slate-500" title={l.entryNarration ?? ''}>
            {l.matchMethod === 'auto' ? 'Auto' : 'Manual'} · {l.entryNarration}
          </p>
        </div>
      );
    if (l.status === 'voucher_pending' && l.voucherId)
      return (
        <Link to="/vouchers/$id" params={{ id: l.voucherId }} className="text-sm font-medium text-blue-600 hover:underline">
          Voucher {l.voucherStatus}
        </Link>
      );
    if (l.status === 'ignored') return <span className="text-label text-slate-500">{l.ignoreReason}</span>;
    return <span className="text-label text-slate-400">Not in books</span>;
  };

  const columns: Column<StatementLine>[] = [
    { header: 'Date', width: '104px', cell: (l) => <span className="whitespace-nowrap tabular-nums">{formatDate(l.date)}</span> },
    {
      header: 'Narration',
      cell: (l) => (
        <div className="max-w-[18rem] min-w-[12rem] leading-5 xl:max-w-[22rem]">
          <p className="truncate text-slate-900" title={l.description}>
            {l.description}
          </p>
          {l.ref && <p className="text-label text-slate-500 tabular-nums">Ref {l.ref}</p>}
        </div>
      ),
    },
    { header: 'Amount', numeric: true, cell: (l) => signed(l.amountPaise) },
    { header: 'Balance', numeric: true, hideOnSmall: true, cell: (l) => <span className="whitespace-nowrap text-slate-500 tabular-nums">{l.balancePaise === null ? '—' : formatRupees(l.balancePaise)}</span> },
    {
      // Status and the book entry it ties to share a column, so the actions stay in view at laptop width.
      header: 'Status / book entry',
      cell: (l) => (
        <div className="flex flex-col items-start gap-1">
          <Badge tone={LINE_STATUS[l.status].tone} size="sm" dot>
            {LINE_STATUS[l.status].label}
          </Badge>
          {l.status !== 'unmatched' && linkCell(l)}
        </div>
      ),
    },
    { header: 'Actions', srOnlyHeader: true, width: '1px', cell: actions },
  ];

  return (
    <>
      <ErrorBanner error={lines.error ?? unmatch.error} />
      {lines.error && <Button variant="secondary" loading={lines.isFetching} onClick={() => void lines.refetch()}>Check statement lines</Button>}
      <DataTable
        label="Statement lines"
        columns={columns}
        rows={rows}
        rowKey={(l) => l.id}
        loading={lines.isPending}
        pageSize={30}
        toolbar={
          <SegmentedTabs
            label="Show"
            value={filter}
            onChange={setFilter}
            tabs={[
              { id: 'open', label: 'To reconcile', count: count('open') },
              { id: 'matched', label: 'Matched', count: count('matched') },
              { id: 'ignored', label: 'Set aside', count: count('ignored') },
              { id: 'all', label: 'All', count: count('all') },
            ]}
          />
        }
        empty={
          lines.error ? { icon: FileSpreadsheet, title: 'Statement lines unavailable', description: 'Check the statement lines before continuing.' } : all.length === 0
            ? { icon: FileSpreadsheet, title: 'No statement imported yet', description: 'Import the bank statement CSV to start reconciling.' }
            : { icon: Scale, title: filter === 'open' ? 'Everything is reconciled' : 'No lines here', description: filter === 'open' ? 'Every statement line is matched with an entry in the books.' : undefined }
        }
        mobileCard={(l) => (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate font-medium text-slate-900">{l.description}</p>
                <p className="text-label text-slate-500 tabular-nums">
                  {formatDate(l.date)}
                  {l.ref && ` · Ref ${l.ref}`}
                </p>
              </div>
              {signed(l.amountPaise)}
            </div>
            <div className="flex items-center justify-between gap-2">
              <Badge tone={LINE_STATUS[l.status].tone} size="sm" dot>
                {LINE_STATUS[l.status].label}
              </Badge>
              {l.status === 'matched' && <span className="text-label text-slate-500 tabular-nums">{l.entryNo}</span>}
            </div>
            {actions(l)}
          </div>
        )}
      />
      {dialog?.kind === 'match' && <MatchDialog pin={dialog.pin} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'voucher' && <VoucherDialog pin={dialog.pin} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'ignore' && <IgnoreDialog pin={dialog.pin} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'release' && <ReleaseVoucherDialog pin={dialog.pin} onClose={() => setDialog(null)} />}
    </>
  );
}

function BrsSection<T extends { amountPaise: number }>({ sign, title, total, items, render }: { sign: '+' | '−'; title: string; total: number; items: T[]; render: (i: T) => ReactNode }) {
  return (
    <div className="border-t border-slate-100 px-4 py-3 md:px-6">
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-sm font-medium text-slate-700">
          <span className="mr-2 inline-block w-3 text-slate-400">{sign}</span>
          {title}
          <span className="ml-2 text-label text-slate-400">({items.length})</span>
        </p>
        <Money paise={total} className="text-sm font-semibold text-slate-900" />
      </div>
      {items.length > 0 && (
        <ul className="mt-2 ml-5 space-y-1 text-label text-slate-500">
          {items.slice(0, 12).map((i, n) => (
            <li key={n} className="flex justify-between gap-3">
              <span className="min-w-0 truncate">{render(i)}</span>
              <Money paise={Math.abs(i.amountPaise)} className="shrink-0" />
            </li>
          ))}
          {items.length > 12 && <li className="italic">and {items.length - 12} more</li>}
        </ul>
      )}
    </div>
  );
}

function BrsTab({ accountId }: { accountId: string }) {
  const [asOf, setAsOf] = useState(todayIst());
  const brs = useQuery({ queryKey: [...BANK_KEY, 'brs', accountId, asOf], retry: false, refetchOnWindowFocus: 'always', queryFn: () => api<Brs>(`/api/bank/reconciliation?accountId=${accountId}&asOf=${asOf}`) });
  const me = useMe().data;
  const b = brs.error || !me || !can(me.role, 'reports.view') ? undefined : brs.data;
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3 print:hidden">
        <Field label="As on" className="w-48">
          <Input type="date" value={asOf} onChange={(e) => e.target.value && setAsOf(e.target.value)} />
        </Field>
        <div className="flex gap-2">
          {/* Pass 10, 1.11: the statement as a CSV for the CA. */}
          <CsvButton path={`/api/bank/reconciliation?accountId=${accountId}&asOf=${asOf}&format=csv`} disabled={!b || brs.isFetching || !!brs.error} />
          <Button variant="secondary" size="sm" icon={Printer} disabled={!b || brs.isFetching || !!brs.error} onClick={() => window.print()}>
            Print
          </Button>
        </div>
      </div>
      <ErrorBanner error={brs.error} />
      {b && (
        <Card flush title={`Bank reconciliation statement · ${b.account.name}`} description={`As on ${formatDate(b.asOf)}`}>
          <div className="flex items-baseline justify-between px-4 py-3.5 md:px-6">
            <p className="text-sm font-semibold text-slate-900">Balance as per books</p>
            <Money paise={b.bookBalancePaise} className="text-base font-semibold text-slate-900" />
          </div>
          <BrsSection sign="+" title="Cheques issued, not yet presented" total={b.unpresentedPayments.totalPaise} items={b.unpresentedPayments.items} render={(i) => `${formatDate(i.date)} · ${i.entryNo} · ${i.narration}`} />
          <BrsSection sign="−" title="Deposits not yet credited by the bank" total={b.uncreditedReceipts.totalPaise} items={b.uncreditedReceipts.items} render={(i) => `${formatDate(i.date)} · ${i.entryNo} · ${i.narration}`} />
          <BrsSection sign="−" title="Bank debits not in the books (charges, debits)" total={b.bankDebitsNotInBooks.totalPaise} items={b.bankDebitsNotInBooks.items} render={(i) => `${formatDate(i.date)} · ${i.description}`} />
          <BrsSection sign="+" title="Bank credits not in the books (interest, direct credits)" total={b.bankCreditsNotInBooks.totalPaise} items={b.bankCreditsNotInBooks.items} render={(i) => `${formatDate(i.date)} · ${i.description}`} />
          <div className="flex items-baseline justify-between border-t border-slate-300 bg-slate-50/70 px-4 py-3.5 md:px-6">
            <p className="text-sm font-semibold text-slate-900">Balance as per bank (worked out)</p>
            <Money paise={b.computedBankBalancePaise} className="text-base font-semibold text-slate-900" />
          </div>
          <div className="flex items-baseline justify-between border-t border-slate-100 px-4 py-3 md:px-6">
            <p className="text-sm text-slate-600">Balance on the statement{b.statementBalanceDate ? ` (${formatDate(b.statementBalanceDate)})` : ''}</p>
            <Money paise={b.statementBalancePaise} className="text-sm font-medium text-slate-900" />
          </div>
          <div className={cn('flex items-baseline justify-between border-t px-4 py-3.5 md:px-6', b.differencePaise === 0 ? 'border-emerald-200 bg-emerald-50/60' : 'border-amber-200 bg-amber-50/60')}>
            <p className={cn('text-sm font-semibold', b.differencePaise === 0 ? 'text-emerald-800' : 'text-amber-900')}>
              {b.differencePaise === null ? 'No statement balance to compare' : b.differencePaise === 0 ? 'Reconciled: no difference' : 'Difference to explain'}
            </p>
            {b.differencePaise !== null && <Money paise={b.differencePaise} className="text-base font-semibold" />}
          </div>
        </Card>
      )}
      {b && b.ignoredCount > 0 && <p className="text-label text-slate-500">{b.ignoredCount} statement line(s) set aside are left out.</p>}
    </div>
  );
}

function ImportsTab({ accountId }: { accountId: string }) {
  const list = useQuery({ queryKey: [...BANK_KEY, 'statements', accountId], queryFn: () => api<Statement[]>(`/api/bank/statements?accountId=${accountId}`) });
  return (
    <DataTable
      label="Imported statements"
      rows={list.data ?? []}
      loading={list.isPending}
      rowKey={(s) => s.id}
      empty={{ icon: FileSpreadsheet, title: 'No statements imported' }}
      columns={[
        { header: 'File', cell: (s) => <span className="font-medium text-slate-900">{s.fileName ?? 'Statement'}</span> },
        { header: 'Period', cell: (s) => <span className="whitespace-nowrap tabular-nums">{formatDate(s.fromDate)} – {formatDate(s.toDate)}</span> },
        { header: 'Lines', numeric: true, cell: (s) => s.lineCount },
        { header: 'Skipped (already in)', numeric: true, hideOnSmall: true, cell: (s) => s.duplicateCount },
        { header: 'Closing balance', numeric: true, cell: (s) => <Money paise={s.closingBalancePaise} /> },
        { header: 'Imported', hideOnSmall: true, cell: (s) => <span className="text-slate-600">{formatIstDate(s.importedAt)} · {s.importedByName}</span> },
      ]}
    />
  );
}

/** Bank reconciliation: statement import, matching with the books, and the reconciliation statement. */
export function BankRecoPage() {
  const qc = useQueryClient();
  const me = useMe().data;
  const navigate = useNavigate();
  const invalidate = useInvalidate();
  const accounts = useQuery({ queryKey: [...BANK_KEY, 'accounts', me?.id], queryFn: () => api<BankAccount[]>('/api/bank/accounts'), enabled: !!me, retry: false, refetchOnWindowFocus: 'always' });
  const fromUrl = useSearchParam('accountId');
  const list = accounts.data ?? [];
  const account = list.find((a) => a.id === fromUrl) ?? list[0];
  const activeScope = useRef({ accountId: account?.id, operatorId: me?.id }); activeScope.current = { accountId: account?.id, operatorId: me?.id };
  const bulkEpoch = useRef(0); useEffect(() => focusManager.subscribe(focused => { if (focused) bulkEpoch.current++; }), []);
  const [tab, setTab] = useState<Tab>('lines');
  const [importing, setImporting] = useState(false);
  const canEdit = !!me && can(me.role, 'bank.reconcile') && !accounts.error;
  const brs = useQuery({
    queryKey: [...BANK_KEY, 'brs', account?.id, todayIst()],
    enabled: !!account, retry: false, refetchOnWindowFocus: 'always',
    queryFn: () => api<Brs>(`/api/bank/reconciliation?accountId=${account!.id}&asOf=${todayIst()}`),
  });
  const auto = useMutation({
    mutationFn: async (opening: { accountId: string; operatorId: string }) => { const observed = bankReadObserver(qc, opening.operatorId, bulkEpoch); await readBankLines(opening.accountId, opening.operatorId, true, observed); observed.assertCurrent(); if (activeScope.current.accountId !== opening.accountId || activeScope.current.operatorId !== opening.operatorId) throw new ApiError(409, 'BANK_CONTEXT_CHANGED', 'The selected bank account changed. Check it before continuing.'); return api<{ matched: number; ambiguous: number; remaining: number }>('/api/bank/auto-match', { method: 'POST', body: { accountId: opening.accountId, dateWindowDays: 7, expectedOperatorId: opening.operatorId } }); },
    onSuccess: async (r) => {
      await invalidate();
      toast.success(`${r.matched} line${r.matched === 1 ? '' : 's'} matched`, `${r.remaining} still to reconcile${r.ambiguous > 0 ? `; ${r.ambiguous} had more than one possible entry` : ''}.`);
    },
  });

  if (accounts.data && list.length === 0)
    return (
      <div>
        <PageHeader title="Bank reconciliation" description="Match bank statements with the books." />
        <EmptyState
          bordered
          icon={Landmark}
          title="No bank ledger yet"
          description="Add each bank account as a ledger under 1120 Bank Accounts, then import its statement here."
          action={
            me && can(me.role, 'masters.write') ? (
              <AddBankButton variant="primary" size="md" />
            ) : (
              <Link to={MASTERS_PATH} className="text-sm font-medium text-blue-600 hover:underline">
                Open Masters
              </Link>
            )
          }
        />
      </div>
    );

  const summaryAccount = me && can(me.role, 'reports.view') && !accounts.error ? account : undefined;
  const summaryBrs = summaryAccount && !brs.error ? brs.data : undefined;
  const diff = summaryBrs?.differencePaise ?? null;
  return (
    <div>
      <PageHeader
        title="Bank reconciliation"
        description="Import the statement, match it with your entries, and explain what is left."
        actions={
          <>
            <Select aria-label="Bank account" value={account?.id ?? ''} wrapperClassName="w-60" onChange={(e) => void navigate({ to: '/bank-reco', search: { accountId: e.target.value } as never, replace: true })}>
              {(me && can(me.role, 'reports.view') && !accounts.error ? list : []).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} {a.name}
                </option>
              ))}
            </Select>
            {canEdit && account && (
              <>
                <Button variant="secondary" icon={WandSparkles} loading={auto.isPending} onClick={() => auto.mutate({ accountId: account.id, operatorId: me!.id })}>
                  Auto-match
                </Button>
                <Button icon={Upload} onClick={() => setImporting(true)}>
                  Import statement
                </Button>
              </>
            )}
          </>
        }
      />
      <div className="space-y-5">
        <ErrorBanner error={accounts.error ?? auto.error ?? brs.error} />
        <div className="grid grid-cols-2 gap-3 md:gap-4 xl:grid-cols-4">
          <StatCard label="Balance as per books" value={summaryAccount ? formatRupees(summaryAccount.bookBalancePaise) : '—'} sub={summaryAccount ? `${summaryAccount.code} ${summaryAccount.name}` : undefined} icon={Landmark} tone="blue" loading={accounts.isPending} />
          <StatCard
            label="Balance as per bank"
            value={summaryBrs?.statementBalancePaise === null || !summaryBrs ? '—' : formatRupees(summaryBrs.statementBalancePaise)}
            sub={summaryBrs?.statementBalanceDate ? `Statement of ${formatDate(summaryBrs.statementBalanceDate)}` : 'Import a statement'}
            icon={FileSpreadsheet}
            tone="slate"
            loading={brs.isPending && !!account}
          />
          <StatCard
            label="Difference"
            value={diff === null ? '—' : formatRupees(diff)}
            sub={diff === null ? 'Nothing to compare yet' : diff === 0 ? 'Fully explained' : 'Not explained by open items'}
            icon={Scale}
            tone={diff === null ? 'slate' : diff === 0 ? 'green' : 'amber'}
            loading={brs.isPending && !!account}
          />
          <StatCard
            label="Lines to reconcile"
            value={summaryAccount?.unreconciledLines ?? '—'}
            sub={summaryAccount?.lastStatementDate ? `Statement up to ${formatDate(summaryAccount.lastStatementDate)}` : 'No statement yet'}
            icon={summaryAccount && summaryAccount.unreconciledLines > 0 ? ArrowUpRight : ArrowDownLeft}
            tone={summaryAccount && summaryAccount.unreconciledLines > 0 ? 'amber' : 'green'}
            loading={accounts.isPending}
          />
        </div>
        {summaryAccount && summaryAccount.unreconciledLines > 0 && summaryAccount.statementLines > 0 && (
          <Callout tone="info">Auto-match pairs lines with entries of the same amount within 7 days, preferring the one whose cheque or UTR number appears in the narration. Anything uncertain is left for you.</Callout>
        )}
        <Tabs
          label="Bank reconciliation"
          value={tab}
          onChange={setTab}
          className="mb-0"
          tabs={[
            { id: 'lines', label: 'Statement lines', count: summaryAccount?.unreconciledLines },
            { id: 'brs', label: 'Reconciliation statement' },
            { id: 'imports', label: 'Imports' },
          ]}
        />
        {account && tab === 'lines' && <LinesTab key={account.id} accountId={account.id} canEdit={canEdit} />}
        {account && tab === 'brs' && <BrsTab key={account.id} accountId={account.id} />}
        {account && tab === 'imports' && <ImportsTab key={account.id} accountId={account.id} />}
      </div>
      {importing && account && <ImportDialog accountId={account.id} accountName={`${account.code} ${account.name}`} onClose={() => setImporting(false)} />}
    </div>
  );
}
