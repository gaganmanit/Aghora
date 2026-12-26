import { MEASURE_TYPE_OF_UNIT, measureDimensions, measuredQty, milliToQty, qtyToMilli, TRADE_UNIT_LABEL, trimQty, type MeasureRow, type MeasureRowInput, type TradeUnit } from '@aghora/shared';
import { Plus, Trash2 } from 'lucide-react';
import { Button, Checkbox, IconButton, Input } from '../../components/ui';

/**
 * Pass 12, 1.2: the rows behind a quantity (place, number, length, breadth or height, deduction)
 * with a running total. Used under a works line on the quotation, and (1.4) for each job line on a
 * client's measurement sheet. On a phone each row is a card; from a tablet up the fields sit in a row.
 */

let nextKey = 1;
const QTY_OK = /^\d{1,11}(\.\d{1,3})?$/;

export interface MeasureDraft {
  key: number;
  place: string;
  nos: string;
  length: string;
  breadth: string;
  height: string;
  /** Direct quantity (kg, MT, lump sum) only. */
  qty: string;
  deduction: boolean;
}

export const emptyMeasure = (): MeasureDraft => ({ key: nextKey++, place: '', nos: '1', length: '', breadth: '', height: '', qty: '', deduction: false });

const text = (v: string | null) => (v == null ? '' : trimQty(v.replace('-', '')));

/** Drafts from saved rows (a quotation line's, or a sheet's). */
export const measureDrafts = (rows: ReadonlyArray<Pick<MeasureRow, 'place' | 'nos' | 'length' | 'breadth' | 'height' | 'qty' | 'deduction'>>): MeasureDraft[] =>
  rows.map((r) => ({ key: nextKey++, place: r.place ?? '', nos: text(r.nos), length: text(r.length), breadth: text(r.breadth), height: text(r.height), qty: text(r.qty), deduction: r.deduction }));

const clean = (s: string) => s.replace(/,/g, '').trim();
const dim = (s: string) => (QTY_OK.test(clean(s)) && Number(clean(s)) > 0 ? clean(s) : null);

/** A draft as the API takes it. */
export function measureInput(unit: TradeUnit, d: MeasureDraft): MeasureRowInput {
  const direct = MEASURE_TYPE_OF_UNIT[unit] === 'direct';
  return {
    ...(d.place.trim() ? { place: d.place.trim() } : {}),
    nos: direct ? '1' : clean(d.nos) || '1',
    ...(direct ? { qty: clean(d.qty) } : {}),
    ...(!direct && clean(d.length) ? { length: clean(d.length) } : {}),
    ...(!direct && clean(d.breadth) ? { breadth: clean(d.breadth) } : {}),
    ...(!direct && clean(d.height) ? { height: clean(d.height) } : {}),
    deduction: d.deduction,
  };
}

/** Each row's signed quantity, or what it still needs, and the total of the rows that measure. */
export function measureTotals(unit: TradeUnit, rows: readonly MeasureDraft[]): { rows: Array<{ qty: string | null; problem: string | null }>; totalMilli: bigint } {
  const type = MEASURE_TYPE_OF_UNIT[unit];
  let totalMilli = 0n;
  const out = rows.map((d) => {
    const r = { nos: dim(d.nos) ?? (clean(d.nos) ? null : '1'), length: dim(d.length), breadth: dim(d.breadth), height: dim(d.height), qty: dim(d.qty), deduction: d.deduction };
    if (r.nos === null) return { qty: null, problem: 'Enter the number above zero' };
    try {
      measureDimensions(type, r);
      const qty = measuredQty(type, r);
      totalMilli += qtyToMilli(qty);
      return { qty, problem: null };
    } catch (e) {
      return { qty: null, problem: (e as Error).message };
    }
  });
  return { rows: out, totalMilli };
}

/** The total as a quantity box shows it ("179"), or '' when the rows come to nothing yet. */
export const totalText = (milli: bigint) => (milli > 0n ? trimQty(milliToQty(milli)) : '');

const numberText = (milli: bigint) => Number(milliToQty(milli)).toLocaleString('en-IN', { maximumFractionDigits: 3 });

