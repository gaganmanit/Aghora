import { can, formatINR, RELEASE_REASON_MIN, type RetentionHeldRow } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { BackLink, Badge, Button, Callout, DataTable, Dialog, Field, formatDate, formatRupees, Input, Money, PageHeader, Select, Textarea, toast, type Column } from '../../components/ui';
import { useAccounts } from '../../masterData';
import { todayIst } from '../../workflow';
import { cashBankAccounts, InstrumentField } from '../vouchers/fields';
import { VOUCHER_LISTS_KEY } from '../vouchers/types';

/** Pass 8, 3.6: retention held from contractors per site, when it falls due, and Release. */
export const RETENTION_HELD_KEY = ['contracts', 'retention-held'] as const;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** "1 open snag", "2 defect tickets" or nothing. */
function openWork(r: RetentionHeldRow): string[] {
  return [r.openSnags > 0 ? plural(r.openSnags, 'open snag') : null, r.openDlpTickets > 0 ? plural(r.openDlpTickets, 'open defect ticket') : null].filter((s): s is string => !!s);
}

export function RetentionHeldPage() {
  const me = useMe().data;
  const today = todayIst();
  const q = useQuery({ queryKey: RETENTION_HELD_KEY, queryFn: () => api<{ rows: RetentionHeldRow[] }>('/api/contracts/retention-held') });
  const [releasing, setReleasing] = useState<RetentionHeldRow | null>(null);
  const mayRelease = !!me && can(me.role, 'vouchers.create');
  const rows = q.data?.rows ?? [];
  const columns: Column<RetentionHeldRow>[] = [
    {
      header: 'Contractor',
      cell: (r) => (
        <div className="min-w-36">
          <Link to="/contractors/$id" params={{ id: r.partyId }} className="font-medium text-slate-900 hover:text-blue-700 hover:underline">
            {r.partyName}
          </Link>
          <p className="mt-0.5 text-label text-slate-500">{r.projectCode}</p>
        </div>
      ),
    },
    {
      header: 'Held',
      numeric: true,
      cell: (r) => (
        <div>
          <Money paise={r.heldPaise} className="font-medium" />
          {(r.waitingPaise ?? 0) > 0 && <p className="mt-0.5 text-label whitespace-nowrap text-amber-700">{`${formatRupees(r.waitingPaise)} release waiting`}</p>}
        </div>
      ),
    },
    {
      header: 'Due',
      cell: (r) =>
        r.dueOn ? (
          <span className="whitespace-nowrap tabular-nums">
            {formatDate(r.dueOn)}
            {r.dueOn <= today && (
              <Badge tone="green" size="sm" className="ml-1.5">
                Due now
              </Badge>
            )}
          </span>
        ) : (
          <span className="text-slate-500">{r.allOrdersClosed ? 'No order or handover yet' : 'Order still open'}</span>
        ),
    },
    {
      header: 'Closed · DLP',
      hideOnSmall: true,
      cell: (r) => (
        <span className="text-label whitespace-nowrap text-slate-500 tabular-nums">
          {r.lastClosedOn ? formatDate(r.lastClosedOn) : '—'} · {r.dlpEndsOn ? formatDate(r.dlpEndsOn) : '—'}
        </span>
      ),
    },
    {
      header: 'Open work',
      cell: (r) => {
        const open = openWork(r);
        return open.length ? <span className="text-amber-700">{open.join(', ')}</span> : <span className="text-slate-300">—</span>;
      },
    },
    ...(mayRelease
      ? [
          {
            header: '',
            cell: (r: RetentionHeldRow) => (
              <Button size="sm" variant="secondary" onClick={() => setReleasing(r)}>
                Release
              </Button>
            ),
          },
        ]
      : []),
  ];
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to="/work-orders">Work orders</BackLink>}
        title="Retention held"
        description="Retention kept back from each contractor on each site. It falls due once every order is closed and the site's defect liability period has ended."
      />
      <ErrorBanner error={q.error} />
      <DataTable label="Retention held" columns={columns} rows={rows} rowKey={(r) => `${r.partyId}:${r.projectId}`} loading={q.isPending} empty="No retention is held from any contractor." />
      {releasing && <ReleaseDialog row={releasing} onClose={() => setReleasing(null)} />}
    </div>
  );
}

/** Codes the dialog explains next to its fields, so the banner stays quiet for them. */
const EXPLAINED = ['OPEN_SNAGS_REASON'] as const;

function ReleaseDialog({ row, onClose }: { row: RetentionHeldRow; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const accounts = cashBankAccounts(useAccounts().data ?? []);
  const [account, setAccount] = useState('');
  const [date, setDate] = useState(todayIst());
  // Review M-6: a release already waiting for approval is not offered again.
  const left = Math.max(0, row.heldPaise - (row.waitingPaise ?? 0));
  const [amount, setAmount] = useState<number | null>(left);
  const [instrument, setInstrument] = useState('');
  const [reason, setReason] = useState('');
  const open = openWork(row);
  const needsReason = open.length > 0;
  const release = useMutation({
    mutationFn: () =>
      api<{ id: string }>('/api/contracts/retention-held/release', {
        method: 'POST',
        body: {
          partyId: row.partyId,
          projectId: row.projectId,
          date,
          cashBankAccountId: account,
          amountPaise: amount,
          instrumentRef: instrument.trim() || null,
          reason: reason.trim() || null,
        },
      }),
    onSuccess: async (v) => {
      await qc.invalidateQueries({ queryKey: RETENTION_HELD_KEY });
      await qc.invalidateQueries({ queryKey: VOUCHER_LISTS_KEY });
      toast.success('Release voucher made. Attach the receipt and submit it for approval.');
      onClose();
      void navigate({ to: '/vouchers/$id', params: { id: v.id } });
    },
  });
  const reasonError = release.error instanceof ApiError && release.error.code === 'OPEN_SNAGS_REASON' ? release.error.message : undefined;
  const tooMuch = amount !== null && amount > left;
  const blocked = !account || amount === null || Number.isNaN(amount) || amount <= 0 || tooMuch || (needsReason && reason.trim().length < RELEASE_REASON_MIN);
  return (
    <Dialog
      title={`Release retention to ${row.partyName}`}
      size="md"
      description={`${formatINR(row.heldPaise)} held on ${row.projectCode}.${(row.waitingPaise ?? 0) > 0 ? ` ${formatINR(row.waitingPaise)} of it is in a release waiting for approval.` : ''}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={release.isPending} disabled={blocked} onClick={() => release.mutate()}>
            Make payment voucher
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {needsReason && (
          <Callout tone="warning">
            <p>
              {open.join(' and ')} with this contractor here. Say why you are releasing before they are fixed.
            </p>
          </Callout>
        )}
        {!row.dueOn && (
          <Callout tone="info">
            <p>Not due yet: an order is still open. The approver will check the handover and defects before it is paid.</p>
          </Callout>
        )}
        <Field label="Pay from">
          <Select value={account} onChange={(e) => setAccount(e.target.value)}>
            <option value="">Choose cash or bank</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} {a.name}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Date">
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Amount" error={tooMuch ? `Release ${formatRupees(left)} or less.` : undefined}>
            <MoneyInput value={amount} onChange={setAmount} invalid={tooMuch} />
          </Field>
        </div>
        <InstrumentField value={instrument} onChange={(e) => setInstrument(e.target.value)} />
        <Field label={needsReason ? 'Why release now' : 'Why release now (optional)'} required={needsReason} error={reasonError}>
          <Textarea value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <ErrorBanner error={release.error} shownBelow={EXPLAINED} />
      </div>
    </Dialog>
  );
}
