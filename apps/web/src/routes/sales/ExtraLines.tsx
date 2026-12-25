import {
  can,
  formatINR,
  milliToQty,
  qtyToMilli,
  qtyValuePaise,
  TRADE_LABEL,
  TRADE_UNIT_LABEL,
  TRADE_UNITS,
  TRADES,
  type ExtraLine,
  type JobLine,
  type Trade,
  type TradeUnit,
} from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ListPlus, Minus, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Dialog, Field, Input, Select, toast } from '../../components/ui';
import { useTradeRates } from './tradeRateParts';
import { SALES_ROOT } from './types';

/**
 * Pass 12, 3.1: an extra by quantity. Lines come from the trade rate list (unit and rate filled in,
 * the rate editable here; the list stays as it is), are typed, or lower a line of the job. The
 * extra's amount is the sum of its lines; one that only takes work away is a credit instead.
 */

export type LineDraft =
  | { kind: 'list'; key: number; tradeRateId: string; description: string; unit: TradeUnit | null; qty: string; ratePaise: number | null }
  | { kind: 'typed'; key: number; trade: Trade | ''; description: string; unit: TradeUnit | ''; qty: string; ratePaise: number | null }
  | { kind: 'reduce'; key: number; jobLineId: string; description: string; qty: string };

let seq = 0;
const nextKey = () => ++seq;
const QTY_RE = /^\d{1,9}(\.\d{1,3})?$/;
const qtyOk = (q: string) => QTY_RE.test(q.trim()) && Number(q) > 0;
const rupees = (paise: number) => formatINR(paise).replace(/\.00$/, '');
const qtyWords = (q: string) => Number(q).toLocaleString('en-IN', { maximumFractionDigits: 3 });

/** The office's view of the job's lines (rate included); no cost needed here. */
export const useJobLines = (bookingId: string, enabled = true) =>
  useQuery({ queryKey: [...SALES_ROOT, 'job-lines', bookingId], queryFn: () => api<JobLine[]>(`/api/bookings/${bookingId}/job-lines`), enabled });

/** One draft's amount, signed (a reduction is negative), or null while it is not complete. */
export function draftAmount(d: LineDraft, jobLines: readonly JobLine[]): number | null {
  if (!qtyOk(d.qty)) return null;
  const milli = qtyToMilli(d.qty.trim());
  if (d.kind === 'reduce') {
    const l = jobLines.find((x) => x.id === d.jobLineId);
    return l ? -qtyValuePaise(milli, l.ratePaise) : null;
  }
  return d.ratePaise ? qtyValuePaise(milli, d.ratePaise) : null;
}

/** The body's `lines`, or null while a line is not complete. */
export function draftsToLines(drafts: readonly LineDraft[]): unknown[] | null {
  const out: unknown[] = [];
  for (const d of drafts) {
    if (!qtyOk(d.qty) || d.description.trim().length < 1) return null;
    const qty = d.qty.trim();
    if (d.kind === 'reduce') {
      if (!d.jobLineId) return null;
      out.push({ reducesJobLineId: d.jobLineId, description: d.description.trim(), qty });
    } else if (d.kind === 'list') {
      if (!d.tradeRateId || !d.ratePaise) return null;
      out.push({ tradeRateId: d.tradeRateId, description: d.description.trim(), qty, ratePaise: d.ratePaise });
    } else {
      if (!d.trade || !d.unit || !d.ratePaise) return null;
      out.push({ trade: d.trade, unit: d.unit, description: d.description.trim(), qty, ratePaise: d.ratePaise });
    }
  }
  return out.length ? out : null;
}

