import { can, SITE_IMPREST_ACCOUNT } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { HandCoins, Hourglass } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { useRequestId } from '../../components/useRequestId';
import { BackLink, Button, Callout, Card, Field, formatDate, Input, LoadingState, PageHeader, Select, StatCard, StatusBadge } from '../../components/ui';
import { accountLabel, useAccounts } from '../../masterData';
import { todayIst } from '../../workflow';
import { cashBankAccounts } from '../vouchers/fields';
import { rupees, SITE_CASH_PATH } from './SiteCashForm';

interface OwnSpendRow {
  id: string;
  docNo: string | null;
  date: string;
  projectCode: string;
  headName: string | null;
  amountPaise: number;
  upiRef: string | null;
  note: string | null;
  userId: string;
  userName: string;
  repayment: { voucherId: string; docNo: string | null; status: string } | null;
}
interface OwnSpends {
  owedPaise: number;
  waitingPaise: number;
  rows: OwnSpendRow[];
  /** Office only: each person with spends owed or waiting. */
  people?: Array<{ userId: string; name: string; owedPaise: number; waitingPaise: number }>;
}

export const OWN_SPENDS_PATH = '/site-cash/own-spends';
const ownSpendsKey = (userId: string) => ['own-spends', userId] as const;

/**
 * Pass 13, 1.2 (research R2): site spends paid from a supervisor's own UPI. A supervisor sees what the
 * firm owes him, and nothing else. The office picks a person, ticks the spends to repay, and drafts
 * one payment voucher (Dr 2175, Cr cash or bank) that is approved like any voucher; the spends clear
 * once it posts.
 */
