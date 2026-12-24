import { formatINR } from '@aghora/shared';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Callout, formatDate, LoadingState } from '../../components/ui';
import { docSettings, useSettings } from '../../masterData';
import { boxTitle, cell, FactsBox, head, num, PrintSheet, Signatures } from './print';
import { finalAccountRows, useFinalAccount } from './WoFinalAccount';

/**
 * Pass 10, 3.3 (research C1): the contractor's final account on A4, for both sides to sign: work
 * value, billed, TDS (with the section 393 note), paid, payable, retention held (its release
 * follows its own check), the advance given, recovered and outstanding, and open recoveries.
 */
export function WoFinalAccountPrintPage({ id }: { id: string }) {
  const q = useFinalAccount(id);
  const settings = useSettings();
  if (q.error || settings.error) return <ErrorBanner error={q.error ?? settings.error} />;
  if (!q.data || !settings.data) return <LoadingState />;
  const f = q.data;
  const s = docSettings(settings.data);
  return (
    <PrintSheet
      label="Final account"
      title="Final account"
      subtitle="Contractor's work order"
      back={`/work-orders/${f.id}`}
      backLabel="Back to the work order"
      hint="A4 preview. Print it for the contractor and Aghora to sign."
      watermark={null}
      settings={s}
    >
      <section className="mt-4 grid grid-cols-1 border border-slate-300 sm:grid-cols-2 print:grid-cols-2 print:border-slate-500">
        <div className="border-b border-slate-300 p-3 sm:border-r sm:border-b-0 print:border-r print:border-b-0 print:border-slate-500">
          <h2 className={boxTitle}>Contractor</h2>
          <p className="mt-1 text-[13.5px] font-semibold">{f.contractorName}</p>
          {f.contractorPan && <p>PAN: {f.contractorPan}</p>}
        </div>
        <FactsBox
          rows={[
            ['WO no.', <span className="font-semibold">{f.docNo ?? '—'}</span>],
            ['WO date', formatDate(f.woDate)],
            ['Site', `${f.projectCode} ${f.projectName}`],
            ['Work', f.title],
            ['As on', formatDate(f.asOf)],
          ]}
        />
      </section>

      <table aria-label="Final account figures" className="mt-4 w-full border-collapse">
        <thead>
          <tr>
            <th className={`${head} text-left`}>Item</th>
            <th className={`${head} text-right`}>Amount</th>
          </tr>
        </thead>
        <tbody>
          {finalAccountRows(f).map((r) => (
            <tr key={r.label} className={r.strong ? 'font-semibold' : undefined}>
              <td className={cell}>{r.label}</td>
              <td className={num}>{formatINR(r.paise)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-[11px] text-slate-600">TDS deducted: {f.tdsLabel}</p>
      <p className="mt-1 text-[11px] text-slate-600">{f.retentionNote}</p>
      {f.advanceNote && (
        <Callout tone="warning" className="mt-3">
          {f.advanceNote}
        </Callout>
      )}
      {f.openRecoveries.length > 0 && (
        <>
          <h2 className="mt-4 text-[13px] font-semibold">Recoveries open</h2>
          <ul className="mt-1 list-disc pl-5">
            {f.openRecoveries.map((r) => (
              <li key={r.id}>
                {r.description}
                {r.sourceNo ? ` (${r.sourceNo})` : ''}: {formatINR(r.amountPaise)}
              </li>
            ))}
          </ul>
        </>
      )}
      {f.openSnags.length > 0 && (
        <>
          <h2 className="mt-4 text-[13px] font-semibold">Snags open</h2>
          <ul className="mt-1 list-disc pl-5">
            {f.openSnags.map((x) => (
              <li key={x.id}>
                {x.docNo}: {x.unit}, {x.location}
              </li>
            ))}
          </ul>
        </>
      )}
      {f.materialOverNorm.length > 0 && (
        <>
          <h2 className="mt-4 text-[13px] font-semibold">Material over the norm</h2>
          <ul className="mt-1 list-disc pl-5">
            {f.materialOverNorm.map((m) => (
              <li key={m.itemId}>
                {m.itemName}: {Number(m.excessQty)} {m.uom} over ({formatINR(m.excessValuePaise)})
              </li>
            ))}
          </ul>
        </>
      )}
      <Signatures names={["Contractor's signature", `For ${s.companyName}`]} note="We agree the figures above as the final account of this work order." />
    </PrintSheet>
  );
}
