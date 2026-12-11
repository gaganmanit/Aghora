import { formatINR, type DocTotals } from '@aghora/shared';
import { bpsLabel } from '../../masterData';

/** Bill totals: taxable, CGST + SGST or IGST, round off, total, TDS and the net payable. */
export function BillTotals({
  totals,
  interState,
  tdsSection,
  tdsBps,
  live = false,
}: {
  totals: Pick<DocTotals, 'taxablePaise' | 'cgstPaise' | 'sgstPaise' | 'igstPaise' | 'roundOffPaise' | 'totalPaise' | 'tdsPaise' | 'payablePaise'>;
  interState: boolean;
  tdsSection: string | null;
  tdsBps?: number;
  /** Updates as the form changes: announced politely to screen readers. */
  live?: boolean;
}) {
  const rows: Array<readonly [label: string, paise: number, strong?: boolean]> = [
    ['Taxable value', totals.taxablePaise],
    ...(interState
      ? ([['IGST', totals.igstPaise]] as const)
      : ([
          ['CGST', totals.cgstPaise],
          ['SGST', totals.sgstPaise],
        ] as const)),
    ['Round off', totals.roundOffPaise],
    ['Bill total', totals.totalPaise, true],
  ];
  if (tdsSection) rows.push([`TDS ${tdsSection}${tdsBps !== undefined ? ` @ ${bpsLabel(tdsBps)}` : ''}`, -totals.tdsPaise]);
  rows.push(['Payable to supplier', totals.payablePaise, true]);
  return (
    <section aria-label="Bill totals" aria-live={live ? 'polite' : undefined} className="rounded-lg bg-slate-100 p-3 md:ml-auto md:max-w-sm">
      <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 tabular-nums">
        {rows.map(([label, paise, strong]) => (
          <div key={label} className="contents">
            <dt className={strong ? 'font-bold' : ''}>{label}</dt>
            <dd className={`text-right ${strong ? 'font-bold' : ''}`}>{formatINR(paise)}</dd>
          </div>
        ))}
      </dl>
      {totals.payablePaise < 0 && <p className="mt-1 text-sm text-red-700">The TDS is more than the bill total.</p>}
    </section>
  );
}
