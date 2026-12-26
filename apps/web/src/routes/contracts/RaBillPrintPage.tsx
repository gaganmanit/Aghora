import { amountInWords, formatINR, RA_DEDUCTION_LABEL, tdsSectionLabel } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { formatDate, LoadingState } from '../../components/ui';
import { bpsLabel, docSettings, useSettings } from '../../masterData';
import { stateLabel } from '../../states';
import { fmtQty } from './parts';
import { boxTitle, cell, ContractorBlock, FactsBox, head, num, PrintSheet, Signatures } from './print';
import { raKey, type RaDetail } from './types';

/** A4 running-account bill: the abstract of work billed with previous and cumulative quantities, and every deduction down to the net payable. */
export function RaBillPrintPage({ id }: { id: string }) {
  const q = useQuery({
    queryKey: raKey(id),
    queryFn: () => api<RaDetail>(`/api/ra-bills/${id}`),
  });
  const settingsQ = useSettings();
  const error = q.error ?? settingsQ.error;
  if (error) return <ErrorBanner error={error} />;
  if (!q.data || !settingsQ.data) return <LoadingState />;
  const ra = q.data;
  const s = docSettings(settingsQ.data);
  const watermark = ra.status === 'posted' ? null : ra.status === 'cancelled' ? 'CANCELLED' : 'DRAFT – not approved';
  const line = (label: string, value: string, opts: { strong?: boolean; minus?: boolean; muted?: boolean } = {}) => (
    <div className={`flex justify-between px-3 py-1.5 ${opts.strong ? 'font-semibold' : ''} ${opts.muted ? 'text-slate-600' : ''}`}>
      <dt>{label}</dt>
      <dd>{opts.minus ? `(−) ${value}` : value}</dd>
    </div>
  );

  return (
    <PrintSheet
      label="RA bill"
      title="Running Account Bill"
      subtitle={`RA bill no. ${ra.raSeq} on ${ra.woNo}`}
      back={`/ra-bills/${ra.id}`}
      backLabel="Back to the bill"
      hint={'A4 preview. Use Print and choose "Save as PDF" for the file or the contractor.'}
      watermark={watermark}
      settings={s}
    >
      <section className="mt-4 grid grid-cols-2 border border-slate-300 print:border-slate-500">
        <ContractorBlock heading="Contractor" c={ra.contractor} />
        <FactsBox
          rows={[
            ['Bill no.', <span className="font-semibold">{ra.docNo ?? `RA ${ra.raSeq} (${ra.status === 'draft' ? 'draft' : 'awaiting approval'})`}</span>],
            ['Bill date', formatDate(ra.billDate)],
            // Pass 11, 3.8: the bill date stays as printed; a later posting date is shown beside it.
            !!ra.postingDate && ra.postingDate !== ra.billDate && ['Posted on', `${formatDate(ra.postingDate)} (CA to confirm)`],
            !!ra.contractorBillNo && ["Contractor's bill", ra.contractorBillNo],
            ['Work order', `${ra.woNo} dated ${formatDate(ra.woDate)}`],
            ['Work', ra.woTitle],
            ['Site', `${ra.site.name}${ra.site.siteAddress ? `, ${ra.site.siteAddress}` : ''}`],
            ra.gstRegistered && ['Place of supply', stateLabel(ra.placeOfSupply)],
          ]}
        />
      </section>

      <table className="mt-4 w-full border-collapse">
        <thead>
          <tr>
            <th scope="col" className={`${head} w-8 text-center`} rowSpan={2}>
              #
            </th>
            <th scope="col" className={`${head} w-[30%] text-left`} rowSpan={2}>
              Item of work
            </th>
            <th scope="col" className={`${head} text-center`} colSpan={4}>
              Quantity
            </th>
            <th scope="col" className={`${head} text-right`} rowSpan={2}>
              Rate
            </th>
            <th scope="col" className={`${head} text-right`} rowSpan={2}>
              Amount (this bill)
            </th>
          </tr>
          <tr>
            <th scope="col" className={`${head} text-right`}>
              Contract
            </th>
            <th scope="col" className={`${head} text-right`}>
              Previous
            </th>
            <th scope="col" className={`${head} text-right`}>
              This bill
            </th>
            <th scope="col" className={`${head} text-right`}>
              Up to date
            </th>
          </tr>
        </thead>
        <tbody>
          {ra.lines.map((l) => (
            <tr key={l.woItemId}>
              <td className={`${cell} text-center text-slate-500`}>{l.lineNo}</td>
              <td className={cell}>
                {l.description}
                <span className="block text-[11px] text-slate-500">in {l.uom}</span>
              </td>
              <td className={num}>{fmtQty(l.contractQty)}</td>
              <td className={num}>{fmtQty(l.prevQty)}</td>
              <td className={`${num} font-semibold`}>{fmtQty(l.thisQty)}</td>
              <td className={num}>{fmtQty(l.cumulativeQty)}</td>
              <td className={num}>{formatINR(l.ratePaise)}</td>
              <td className={`${num} font-medium`}>{formatINR(l.taxablePaise)}</td>
            </tr>
          ))}
          <tr>
            <td colSpan={7} className={`${cell} text-right font-semibold`}>
              Gross value of work, this bill
            </td>
            <td className={`${num} font-bold`}>{formatINR(ra.grossPaise)}</td>
          </tr>
        </tbody>
      </table>
      <p className="mt-1.5 text-[11px] text-slate-500">
        Measured in {ra.measurements.map((m) => `${m.docNo} (${formatDate(m.mbDate)})`).join(', ')}. Gross billed before this bill: {formatINR(ra.previousGrossPaise)}; up to date:{' '}
        {formatINR(ra.cumulativeGrossPaise)}.
      </p>

      <div className="mt-4 flex items-start justify-between gap-6">
        <div className="min-w-0 flex-1 space-y-2 pt-1">
          <div className="rounded border border-slate-300 px-3 py-2 print:border-slate-500">
            <p className={boxTitle}>Net payable in words</p>
            <p className="mt-0.5 font-medium">{amountInWords(ra.netPayablePaise)}</p>
          </div>
          {ra.deductions.length > 0 && (
            <div className="rounded border border-slate-300 px-3 py-2 print:border-slate-500">
              <p className={boxTitle}>Other deductions</p>
              <ul className="mt-0.5 space-y-0.5">
                {ra.deductions.map((d) => (
                  <li key={d.lineNo} className="flex justify-between gap-3">
                    <span>
                      {RA_DEDUCTION_LABEL[d.kind]}: {d.reason}
                    </span>
                    <span className="shrink-0 tabular-nums">{formatINR(d.amountPaise)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {ra.notes && (
            <div className="rounded border border-slate-300 px-3 py-2 print:border-slate-500">
              <p className={boxTitle}>Note</p>
              <p className="mt-0.5 whitespace-pre-wrap">{ra.notes}</p>
            </div>
          )}
        </div>
        <section aria-label="Totals" className="w-80 shrink-0 rounded border border-slate-300 print:border-slate-500">
          <dl className="tabular-nums">
            {line('Gross value of work', formatINR(ra.grossPaise))}
            {ra.gstRegistered &&
              (ra.interState ? (
                line('IGST', formatINR(ra.igstPaise))
              ) : (
                <>
                  {line('CGST', formatINR(ra.cgstPaise))}
                  {line('SGST', formatINR(ra.sgstPaise))}
                </>
              ))}
            {ra.roundOffPaise !== 0 && line('Round off', formatINR(ra.roundOffPaise), { muted: true })}
            <div className="border-t border-slate-300">{line('Bill value', formatINR(ra.totalPaise), { strong: true })}</div>
            {line(`Retention @ ${bpsLabel(ra.retentionBps)}`, formatINR(ra.retentionPaise), { minus: true })}
            {ra.tdsSection && line(`TDS ${bpsLabel(ra.tdsBps)} under ${tdsSectionLabel(ra.tdsSection)}`, formatINR(ra.tdsPaise), { minus: true })}
            {ra.advanceRecoveryPaise > 0 &&
              line('Advance recovered', formatINR(ra.advanceRecoveryPaise), {
                minus: true,
              })}
            {ra.deductionsPaise > 0 &&
              line('Other deductions', formatINR(ra.deductionsPaise), {
                minus: true,
              })}
            <div className="flex justify-between border-t-2 border-slate-900 bg-slate-100 px-3 py-2 text-[14px] font-bold print:bg-slate-100">
              <dt>Net payable</dt>
              <dd>{formatINR(ra.netPayablePaise)}</dd>
            </div>
          </dl>
        </section>
      </div>

      <Signatures
        note="Certified that the work billed has been measured at site and verified in the measurement book, and that the quantities have not been billed before."
        names={['Contractor', 'Site engineer', 'Checked by', `For ${s.companyName}`]}
      />
    </PrintSheet>
  );
}
