import { amountInWords, CONTRACT_MODEL_LABEL, formatINR } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Callout, formatDate, LoadingState } from '../../components/ui';
import { bpsLabel, docSettings, useSettings } from '../../masterData';
import { fmtQty } from './parts';
import { boxTitle, cell, ContractorBlock, FactsBox, head, num, PrintSheet, Signatures } from './print';
import { woKey, type WoDetail } from './types';

/** A4 work order for the contractor to sign: scope at agreed rates, money terms and milestones. */
export function WoPrintPage({ id }: { id: string }) {
  const q = useQuery({
    queryKey: woKey(id),
    queryFn: () => api<WoDetail>(`/api/work-orders/${id}`),
  });
  const settingsQ = useSettings();
  const error = q.error ?? settingsQ.error;
  if (error) return <ErrorBanner error={error} />;
  if (!q.data || !settingsQ.data) return <LoadingState />;
  const wo = q.data;
  if (wo.valuePaise === undefined) return <Callout tone="info">This work order cannot be printed from your account.</Callout>;
  const s = docSettings(settingsQ.data);
  const watermark = wo.status === 'posted' ? (wo.workStatus === 'closed' ? 'CLOSED' : null) : wo.status === 'cancelled' ? 'CANCELLED' : 'DRAFT – not issued';
  const anyGst = wo.items.some((i) => (i.gstBps ?? 0) > 0);

  return (
    <PrintSheet
      label="Work order"
      title="Work Order"
      subtitle="Contractor's copy"
      back={`/work-orders/${wo.id}`}
      backLabel="Back to the work order"
      hint={'A4 preview. Use Print and choose "Save as PDF" to send it to the contractor.'}
      watermark={watermark}
      settings={s}
    >
      <section className="mt-4 grid grid-cols-2 border border-slate-300 print:border-slate-500">
        <ContractorBlock heading="To (contractor)" c={wo.contractor} />
        <FactsBox
          rows={[
            ['WO no.', <span className="font-semibold">{wo.docNo ?? '—'}</span>],
            ['WO date', formatDate(wo.woDate)],
            (!!wo.startDate || !!wo.endDate) && ['Period', `${wo.startDate ? formatDate(wo.startDate) : '—'} to ${wo.endDate ? formatDate(wo.endDate) : '—'}`],
            ['Site', `${wo.site.name}${wo.site.siteAddress ? `, ${wo.site.siteAddress}` : ''}`],
            ['Model', CONTRACT_MODEL_LABEL[wo.contractModel]],
            ['Work', wo.title],
          ]}
        />
      </section>

      {wo.scope && (
        <div className="mt-4 rounded border border-slate-300 px-3 py-2 print:border-slate-500">
          <p className={boxTitle}>Scope of work</p>
          <p className="mt-0.5 whitespace-pre-wrap">{wo.scope}</p>
        </div>
      )}

      <table className="mt-4 w-full border-collapse">
        <thead>
          <tr>
            <th scope="col" className={`${head} w-8 text-center`}>
              #
            </th>
            <th scope="col" className={`${head} w-[40%] text-left`}>
              Item of work
            </th>
            <th scope="col" className={`${head} text-center`}>
              SAC
            </th>
            <th scope="col" className={`${head} text-right`}>
              Qty
            </th>
            <th scope="col" className={`${head} text-right`}>
              Rate
            </th>
            {anyGst && (
              <th scope="col" className={`${head} text-right`}>
                GST
              </th>
            )}
            <th scope="col" className={`${head} text-right`}>
              Amount
            </th>
          </tr>
        </thead>
        <tbody>
          {wo.items.map((i) => (
            <tr key={i.id}>
              <td className={`${cell} text-center text-slate-500`}>{i.lineNo}</td>
              <td className={cell}>{i.description}</td>
              <td className={`${cell} text-center tabular-nums`}>{i.sac ?? ''}</td>
              <td className={num}>
                {fmtQty(i.qty)} {i.uom}
              </td>
              <td className={num}>
                {formatINR(i.ratePaise ?? 0)}
                <span className="block text-[11px] text-slate-500">per {i.uom}</span>
              </td>
              {anyGst && <td className={num}>{bpsLabel(i.gstBps ?? 0)}</td>}
              <td className={`${num} font-medium`}>{formatINR(i.amountPaise ?? 0)}</td>
            </tr>
          ))}
          <tr>
            <td colSpan={anyGst ? 6 : 5} className={`${cell} text-right font-semibold`}>
              Contract value (before GST)
            </td>
            <td className={`${num} font-bold`}>{formatINR(wo.valuePaise)}</td>
          </tr>
        </tbody>
      </table>
      <p className="mt-1.5 text-[11px] text-slate-500">
        Quantities are estimates. Payment is on quantities measured at site and verified in the measurement book, at the rates above.{' '}
        {anyGst ? 'GST is extra at the rate shown where the contractor is registered.' : ''}
      </p>

      <div className={wo.milestones.length > 0 ? 'mt-4 grid grid-cols-2 gap-4' : 'mt-4'}>
        <div className="rounded border border-slate-300 px-3 py-2 print:border-slate-500">
          <p className={boxTitle}>Payment terms</p>
          <ul className="mt-1 space-y-0.5">
            <li>Running account bills on verified measurements.</li>
            <li>Retention: {bpsLabel(wo.retentionBps ?? 0)} of each bill, released after the defect liability period.</li>
            {(wo.advancePaise ?? 0) > 0 && (
              <li>
                Mobilisation advance: {formatINR(wo.advancePaise!)}, recovered at {bpsLabel(wo.advanceRecoveryBps ?? 0)} of each bill.
              </li>
            )}
            <li>Income tax: {wo.tdsSection ? `TDS under section ${wo.tdsSection} is deducted from each bill.` : 'no TDS.'}</li>
          </ul>
          <p className="mt-2 text-[11px] text-slate-500">Contract value in words: {amountInWords(wo.valuePaise)}</p>
        </div>
        {wo.milestones.length > 0 ? (
          <div className="rounded border border-slate-300 px-3 py-2 print:border-slate-500">
            <p className={boxTitle}>Milestones</p>
            <ol className="mt-1 space-y-0.5">
              {wo.milestones.map((m) => (
                <li key={m.id} className="flex justify-between gap-3">
                  <span>
                    {m.lineNo}. {m.name}
                    {m.shareBps != null ? ` (${bpsLabel(m.shareBps)})` : ''}
                  </span>
                  <span className="shrink-0 tabular-nums">{m.dueDate ? formatDate(m.dueDate) : ''}</span>
                </li>
              ))}
            </ol>
          </div>
        ) : null}
      </div>

      {wo.terms && (
        <div className="mt-4 rounded border border-slate-300 px-3 py-2 print:border-slate-500">
          <p className={boxTitle}>Terms and conditions</p>
          <p className="mt-0.5 whitespace-pre-wrap">{wo.terms}</p>
        </div>
      )}

      <Signatures
        note="The contractor accepts this order, its rates and terms by signing below. Please quote the WO number on every running bill."
        names={['Contractor (accepted)', `For ${s.companyName}`]}
      />
    </PrintSheet>
  );
}
