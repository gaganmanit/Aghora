import { bpsPct, formatINR, marginBps, TRADE_LABEL, TRADE_UNIT_LABEL, worksGstMismatches, worksMargin } from '@aghora/shared';
import { useMe } from '../../auth';
import { Button, Card, cn } from '../../components/ui';
import { marginText } from './tradeRateParts';
import type { QuoteDetail, QuoteLine, WorksTotals } from './types';

const rupees = (paise: number) => formatINR(paise).replace(/\.00$/, '');
const NOT_PRINTED = 'Shown to owners and managers only. Never printed.';

/** Pass 11, 2b.4: our cost reaches the owner and the manager only; the form reads it from the list. */
export function useSeesCost(): boolean {
  const role = useMe().data?.role;
  return role === 'owner' || role === 'manager';
}

/** "Our cost ₹18 · Margin 35.7%" under a line, for the owner and the manager. Never printed. */
export function WorksLineMargin({ ratePaise, costRatePaise, show }: { ratePaise: number; costRatePaise: number | null | undefined; show?: boolean }) {
  const sees = useSeesCost();
  if (!(show ?? sees) || costRatePaise === undefined || ratePaise <= 0) return null;
  if (costRatePaise === null) return <span className="block text-label text-slate-400" title={NOT_PRINTED}>Cost not entered</span>;
  const bps = marginBps(ratePaise, costRatePaise);
  return (
    <span className={cn('block text-label tabular-nums', bps != null && bps < 0 ? 'font-medium text-red-700' : 'text-slate-500')} title={NOT_PRINTED}>
      Our cost {rupees(costRatePaise)} · {marginText(bps)}
    </span>
  );
}

/** "Margin on our cost: ₹x (y% of the price) · cost not entered for n lines", marked Not printed. Never blocks. */
export function WorksMarginSummary({ lines, show }: { lines: ReadonlyArray<{ qty: string; amountPaise: number; costRatePaise?: number | null; optional?: boolean }>; show?: boolean }) {
  const sees = useSeesCost();
  if (!(show ?? sees) || lines.length === 0 || lines.every((l) => l.costRatePaise === undefined)) return null;
  const m = worksMargin(lines);
  return (
    <p className="mt-3 border-t border-dashed border-slate-200 pt-2 text-right text-label text-slate-600" title={NOT_PRINTED}>
      {m.marginBps == null ? (
        'Margin not known: no line has our cost'
      ) : (
        <>
          Margin on our cost: <span className={cn('font-semibold tabular-nums', m.marginPaise < 0 ? 'text-red-700' : 'text-slate-900')}>{rupees(m.marginPaise)} ({bpsPct(Math.round(m.marginBps / 10) * 10)} of the price)</span>
        </>
      )}
      {m.linesWithoutCost > 0 && m.marginBps != null && ` · cost not entered for ${m.linesWithoutCost} ${m.linesWithoutCost === 1 ? 'line' : 'lines'}`}
      <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-micro font-medium text-slate-500 uppercase">Not printed</span>
    </p>
  );
}

const qtyText = (q: string) => Number(q).toLocaleString('en-IN', { maximumFractionDigits: 3 });
const dims = (m: NonNullable<QuoteLine['measures']>[number]) => [m.length, m.breadth, m.height].filter((d): d is string => d != null).map(qtyText).join(' × ');

