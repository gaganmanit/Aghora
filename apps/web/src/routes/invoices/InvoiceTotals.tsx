import { amountInWords, formatINR, taxSummary, type DocTotals } from '@aghora/shared';
import { TotalsPanel, type TotalsRow } from '../../components/ui';

/** Invoice totals: taxable value, CGST + SGST or IGST, round off and the invoice total (emphasised), in words underneath. */
export function InvoiceTotals({
  totals,
  interState,
  live = false,
  className,
}: {
  totals: Pick<DocTotals, 'taxablePaise' | 'cgstPaise' | 'sgstPaise' | 'igstPaise' | 'roundOffPaise' | 'totalPaise'>;
  interState: boolean;
  live?: boolean;
  className?: string;
}) {
  const rows: TotalsRow[] = [
    { label: 'Taxable value', value: formatINR(totals.taxablePaise) },
    ...(interState
      ? [{ label: 'IGST', value: formatINR(totals.igstPaise) }]
      : [
          { label: 'CGST', value: formatINR(totals.cgstPaise) },
          { label: 'SGST', value: formatINR(totals.sgstPaise) },
        ]),
    { label: 'Round off', value: formatINR(totals.roundOffPaise), muted: true },
    { label: 'Invoice total', value: formatINR(totals.totalPaise), emphasis: true },
  ];
  return (
    <TotalsPanel
      label="Invoice totals"
      live={live}
      rows={rows}
      className={className}
      footer={totals.totalPaise > 0 ? <span className="italic">{amountInWords(totals.totalPaise)}</span> : undefined}
    />
  );
}

type TaxLine = { sac: string; gstBps: number; taxablePaise?: number; cgstPaise?: number; sgstPaise?: number; igstPaise?: number };

/**
 * Pass 12, 2.3: the invoice's tax by SAC and rate, for the print. Shown only when the invoice has
 * more than one SAC or rate; one row would repeat the totals.
 */
export function TaxSummaryTable({ lines, interState, cellClass, numClass, headClass }: { lines: TaxLine[]; interState: boolean; cellClass: string; numClass: string; headClass: string }) {
  const rows = taxSummary(lines.map((l) => ({ sac: l.sac, gstBps: l.gstBps, taxablePaise: l.taxablePaise ?? 0, cgstPaise: l.cgstPaise ?? 0, sgstPaise: l.sgstPaise ?? 0, igstPaise: l.igstPaise ?? 0 })));
  if (rows.length < 2) return null;
  return (
    <table aria-label="Tax summary by SAC and rate" className="mt-3 w-full border-collapse break-inside-avoid">
      <caption className="pb-1 text-left text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Tax summary by SAC and rate</caption>
      <thead>
        <tr>
          <th scope="col" className={`${headClass} text-center`}>SAC</th>
          <th scope="col" className={`${headClass} text-right`}>Rate</th>
          <th scope="col" className={`${headClass} text-right`}>Taxable</th>
          {interState ? (
            <th scope="col" className={`${headClass} text-right`}>IGST</th>
          ) : (
            <>
              <th scope="col" className={`${headClass} text-right`}>CGST</th>
              <th scope="col" className={`${headClass} text-right`}>SGST</th>
            </>
          )}
          <th scope="col" className={`${headClass} text-right`}>Total</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={`${r.sac}-${r.gstBps}`}>
            <td className={`${cellClass} text-center tabular-nums`}>{r.sac}</td>
            <td className={numClass}>{`${r.gstBps / 100}%`}</td>
            <td className={numClass}>{formatINR(r.taxablePaise)}</td>
            {interState ? (
              <td className={numClass}>{formatINR(r.igstPaise)}</td>
            ) : (
              <>
                <td className={numClass}>{formatINR(r.cgstPaise)}</td>
                <td className={numClass}>{formatINR(r.sgstPaise)}</td>
              </>
            )}
            <td className={`${numClass} font-medium`}>{formatINR(r.totalPaise)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
