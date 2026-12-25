import { SITE_IMPREST_ACCOUNT } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Wallet } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { useRequestId } from '../../components/useRequestId';
import { Button, Callout, Dialog, Field, Input, Select, toast } from '../../components/ui';
import { accountLabel, useAccounts } from '../../masterData';
import { todayIst } from '../../workflow';
import { cashBankAccounts } from '../vouchers/fields';
import { siteCashKey } from './SiteCashForm';

/** The float a new site starts with, unless more is short. */
export const DEFAULT_FLOAT_PAISE = 1_000_000;

/**
 * Pass 11, 3.7 (research R4, U11): **Give site float**, for the office. Filled in with the site,
 * the office cash ledger, ₹10,000 (or what is short, if more) and today. It drafts a contra voucher
 * (Dr Site Imprest for the site, Cr the cash or bank chosen) that goes through the voucher workflow.
 */
export function SiteFloatDialog({ project, cashShortPaise, onClose }: { project: { id: string; code: string; name: string }; cashShortPaise: number; onClose: () => void }) {
  const qc = useQueryClient();
  const accounts = useAccounts();
  const from = cashBankAccounts(accounts.data ?? []).filter((a) => a.systemKey !== SITE_IMPREST_ACCOUNT);
  const [fromAccountId, setFromAccountId] = useState('');
  const [amount, setAmount] = useState<number | null>(Math.max(DEFAULT_FLOAT_PAISE, cashShortPaise));
  const [date, setDate] = useState(todayIst());
  const [drafted, setDrafted] = useState<{ id: string } | null>(null);
  // The office cash (1110) first; otherwise the first cash or bank ledger.
  useEffect(() => {
    if (fromAccountId || from.length === 0) return;
    setFromAccountId((from.find((a) => a.systemKey === '1110') ?? from[0])!.id);
  }, [from, fromAccountId]);
  const body = { projectId: project.id, fromAccountId, amountPaise: amount ?? 0, date };
  const requestId = useRequestId(body);
  const give = useMutation({
    retry: false,
    mutationFn: () => api<{ id: string }>('/api/site-cash/float', { method: 'POST', body: { ...body, requestId } }),
    onSuccess: async (v) => {
      await qc.invalidateQueries({ queryKey: siteCashKey(project.id) });
      await qc.invalidateQueries({ queryKey: ['docs', 'voucher'] });
      toast.success('Float voucher drafted. Send it for approval from Vouchers.');
      setDrafted(v);
    },
  });
  const ready = !!fromAccountId && !!amount && amount > 0 && /^\d{4}-\d{2}-\d{2}$/.test(date);
  return (
    <Dialog
      title="Give site float"
      icon={Wallet}
      description="A contra voucher: cash moves from the office to the site. It is checked and approved like any voucher."
      onClose={onClose}
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="ghost" className="min-h-12 sm:min-h-10" onClick={onClose}>
            {drafted ? 'Close' : 'Cancel'}
          </Button>
          {!drafted && (
            <Button className="min-h-12 sm:min-h-10" loading={give.isPending} disabled={!ready} onClick={() => give.mutate()}>
              Draft the float voucher
            </Button>
          )}
        </div>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={give.error ?? accounts.error} />
        {drafted && (
          <Callout tone="success" title="Voucher drafted">
            <Link to={'/vouchers/$id' as never} params={{ id: drafted.id } as never} className="font-medium text-blue-700 underline underline-offset-2">
              Open the voucher to send it for approval
            </Link>
          </Callout>
        )}
        <div>
          <p className="text-label text-slate-500">Site</p>
          <p className="font-medium text-slate-900">{`${project.code} · ${project.name}`}</p>
        </div>
        <Field label="From (office cash or bank)">
          <Select value={fromAccountId} disabled={!!drafted} onChange={(e) => setFromAccountId(e.target.value)}>
            <option value="">Choose…</option>
            {from.map((a) => (
              <option key={a.id} value={a.id}>
                {accountLabel(a)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Amount (₹)">
          <MoneyInput value={amount} disabled={!!drafted} onChange={setAmount} />
        </Field>
        <Field label="Date">
          <Input type="date" value={date} max={todayIst()} disabled={!!drafted} onChange={(e) => setDate(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}
