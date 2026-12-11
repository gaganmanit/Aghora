import { formatINR, type DocTotals } from '@aghora/shared';

/** Invoice totals: taxable value, CGST + SGST or IGST, round off and the invoice total. */
export function InvoiceTotals({
  totals,
  interState,
  live = false,
}: {
  totals: Pick<DocTotals, 'taxablePaise' | 'cgstPaise' | 'sgstPaise' | 'igstPaise' | 'roundOffPaise' | 'totalPaise'>;
  interState: boolean;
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
    ['Invoice total', totals.totalPaise, true],
  ];
  return (
    <section aria-label="Invoice totals" aria-live={live ? 'polite' : undefined} className="rounded-lg bg-slate-100 p-3 md:ml-auto md:max-w-sm">
      <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 tabular-nums">
        {rows.map(([label, paise, strong]) => (
          <div key={label} className="contents">
            <dt className={strong ? 'font-bold' : ''}>{label}</dt>
            <dd className={`text-right ${strong ? 'font-bold' : ''}`}>{formatINR(paise)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
