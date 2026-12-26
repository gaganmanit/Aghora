import { ERROR_MESSAGES, formatINR, GST_SET_OFF_NOTE, GST_SET_OFF_ORDER_NOTE } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, buttonClass, Dialog, Field, formatDate, Input, Select } from '../../components/ui';
import { GST_KEY, type GstMonth } from './types';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-11" → "Nov 2026". */
export const fullMonth = (period: string) => `${MONTHS[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}`;
const HEAD = { cgst: 'CGST', sgst: 'SGST', igst: 'IGST' } as const;
type Head = keyof typeof HEAD;

/**
 * Review N-2: what the dialog says about the journal's date, worded from whether the month is
 * locked now (`monthLocked`, `postingDate` from the API), not from the date itself. Nothing while
 * the journal is dated the month's last day of an open month.
 */
function journalDateNote(period: string, setOff: NonNullable<GstMonth['setOff']>): string | null {
  const { journalDate, postingDate, monthLocked } = setOff;
  if (!journalDate || !postingDate) return null;
  const month = fullMonth(period);
  const dated = `Dated ${formatDate(journalDate)}`;
  if (journalDate === postingDate) return monthLocked ? `${dated}, the first open day: ${month} is locked. Its GST month stays ${month}.` : null;
  // A posted journal keeps its date; one waiting is refused until it is dated the day the API names.
  if (setOff.journalStatus === 'posted') return journalDate.slice(0, 7) === period ? null : `${dated}. Its GST month stays ${month}.`;
  return `${dated}. ${ERROR_MESSAGES.SET_OFF_DATE(month, formatDate(postingDate), !!monthLocked)}`;
}

/**
 * Pass 10, 1.5: after GSTR-3B is marked filed, copy what the portal did: a draft journal moving the
 * credit used against the tax payable (Rule 88A order), then a payment voucher for the cash part,
 * by challan. Both go through the usual approval.
 */
export function SetOffDialog({ s, onClose }: { s: GstMonth; onClose: () => void }) {
  const qc = useQueryClient();
  const period = s.period;
  const setOff = s.setOff ?? null;
  // Review I-2: a cancelled journal or payment can be made again (the API refuses while the month's payment is live).
  const journalLive = !!setOff && setOff.journalStatus !== 'cancelled';
  const paymentLive = !!setOff?.paymentVoucherId && setOff.paymentStatus !== 'cancelled';
  const steps = (s.books.utilisation ?? []).filter((u) => u.paise > 0);
  const dateNote = setOff ? journalDateNote(period, setOff) : null;
  const cash = s.books.netPayable;
  const [bankAccountId, setBank] = useState('');
  const [cpin, setCpin] = useState('');
  const [cin, setCin] = useState('');
  const [challanDate, setChallanDate] = useState('');
  const banks = useQuery({ queryKey: ['bank', 'accounts', 'gst-payment'], queryFn: () => api<Array<{ id: string; code: string; name: string; active: boolean }>>('/api/bank/accounts'), enabled: journalLive && !paymentLive });
  const refresh = () => qc.invalidateQueries({ queryKey: GST_KEY });
  const journal = useMutation({ mutationFn: () => api<{ id: string }>('/api/gst/set-off', { method: 'POST', body: { period } }), onSuccess: refresh });
  const payment = useMutation({
    mutationFn: () => api<{ id: string }>(`/api/gst/set-off/${period}/payment`, { method: 'POST', body: { bankAccountId, cpin, cin, challanDate } }),
    onSuccess: refresh,
  });

  return (
    <Dialog title={`Set off and pay for ${fullMonth(period)}`} onClose={onClose} size="md">
      <div className="space-y-4 text-sm">
        <p className="text-xs text-amber-800">{GST_SET_OFF_NOTE}</p>
        <div>
          <h3 className="font-semibold text-slate-900">1. Set-off journal</h3>
          <p className="mt-1 text-xs text-amber-800">{GST_SET_OFF_ORDER_NOTE}</p>
          {steps.length === 0 ? (
            <p className="mt-1 text-slate-600">No credit used this month.</p>
          ) : (
            <ul className="mt-1 space-y-1">
              {steps.map((u) => (
                <li key={`${u.from}-${u.to}`} className="flex justify-between gap-4">
                  <span className="text-slate-600">{`${HEAD[u.from as Head]} credit against ${HEAD[u.to as Head]}`}</span>
                  <span className="tabular-nums text-slate-900">{formatINR(u.paise)}</span>
                </li>
              ))}
            </ul>
          )}
          <ErrorBanner error={journal.error} />
          {setOff && journalLive ? (
            <>
              {dateNote && <p className="mt-1 text-slate-600">{dateNote}</p>}
              <Link to="/vouchers/$id" params={{ id: setOff.journalVoucherId }} className="mt-2 inline-block text-blue-700 hover:underline">
                Open the set-off journal
              </Link>
            </>
          ) : (
            <Button className="mt-2" size="sm" loading={journal.isPending} disabled={steps.length === 0} onClick={() => journal.mutate()}>
              {setOff ? 'Make set-off journal again' : 'Make set-off journal'}
            </Button>
          )}
        </div>
        <div>
          <h3 className="font-semibold text-slate-900">2. GST payment</h3>
          <p className="mt-1 text-slate-600">
            Cash to pay: {(Object.keys(HEAD) as Head[]).filter((h) => cash[h] > 0).map((h) => `${HEAD[h]} ${formatINR(cash[h])}`).join(' · ') || formatINR(0)}
          </p>
          {setOff?.paymentVoucherId && paymentLive ? (
            <Link to="/vouchers/$id" params={{ id: setOff.paymentVoucherId }} className={buttonClass({ variant: 'secondary', size: 'sm', className: 'mt-2' })}>
              Open the GST payment
            </Link>
          ) : journalLive ? (
            <form
              className="mt-2 grid gap-3 sm:grid-cols-2"
              onSubmit={(e) => {
                e.preventDefault();
                payment.mutate();
              }}
            >
              <Field label="Paid from" className="sm:col-span-2">
                <Select value={bankAccountId} onChange={(e) => setBank(e.target.value)} required>
                  <option value="">Choose a bank account</option>
                  {(banks.data ?? []).filter((b) => b.active).map((b) => (
                    <option key={b.id} value={b.id}>{`${b.code} · ${b.name}`}</option>
                  ))}
                </Select>
              </Field>
              <Field label="CPIN">
                <Input value={cpin} onChange={(e) => setCpin(e.target.value.trim())} required maxLength={14} inputMode="numeric" />
              </Field>
              <Field label="CIN">
                <Input value={cin} onChange={(e) => setCin(e.target.value.trim())} required maxLength={40} />
              </Field>
              <Field label="Challan date">
                <Input type="date" value={challanDate} onChange={(e) => setChallanDate(e.target.value)} required />
              </Field>
              <div className="sm:col-span-2">
                <ErrorBanner error={payment.error ?? banks.error} />
                <Button type="submit" size="sm" loading={payment.isPending}>
                  Make GST payment
                </Button>
              </div>
            </form>
          ) : (
            <p className="mt-1 text-slate-500">Make the set-off journal first.</p>
          )}
        </div>
      </div>
    </Dialog>
  );
}