/** Pass 12, 1.2: how the quantity was reached, on the office's screen only (never printed). */
function LineRows({ line }: { line: QuoteLine }) {
  const rows = line.measures ?? [];
  return (
    <details className="mt-1 text-label text-slate-600">
      <summary className="cursor-pointer text-blue-700">Measured in {rows.length} {rows.length === 1 ? 'row' : 'rows'}</summary>
      <ul aria-label={`Rows of line ${line.lineNo}`} className="mt-1 space-y-0.5 tabular-nums">
        {rows.map((m) => (
          <li key={m.rowNo} className="flex justify-between gap-3">
            <span className="min-w-0 wrap-anywhere">
              {m.deduction ? 'Less ' : ''}
              {m.place ?? `Row ${m.rowNo}`}
              {dims(m) && <span className="text-slate-400"> · {Number(m.nos) !== 1 ? `${qtyText(m.nos)} × ` : ''}{dims(m)}</span>}
            </span>
            <span>{qtyText(m.qty)} {TRADE_UNIT_LABEL[line.unit]}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** The money of a works quotation, as on its page. */
export function WorksTotalsList({ works, gstBps }: { works: WorksTotals; gstBps: number }) {
  return (
    <dl className="ml-auto max-w-sm space-y-1 text-sm tabular-nums [&_dd]:text-right">
      <div className="flex justify-between gap-3 text-slate-600">
        <dt>Work before GST</dt>
        <dd>{formatINR(works.taxablePaise)}</dd>
      </div>
      <div className="flex justify-between gap-3 text-slate-600">
        <dt>CGST + SGST ({bpsPct(gstBps)})</dt>
        <dd>{formatINR(works.cgstPaise + works.sgstPaise)}</dd>
      </div>
      {works.roundOffPaise !== 0 && (
        <div className="flex justify-between gap-3 text-slate-600">
          <dt>Round off</dt>
          <dd>{formatINR(works.roundOffPaise)}</dd>
        </div>
      )}
      <div className="flex justify-between gap-3 border-t border-slate-200 pt-2 text-base font-semibold text-slate-900">
        <dt>Total</dt>
        <dd>{formatINR(works.totalPaise)}</dd>
      </div>
      {(works.optionalPaise ?? 0) > 0 && (
        <div className="flex justify-between gap-3 text-slate-600">
          <dt>Optional, not in the total</dt>
          <dd>{formatINR(works.optionalPaise!)} + GST</dd>
        </div>
      )}
    </dl>
  );
}

/**
 * Pass 11, 2b.3: a works quotation's lines on its page. A rate changed from the list shows the
 * list rate struck through. Our cost and the margin show only when the API sent them (owner and
 * manager), and never on the print or the PDF.
 */
export function WorksLinesView({ quote }: { quote: QuoteDetail & { works: WorksTotals } }) {
  const lines: QuoteLine[] = quote.lines ?? [];
  return (
    <Card flush title="Work and rates" description={`${lines.length} ${lines.length === 1 ? 'line' : 'lines'}, priced as quoted.`}>
      <ol className="divide-y divide-slate-100" aria-label="Lines of work">
        {lines.map((l, i) => (
          <li key={l.lineNo} className="grid gap-1 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start sm:gap-4 md:px-5">
            <div className="min-w-0">
              <p className="text-label font-medium text-slate-500">
                <span className="mr-1.5 tabular-nums">{i + 1}.</span>
                {TRADE_LABEL[l.trade]}
                {l.optional && <span className="ml-2 rounded bg-amber-50 px-1.5 py-0.5 text-micro font-medium text-amber-800 ring-1 ring-amber-200">Optional, not in the total</span>}
              </p>
              <p className="text-sm font-medium text-slate-900 wrap-anywhere">{l.description}</p>
              {(l.measures ?? []).length > 0 && <LineRows line={l} />}
            </div>
            <div className="text-sm tabular-nums sm:text-right">
              <p className="text-slate-600">
                {Number(l.qty).toLocaleString('en-IN')} {TRADE_UNIT_LABEL[l.unit]} ×{' '}
                {l.listRatePaise != null && l.listRatePaise !== l.ratePaise && <span className="mr-1 text-label text-slate-400 line-through">{rupees(l.listRatePaise)}</span>}
                {rupees(l.ratePaise)}
              </p>
              <p className="font-semibold text-slate-900">{formatINR(l.amountPaise)}</p>
              <WorksLineMargin ratePaise={l.ratePaise} costRatePaise={l.costRatePaise} show />
            </div>
            <ListNowNote className="sm:col-span-2" line={l} rate={l.ratePaise} />
          </li>
        ))}
      </ol>
      <div className="border-t border-slate-200 px-4 py-3 md:px-5">
        <WorksTotalsList works={quote.works} gstBps={quote.gstBps} />
        {/* Review M-17: say where the list's GST differs from the one rate charged here. */}
        {worksGstMismatches(lines, quote.gstBps).length > 0 && (
          <ul aria-label="GST on the list" className="mt-2 space-y-0.5 text-label text-amber-800">
            {worksGstMismatches(lines, quote.gstBps).map((n) => <li key={n}>{n}</li>)}
            <li>One rate is charged on the total. CA to confirm.</li>
          </ul>
        )}
        <WorksMarginSummary lines={lines} show />
      </div>
    </Card>
  );
}

/** 1.3: "The list now says ₹30 (this quote ₹28)" and Use list rate. Nothing changes until it is pressed. */
export function ListNowNote({ line, rate, onUse, className }: { line: { listNow?: QuoteLine['listNow'] }; rate: number; onUse?: (ratePaise: number) => void; className?: string }) {
  const now = line.listNow;
  if (!now) return null;
  if (!now.active || now.sellRatePaise == null) {
    return <p className={cn('text-label text-amber-800', className)}>This line is no longer in use on the rate list. Its rate here stays as it is.</p>;
  }
  if (now.sellRatePaise === rate) return null;
  return (
    <p className={cn('flex flex-wrap items-center gap-2 text-label text-amber-800', className)}>
      <span>
        The list now says {rupees(now.sellRatePaise)} (this quote {rupees(rate)})
      </span>
      {onUse && (
        <Button variant="ghost" size="sm" className="text-blue-700" onClick={() => onUse(now.sellRatePaise!)}>
          Use list rate
        </Button>
      )}
    </p>
  );
}
