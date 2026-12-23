import { amountInWords, formatINR, TDS_SECTION_LABEL, tdsSectionLabel, type DocTotals } from '@aghora/shared';
import { TotalsPanel, type TotalsRow } from '../../components/ui';
import { bpsLabel } from '../../masterData';

/** Bill totals: taxable, CGST + SGST or IGST, round off, total, TDS and the net payable (emphasised), in words underneath. */
export function BillTotals({
  totals,
  interState,
  tdsSection,
  tdsBps,
  noteShown = false,
  live = false,
  className,
}: {
  totals: Pick<DocTotals, 'taxablePaise' | 'cgstPaise' | 'sgstPaise' | 'igstPaise' | 'roundOffPaise' | 'totalPaise' | 'tdsPaise' | 'payablePaise'>;
  interState: boolean;
  tdsSection: string | null;
  tdsBps?: number;
  /** The page already shows the section 393 note (review M-6): the section's name alone. */
  noteShown?: boolean;
  /** Updates as the form changes: announced politely to screen readers. */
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
    { label: 'Bill total', value: formatINR(totals.totalPaise), strong: true, rule: true },
  ];
  // Review M-6: the section with the section 393 note, unless the page shows the note already.
  const section = (s: string) => (noteShown ? ((TDS_SECTION_LABEL as Record<string, string>)[s] ?? s) : tdsSectionLabel(s));
  if (tdsSection) rows.push({ label: `TDS ${section(tdsSection)}${tdsBps !== undefined ? ` @ ${bpsLabel(tdsBps)}` : ''}`, value: formatINR(-totals.tdsPaise), negative: true });
  rows.push({ label: 'Payable to supplier', value: formatINR(totals.payablePaise), emphasis: true });
  return (
    <TotalsPanel
      label="Bill totals"
      live={live}
      rows={rows}
      className={className}
      footer={
        totals.payablePaise < 0 ? (
          <span className="font-medium text-red-700">The TDS is more than the bill total.</span>
        ) : totals.totalPaise > 0 ? (
          <span className="italic">{amountInWords(totals.totalPaise)}</span>
        ) : undefined
      }
    />
  );
}
