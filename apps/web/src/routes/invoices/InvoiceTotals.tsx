import { amountInWords, formatINR, type DocTotals } from '@aghora/shared';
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