/** The lines of a new extra by quantity, as cards that fit a phone. */
export function ExtraLinesEditor({ bookingId, drafts, onChange }: { bookingId: string; drafts: LineDraft[]; onChange: (d: LineDraft[]) => void }) {
  const rates = useTradeRates();
  const job = useJobLines(bookingId);
  const active = (rates.data ?? []).filter((r) => r.active);
  const jobLines = job.data ?? [];
  const set = (key: number, patch: Partial<LineDraft>) => onChange(drafts.map((d) => (d.key === key ? ({ ...d, ...patch } as LineDraft) : d)));
  const total = drafts.reduce((s, d) => s + (draftAmount(d, jobLines) ?? 0), 0);
  return (
    <div className="space-y-3">
      <ErrorBanner error={rates.error ?? job.error} />
      <ul aria-label="Lines of this extra" className="space-y-2">
        {drafts.map((d, i) => {
          const amount = draftAmount(d, jobLines);
          const line = d.kind === 'reduce' ? jobLines.find((l) => l.id === d.jobLineId) : undefined;
          return (
            <li key={d.key} aria-label={`Extra line ${i + 1}`} className="space-y-2 rounded-lg border border-slate-200 p-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-micro font-semibold tracking-wide text-slate-500 uppercase">
                  {d.kind === 'list' ? 'From the rate list' : d.kind === 'typed' ? 'Typed line' : 'Less work on a job line'}
                </p>
                <Button size="sm" variant="ghost" icon={Trash2} aria-label={`Remove extra line ${i + 1}`} onClick={() => onChange(drafts.filter((x) => x.key !== d.key))} />
              </div>
              {d.kind === 'list' && (
                <Field label="Line from the rate list">
                  <Select
                    aria-label="Line from the rate list"
                    value={d.tradeRateId}
                    onChange={(e) => {
                      const r = active.find((x) => x.id === e.target.value);
                      set(d.key, { tradeRateId: e.target.value, description: r?.description ?? '', unit: r?.unit ?? null, ratePaise: r?.sellRatePaise ?? null });
                    }}
                  >
                    <option value="">Choose a line</option>
                    {active.map((r) => (
                      <option key={r.id} value={r.id}>{`${TRADE_LABEL[r.trade]}: ${r.description} (${TRADE_UNIT_LABEL[r.unit]})`}</option>
                    ))}
                  </Select>
                </Field>
              )}
              {d.kind === 'reduce' && (
                <Field label="Job line to lower">
                  <Select aria-label="Job line to lower" value={d.jobLineId} onChange={(e) => {
                    const l = jobLines.find((x) => x.id === e.target.value);
                    set(d.key, { jobLineId: e.target.value, description: l?.description ?? '' });
                  }}>
                    <option value="">Choose a line</option>
                    {jobLines.map((l) => (
                      <option key={l.id} value={l.id}>{`Line ${l.lineNo}: ${l.description} (${qtyWords(l.agreedQty)} ${TRADE_UNIT_LABEL[l.unit]})`}</option>
                    ))}
                  </Select>
                </Field>
              )}
              {d.kind === 'typed' && (
                <div className="grid gap-2 sm:grid-cols-2">
                  <Field label="Trade">
                    <Select aria-label="Trade" value={d.trade} onChange={(e) => set(d.key, { trade: e.target.value as Trade })}>
                      <option value="">Choose</option>
                      {TRADES.map((t) => <option key={t} value={t}>{TRADE_LABEL[t]}</option>)}
                    </Select>
                  </Field>
                  <Field label="Unit">
                    <Select aria-label="Unit" value={d.unit} onChange={(e) => set(d.key, { unit: e.target.value as TradeUnit })}>
                      <option value="">Choose</option>
                      {TRADE_UNITS.map((u) => <option key={u} value={u}>{TRADE_UNIT_LABEL[u]}</option>)}
                    </Select>
                  </Field>
                </div>
              )}
              <Field label="Description">
                <Input aria-label="Description" value={d.description} maxLength={200} onChange={(e) => set(d.key, { description: e.target.value })} />
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label={d.kind === 'reduce' ? 'How much less' : 'Quantity'} hint={unitOf(d, line) ? TRADE_UNIT_LABEL[unitOf(d, line)!] : undefined}>
                  <Input aria-label={d.kind === 'reduce' ? 'How much less' : 'Quantity'} inputMode="decimal" value={d.qty} onChange={(e) => set(d.key, { qty: e.target.value })} />
                </Field>
                {d.kind === 'reduce' ? (
                  <Field label="Rate">
                    <p className="py-2 text-sm text-slate-700 tabular-nums">{line ? `${rupees(line.ratePaise)} per ${TRADE_UNIT_LABEL[line.unit]}` : '—'}</p>
                  </Field>
                ) : (
                  <Field label="Rate" hint={d.kind === 'list' && unitOf(d) ? `per ${TRADE_UNIT_LABEL[unitOf(d)!]}` : undefined}>
                    <MoneyInput aria-label="Rate" value={d.ratePaise} onChange={(v) => set(d.key, { ratePaise: v })} />
                  </Field>
                )}
              </div>
              <p className="text-right text-sm font-medium text-slate-800 tabular-nums">{amount == null ? '—' : amount < 0 ? `− ${rupees(-amount)}` : rupees(amount)}</p>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" icon={ListPlus} onClick={() => onChange([...drafts, { kind: 'list', key: nextKey(), tradeRateId: '', description: '', unit: null, qty: '', ratePaise: null }])}>
          Add from the rate list
        </Button>
        <Button size="sm" variant="secondary" icon={Plus} onClick={() => onChange([...drafts, { kind: 'typed', key: nextKey(), trade: '', description: '', unit: '', qty: '', ratePaise: null }])}>
          Add a typed line
        </Button>
        <Button size="sm" variant="ghost" icon={Minus} onClick={() => onChange([...drafts, { kind: 'reduce', key: nextKey(), jobLineId: '', description: '', qty: '' }])}>
          Lower a job line
        </Button>
      </div>
      <p className="text-sm font-semibold text-slate-900 tabular-nums">Extra before GST: {total < 0 ? `− ${rupees(-total)}` : rupees(total)}</p>
      {drafts.length > 0 && total <= 0 && <p className="text-label text-amber-800">This only takes work away. Record it under Credits instead.</p>}
    </div>
  );
}

function unitOf(d: LineDraft, line?: JobLine): TradeUnit | null {
  if (d.kind === 'reduce') return line?.unit ?? null;
  return d.unit || null;
}

/** An extra's lines: unit, quantity, rate and amount; our cost and margin for the owner and the manager. */
export function ExtraLinesView({ lines, costPaise, marginPaise }: { lines: readonly ExtraLine[]; costPaise?: number | null; marginPaise?: number | null }) {
  return (
    <div className="space-y-1">
      <ul aria-label="Extra lines" className="space-y-0.5 text-label text-slate-700">
        {lines.map((l) => {
          const less = Number(l.qty) < 0;
          return (
            <li key={l.id} className="tabular-nums">
              {less ? 'Less ' : ''}
              {l.description}: {qtyWords(String(Math.abs(Number(l.qty))))} {TRADE_UNIT_LABEL[l.unit]} at {rupees(l.ratePaise)} = {less ? '− ' : ''}
              {rupees(Math.abs(l.amountPaise))}
              {l.listRatePaise != null && l.listRatePaise !== l.ratePaise && <span className="text-slate-500"> (list {rupees(l.listRatePaise)})</span>}
            </li>
          );
        })}
      </ul>
      {costPaise !== undefined && (
        <p className="text-label text-slate-500 tabular-nums">
          {costPaise == null ? 'Our cost: not entered on every line' : `Our cost ${rupees(costPaise)} · margin ${rupees(marginPaise ?? 0)}`}
        </p>
      )}
    </div>
  );
}

/**
 * Add extra for the excess: beside a line measured past its agreed quantity, a new extra with one
 * line for the excess at the line's quoted rate. Only the office sees it.
 */
export function ExcessExtraButton({ bookingId, jobLineId, excessQty }: { bookingId: string; jobLineId: string; excessQty: string }) {
  const me = useMe().data;
  const [open, setOpen] = useState(false);
  if (!me || !can(me.role, 'bookings.manage')) return null;
  return (
    <>
      <Button size="sm" variant="secondary" icon={Plus} onClick={() => setOpen(true)}>
        Add extra for the excess
      </Button>
      {open && <ExcessExtraDialog bookingId={bookingId} jobLineId={jobLineId} excessQty={excessQty} onClose={() => setOpen(false)} />}
    </>
  );
}

function ExcessExtraDialog({ bookingId, jobLineId, excessQty, onClose }: { bookingId: string; jobLineId: string; excessQty: string; onClose: () => void }) {
  const qc = useQueryClient();
  const job = useJobLines(bookingId);
  const line = job.data?.find((l) => l.id === jobLineId);
  const [qty, setQty] = useState(milliToQty(qtyToMilli(excessQty)).replace(/\.?0+$/, ''));
  const [description, setDescription] = useState<string | null>(null);
  const text = description ?? (line ? `${line.description} (excess over the quotation)` : '');
  const save = useMutation({
    mutationFn: () =>
      api(`/api/bookings/${bookingId}/extras`, {
        method: 'POST',
        body: { description: text.trim(), lines: [{ trade: line!.trade, unit: line!.unit, description: text.trim(), qty: qty.trim(), ratePaise: line!.ratePaise }] },
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: SALES_ROOT });
      toast.success('Extra added. Send it to the client for a yes.');
      onClose();
    },
  });
  const amount = line && qtyOk(qty) ? qtyValuePaise(qtyToMilli(qty.trim()), line.ratePaise) : null;
  return (
    <Dialog
      title="Add extra for the excess"
      description={line ? `Line ${line.lineNo}: ${line.description}, at the quoted rate of ${rupees(line.ratePaise)} per ${TRADE_UNIT_LABEL[line.unit]}. The client agrees before it is billed.` : undefined}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={save.isPending} disabled={!line || !qtyOk(qty) || text.trim().length < 3} onClick={() => save.mutate()}>Add extra</Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error ?? job.error} />
        <Field label="What is the extra work?">
          <Input aria-label="What is the extra work?" value={text} maxLength={200} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label="Excess quantity" hint={line ? TRADE_UNIT_LABEL[line.unit] : undefined}>
          <Input aria-label="Excess quantity" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} />
        </Field>
        <p className="text-sm font-semibold text-slate-900 tabular-nums">Extra before GST: {amount == null ? '—' : rupees(amount)}</p>
      </div>
    </Dialog>
  );
}