export function MeasureRows({
  label,
  unit,
  rows,
  onChange,
}: {
  /** "Line 1": names every field ("Line 1 row 2 length"). */
  label: string;
  unit: TradeUnit;
  rows: MeasureDraft[];
  onChange: (rows: MeasureDraft[]) => void;
}) {
  const type = MEASURE_TYPE_OF_UNIT[unit];
  const totals = measureTotals(unit, rows);
  const set = (key: number, patch: Partial<MeasureDraft>) => onChange(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const fields: Array<'length' | 'breadth' | 'height'> = type === 'area' || type === 'volume' ? ['length', 'breadth', 'height'] : type === 'length' ? ['length'] : [];
  const lower = label.toLowerCase();
  return (
    <div className="space-y-2">
      {type === 'area' && <p className="text-label text-slate-500">Two of length, breadth and height: a floor is length × breadth, a wall length × height.</p>}
      <ol aria-label={`Rows of ${lower}`} className="space-y-2">
        {rows.map((r, i) => {
          const n = `${label} row ${i + 1}`;
          const t = totals.rows[i]!;
          return (
            <li key={r.key} aria-label={`Row ${i + 1}`} className="rounded-lg border border-slate-200 bg-white p-3">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-[minmax(0,1fr)_4.5rem_repeat(3,5.5rem)_auto] sm:items-end">
                <label className="col-span-2 block sm:col-span-1">
                  <span className="mb-1 block text-label text-slate-500">Place</span>
                  <Input aria-label={`${n} place`} value={r.place} maxLength={150} placeholder="Hall, north wall" onChange={(e) => set(r.key, { place: e.target.value })} />
                </label>
                {type !== 'direct' && (
                  <label className="block">
                    <span className="mb-1 block text-label text-slate-500">Nos</span>
                    <Input aria-label={`${n} nos`} inputMode="decimal" className="text-right tabular-nums" value={r.nos} onChange={(e) => set(r.key, { nos: e.target.value })} />
                  </label>
                )}
                {fields.map((f) => (
                  <label key={f} className="block">
                    <span className="mb-1 block text-label text-slate-500 capitalize">{f}</span>
                    <Input aria-label={`${n} ${f}`} inputMode="decimal" className="text-right tabular-nums" value={r[f]} onChange={(e) => set(r.key, { [f]: e.target.value })} />
                  </label>
                ))}
                {type === 'direct' && (
                  <label className="block">
                    <span className="mb-1 block text-label text-slate-500">Quantity</span>
                    <Input aria-label={`${n} quantity`} inputMode="decimal" className="text-right tabular-nums" value={r.qty} onChange={(e) => set(r.key, { qty: e.target.value })} />
                  </label>
                )}
                <div className="col-span-2 flex items-center justify-between gap-2 sm:col-span-1">
                  <Checkbox label="Less" aria-label={`${n} is a deduction`} checked={r.deduction} onChange={(e) => set(r.key, { deduction: e.target.checked })} />
                  <IconButton icon={Trash2} size="sm" label={`Remove ${lower} row ${i + 1}`} onClick={() => onChange(rows.filter((x) => x.key !== r.key))} />
                </div>
              </div>
              <p className="mt-1 text-right text-label tabular-nums">
                {t.problem ? <span className="text-amber-800">{t.problem}</span> : <span className="text-slate-600">{numberText(qtyToMilli(t.qty!))} {TRADE_UNIT_LABEL[unit]}</span>}
              </p>
            </li>
          );
        })}
      </ol>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" size="sm" icon={Plus} className="text-blue-700" aria-label={`Add a row to ${lower}`} disabled={rows.length >= 50} onClick={() => onChange([...rows, emptyMeasure()])}>
          Add a row
        </Button>
        <p className="text-sm text-slate-600">
          Total <span aria-label={`${label} measured total`} className="font-semibold text-slate-900 tabular-nums">{numberText(totals.totalMilli)} {TRADE_UNIT_LABEL[unit]}</span>
        </p>
      </div>
    </div>
  );
}
