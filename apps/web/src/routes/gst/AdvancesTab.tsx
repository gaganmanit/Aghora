import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowRightLeft, HandCoins, Plus } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { Meter } from '../../components/charts';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Badge, Button, Callout, DataTable, Dialog, Field, formatDate, formatRupees, Input, Money, Select, StatusBadge, Textarea, toast, type Column } from '../../components/ui';
import { useSettings } from '../../masterData';
import { todayIst } from '../../workflow';
import { GST_KEY, type Advance, type AdvanceCandidate } from './types';

function MarkDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const cands = useQuery({ queryKey: [...GST_KEY, 'advance-candidates'], queryFn: () => api<AdvanceCandidate[]>('/api/gst/advances/candidates') });
  const rates = ((useSettings().data?.get('gst.rates') as number[] | undefined) ?? [500, 1200, 1800, 2800]).filter((r) => r > 0);
  const [key, setKey] = useState('');
  const [gstBps, setGstBps] = useState(1800);
  const [amount, setAmount] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const pick = (cands.data ?? []).find((c) => `${c.voucherId}:${c.partyId}` === key);
  const tax = pick ? Math.round(((amount ?? pick.amountPaise) * gstBps) / (10000 + gstBps)) : 0;
  const run = useMutation({
    mutationFn: () => api<Advance>('/api/gst/advances', { method: 'POST', body: { voucherId: pick!.voucherId, partyId: pick!.partyId, gstBps, amountPaise: amount ?? undefined, note: note.trim() || undefined } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: GST_KEY });
      toast.success('Marked as an advance', 'A draft journal for the GST is waiting for approval in Vouchers.');
      onClose();
    },
  });
  return (
    <Dialog
      title="Mark a receipt as an advance"
      icon={HandCoins}
      size="md"
      description="GST is due on an advance received for a supply (CGST Act s.13). A draft journal moves the tax to output GST: Dr 1450 GST on advances, Cr output GST. It is set off when the tax invoice is raised."
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!pick} loading={run.isPending} onClick={() => run.mutate()}>
            Create GST journal
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Approved receipt from a client" hint={cands.data?.length === 0 ? 'No approved client receipts left to mark.' : undefined}>
          <Select value={key} onChange={(e) => { setKey(e.target.value); setAmount(null); }}>
            <option value="">Choose a receipt…</option>
            {(cands.data ?? []).map((c) => (
              <option key={`${c.voucherId}:${c.partyId}`} value={`${c.voucherId}:${c.partyId}`}>
                {c.docNo} · {formatDate(c.date)} · {c.partyName} · {formatRupees(c.amountPaise)}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Advance received (incl. GST)" hint={pick ? `Up to ${formatRupees(pick.amountPaise)}` : undefined}>
            <MoneyInput value={amount ?? pick?.amountPaise ?? null} onChange={setAmount} disabled={!pick} />
          </Field>
          <Field label="GST rate of the supply">
            <Select value={gstBps} onChange={(e) => setGstBps(Number(e.target.value))}>
              {rates.map((r) => (
                <option key={r} value={r}>
                  {r / 100}%
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {pick && (
          <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-600">
            GST included in the advance: <span className="font-semibold text-slate-900 tabular-nums">{formatRupees(tax)}</span>
          </p>
        )}
        <Field label="Note" hint="Optional">
          <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Mobilisation advance for slab work" />
        </Field>
        <ErrorBanner error={run.error} />
      </div>
    </Dialog>
  );
}

function AdjustDialog({ advance, onClose }: { advance: Advance; onClose: () => void }) {
  const qc = useQueryClient();
  const invoices = useQuery({
    queryKey: [...GST_KEY, 'advance-invoices', advance.partyId],
    queryFn: () => api<Array<{ id: string; docNo: string; invoiceDate: string; taxablePaise: number; totalPaise: number }>>(`/api/gst/advances/invoices?partyId=${advance.partyId}`),
  });
  const [invoiceId, setInvoiceId] = useState('');
  const [taxable, setTaxable] = useState<number | null>(advance.balanceTaxablePaise);
  const [date, setDate] = useState(todayIst());
  const run = useMutation({
    mutationFn: () => api('/api/gst/advances/' + advance.id + '/adjust', { method: 'POST', body: { salesInvoiceId: invoiceId, taxablePaise: taxable, date } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: GST_KEY });
      toast.success('Set-off created', 'A draft journal reverses the advance GST once approved.');
      onClose();
    },
  });
  return (
    <Dialog
      title="Set the advance off against an invoice"
      icon={ArrowRightLeft}
      size="md"
      description={`${advance.partyName}: ${formatRupees(advance.balanceTaxablePaise)} taxable value of the advance is still open. A draft journal takes that much GST back out of output tax (Dr output GST, Cr 1450), since the invoice charges it in full.`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!invoiceId || !taxable} loading={run.isPending} onClick={() => run.mutate()}>
            Create set-off journal
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Approved tax invoice to the client" hint={invoices.data?.length === 0 ? 'This client has no approved invoice yet.' : undefined}>
          <Select value={invoiceId} onChange={(e) => setInvoiceId(e.target.value)}>
            <option value="">Choose an invoice…</option>
            {(invoices.data ?? []).map((i) => (
              <option key={i.id} value={i.id}>
                {i.docNo} · {formatDate(i.invoiceDate)} · taxable {formatRupees(i.taxablePaise)}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Taxable value to set off">
            <MoneyInput value={taxable} onChange={setTaxable} />
          </Field>
          <Field label="Date" hint="On or after the invoice">
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
        <ErrorBanner error={run.error} />
      </div>
    </Dialog>
  );
}

export function AdvancesTab({ canManage }: { canManage: boolean }) {
  const list = useQuery({ queryKey: [...GST_KEY, 'advances'], queryFn: () => api<Advance[]>('/api/gst/advances') });
  const [marking, setMarking] = useState(false);
  const [adjusting, setAdjusting] = useState<Advance | null>(null);
  const rows = list.data ?? [];

  const columns: Column<Advance>[] = [
    {
      header: 'Receipt',
      cell: (a) => (
        <div className="leading-5">
          <Link to="/vouchers/$id" params={{ id: a.receiptVoucherId }} className="font-medium text-slate-900 tabular-nums hover:text-blue-700 hover:underline">
            {a.receiptNo}
          </Link>
          <p className="text-label text-slate-500">{formatDate(a.receivedOn)}</p>
        </div>
      ),
    },
    {
      header: 'Client',
      cell: (a) => (
        <div className="min-w-[10rem] leading-5">
          <p className="truncate font-medium text-slate-900">{a.partyName}</p>
          <p className="text-label text-slate-500">
            {a.projectCode ?? 'No project'} · {a.gstBps / 100}% {a.interState ? 'IGST' : 'CGST + SGST'}
          </p>
        </div>
      ),
    },
    { header: 'Advance', numeric: true, hideOnSmall: true, cell: (a) => <Money paise={a.amountPaise} /> },
    {
      header: 'GST on advance',
      numeric: true,
      cell: (a) => (
        <div className="leading-5">
          <Money paise={a.taxPaise} className="font-medium text-slate-900" />
          <div className="mt-0.5 flex justify-end">
            <Link to="/vouchers/$id" params={{ id: a.taxVoucherId }} className="hover:opacity-80">
              <StatusBadge status={a.taxVoucherStatus} size="sm" />
            </Link>
          </div>
        </div>
      ),
    },
    {
      header: 'Set off',
      cell: (a) => (
        <div className="w-40 space-y-1.5">
          <Meter value={a.adjustedTaxablePaise} max={a.taxablePaise} tone="emerald" label={`${a.partyName} advance set off`} />
          <p className="text-label text-slate-500 tabular-nums">
            {formatRupees(a.balanceTaxablePaise)} open of {formatRupees(a.taxablePaise)}
          </p>
          {a.adjustments.length > 0 && (
            <p className="text-micro text-slate-500">
              {a.adjustments.map((j) => `${j.invoiceNo ?? 'invoice'}${j.voucherStatus === 'posted' ? '' : ' (pending)'}`).join(', ')}
            </p>
          )}
        </div>
      ),
    },
    {
      header: 'Action',
      srOnlyHeader: true,
      width: '1px',
      cell: (a) =>
        canManage && a.balanceTaxablePaise > 0 ? (
          <Button size="sm" variant="secondary" icon={ArrowRightLeft} disabled={a.taxVoucherStatus !== 'posted'} title={a.taxVoucherStatus !== 'posted' ? 'Approve the GST journal first' : undefined} onClick={() => setAdjusting(a)}>
            Set off
          </Button>
        ) : a.balanceTaxablePaise === 0 ? (
          <Badge tone="green" size="sm">
            Fully set off
          </Badge>
        ) : null,
    },
  ];

  return (
    <div className="space-y-5">
      <Callout tone="warning" title="For your CA to review">
        GST on advances follows the rule that tax is due when an advance for a supply is received. Check the rate and place of supply with your CA before approving the journals; services
        advances under a works contract are usually taxable on receipt.
      </Callout>
      <ErrorBanner error={list.error} />
      <DataTable
        label="Advances register"
        columns={columns}
        rows={rows}
        rowKey={(a) => a.id}
        loading={list.isPending}
        toolbar={
          <div className="flex w-full flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-slate-600">
              {rows.length} advance{rows.length === 1 ? '' : 's'} · open GST{' '}
              <span className="font-semibold text-slate-900 tabular-nums">
                {formatRupees(rows.filter((a) => a.taxVoucherStatus === 'posted').reduce((t, a) => t + Math.round((a.taxPaise * a.balanceTaxablePaise) / Math.max(1, a.taxablePaise)), 0))}
              </span>
            </p>
            {canManage && (
              <Button size="sm" icon={Plus} onClick={() => setMarking(true)}>
                Mark receipt as advance
              </Button>
            )}
          </div>
        }
        empty={{
          icon: HandCoins,
          title: 'No advances marked',
          description: 'When a client pays before the tax invoice, mark the receipt here so its GST is paid in that month.',
          action: canManage ? (
            <Button icon={Plus} onClick={() => setMarking(true)}>
              Mark receipt as advance
            </Button>
          ) : undefined,
        }}
        mobileCard={(a) => (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate font-medium text-slate-900">{a.partyName}</p>
                <p className="text-label text-slate-500 tabular-nums">
                  {a.receiptNo} · {formatDate(a.receivedOn)}
                </p>
              </div>
              <StatusBadge status={a.taxVoucherStatus} size="sm" />
            </div>
            <div className="flex items-center justify-between text-sm">
              <span className="text-slate-500">GST {a.gstBps / 100}%</span>
              <Money paise={a.taxPaise} className="font-semibold text-slate-900" />
            </div>
            <Meter value={a.adjustedTaxablePaise} max={a.taxablePaise} tone="emerald" />
            {canManage && a.balanceTaxablePaise > 0 && a.taxVoucherStatus === 'posted' && (
              <Button size="sm" variant="secondary" fullWidth icon={ArrowRightLeft} onClick={() => setAdjusting(a)}>
                Set off against an invoice
              </Button>
            )}
          </div>
        )}
      />
      {marking && <MarkDialog onClose={() => setMarking(false)} />}
      {adjusting && <AdjustDialog advance={adjusting} onClose={() => setAdjusting(null)} />}
    </div>
  );
}