export function OwnSpendsPage() {
  const me = useMe().data;
  const office = !!me && me.role !== 'supervisor';
  const [userId, setUserId] = useState('');
  const list = useQuery({
    queryKey: ownSpendsKey(office ? userId : 'me'),
    queryFn: () => api<OwnSpends>(`/api/own-spends${office && userId ? `?userId=${userId}` : ''}`),
    enabled: !!me,
  });
  const people = useQuery({ queryKey: ownSpendsKey(''), queryFn: () => api<OwnSpends>('/api/own-spends'), enabled: office });
  if (!me) return <LoadingState />;
  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow={<BackLink to={SITE_CASH_PATH}>Site cash</BackLink>}
        title={office ? 'Spends paid from own UPI' : 'Paid from my own UPI'}
        description={
          office
            ? 'Site spends a supervisor paid from his own UPI. Each is owed to him once approved, until the payment that repays it is approved.'
            : 'Site spends you paid from your own UPI. The office pays you back.'
        }
      />
      <ErrorBanner error={list.error ?? people.error} />
      {office && (
        <div className="max-w-sm">
          <Field label="Person">
            <Select value={userId} onChange={(e) => setUserId(e.target.value)}>
              <option value="">Everyone</option>
              {(people.data?.people ?? []).map((p) => (
                <option key={p.userId} value={p.userId}>
                  {`${p.name} · ${rupees(p.owedPaise)} owed`}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      )}
      {list.data && (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <StatCard label={office ? 'Owed' : 'Owed to you'} icon={HandCoins} tone={list.data.owedPaise > 0 ? 'amber' : 'green'} value={rupees(list.data.owedPaise)} sub="Approved, not yet paid back" />
            {list.data.waitingPaise > 0 && <StatCard label="Waiting for approval" icon={Hourglass} tone="blue" value={rupees(list.data.waitingPaise)} sub="Owed once the office approves it" />}
          </div>
          {office && userId && can(me.role, 'vouchers.create') ? (
            <RepayCard userId={userId} rows={list.data.rows} />
          ) : (
            <SpendList rows={list.data.rows} showPerson={office} />
          )}
        </>
      )}
      {list.isPending && <LoadingState />}
    </div>
  );
}

function SpendLine({ r, showPerson }: { r: OwnSpendRow; showPerson: boolean }) {
  return (
    <div className="min-w-0 flex-1">
      <p className="flex flex-wrap items-baseline justify-between gap-x-3 font-medium text-slate-900">
        <span>{`${r.headName ?? 'Spend'} · ${r.projectCode}`}</span>
        <span className="tabular-nums">{rupees(r.amountPaise)}</span>
      </p>
      <p className="text-label text-slate-600">
        {[formatDate(r.date), showPerson ? r.userName : null, r.upiRef ? `UTR ${r.upiRef}` : null, r.note].filter(Boolean).join(' · ')}
      </p>
      {r.repayment && (
        <p className="mt-0.5 flex items-center gap-2 text-label text-slate-600">
          <StatusBadge status={r.repayment.status} size="sm" />
          <Link to={'/vouchers/$id' as never} params={{ id: r.repayment.voucherId } as never} className="font-medium text-blue-700 underline underline-offset-2">
            {`Repayment ${r.repayment.docNo ?? 'drafted'}`}
          </Link>
        </p>
      )}
    </div>
  );
}

function SpendList({ rows, showPerson }: { rows: OwnSpendRow[]; showPerson: boolean }) {
  if (rows.length === 0) return <Card><p className="text-sm text-slate-600">Nothing is owed now.</p></Card>;
  return (
    <Card bodyClassName="divide-y divide-slate-100 p-0">
      {rows.map((r) => (
        <div key={r.id} className="flex gap-3 px-4 py-3">
          <SpendLine r={r} showPerson={showPerson} />
        </div>
      ))}
    </Card>
  );
}

function RepayCard({ userId, rows }: { userId: string; rows: OwnSpendRow[] }) {
  const qc = useQueryClient();
  const accounts = useAccounts();
  const from = cashBankAccounts(accounts.data ?? []).filter((a) => a.systemKey !== SITE_IMPREST_ACCOUNT);
  const open = rows.filter((r) => !r.repayment);
  const [ticked, setTicked] = useState<string[]>(() => open.map((r) => r.id));
  const [fromAccountId, setFromAccountId] = useState('');
  const [date, setDate] = useState(todayIst());
  const [drafted, setDrafted] = useState<{ id: string } | null>(null);
  useEffect(() => {
    if (fromAccountId || from.length === 0) return;
    setFromAccountId((from.find((a) => a.systemKey === '1110') ?? from[0])!.id);
  }, [from, fromAccountId]);
  const body = { userId, entryIds: [...ticked].sort(), fromAccountId, date };
  const requestId = useRequestId(body);
  const total = open.filter((r) => ticked.includes(r.id)).reduce((t, r) => t + r.amountPaise, 0);
  const repay = useMutation({
    retry: false,
    mutationFn: () => api<{ id: string }>('/api/own-spends/repay', { method: 'POST', body: { ...body, requestId } }),
    onSuccess: async (v) => {
      setDrafted(v);
      await qc.invalidateQueries({ queryKey: ['own-spends'] });
    },
  });
  return (
    <Card title="Pay back" description="Tick the spends to repay. One payment voucher is drafted; it is checked and approved like any voucher.">
      <div className="space-y-4">
        <ErrorBanner error={repay.error ?? accounts.error} />
        {drafted && (
          <Callout tone="success" title="Repayment drafted">
            <Link to={'/vouchers/$id' as never} params={{ id: drafted.id } as never} className="font-medium text-blue-700 underline underline-offset-2">
              Open the voucher to attach the payment slip and send it for approval
            </Link>
          </Callout>
        )}
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
          {rows.map((r) => (
            <li key={r.id} className="flex items-start gap-3 px-3 py-2.5">
              {!r.repayment ? (
                <input
                  type="checkbox"
                  aria-label={`Repay ${rupees(r.amountPaise)} of ${formatDate(r.date)}`}
                  className="mt-1 size-5 shrink-0 accent-blue-600"
                  checked={ticked.includes(r.id)}
                  onChange={(e) => setTicked((t) => (e.target.checked ? [...t, r.id] : t.filter((x) => x !== r.id)))}
                />
              ) : null}
              <SpendLine r={r} showPerson={false} />
            </li>
          ))}
          {rows.length === 0 && <li className="px-3 py-2.5 text-sm text-slate-600">Nothing is owed now.</li>}
        </ul>
        {open.length > 0 && (
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_12rem_auto] sm:items-end">
            <Field label="Paid from">
              <Select value={fromAccountId} onChange={(e) => setFromAccountId(e.target.value)}>
                {from.map((a) => (
                  <option key={a.id} value={a.id}>
                    {accountLabel(a)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Date">
              <Input type="date" value={date} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <Button loading={repay.isPending} disabled={ticked.length === 0 || !fromAccountId || !!drafted} onClick={() => repay.mutate()}>
              {`Draft repayment of ${rupees(total)}`}
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}
