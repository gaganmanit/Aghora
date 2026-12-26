import { proposalTerms, specification } from './proposal';
import { checkQuotationId, quotationDocumentContacts, quotationDocumentStatus } from './quotationDocument';
import { amountInWords, bpsPct, formatINR, QUOTE_TIERS, splitByStages, TIER_LABEL, TRADE_LABEL, TRADE_UNIT_LABEL, worksByTrade } from '@aghora/shared';
import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import { hashKey, useQuery } from '@tanstack/react-query';
import { Printer } from 'lucide-react';
import { api, ApiError } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Button, cn, formatDate, LoadingState, LogoMark } from '../../components/ui';
import { docSettings, useSettings } from '../../masterData';
import { todayIst } from '../../workflow';
import { QuotationPdfButton } from './pdf/QuotationPdfButton';
import { isWorksQuote, quotePrintKey, quotePrintPath, sqft, type QuoteDetail, type WorksTotals } from './types';

const cell = 'border border-slate-300 px-2.5 py-1.5 align-top print:border-slate-500';
const num = `${cell} text-right tabular-nums whitespace-nowrap`;
const head = 'border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-[11px] font-semibold tracking-wide text-slate-700 uppercase print:border-slate-500 print:bg-slate-100';
const page = 'relative bg-white px-[14mm] py-[12mm] print:px-0 print:py-0';
const rupees = (p: number) => formatINR(p).replace(/\.00$/, '');

/** Screen preview with a dedicated, paginated PDF download for sharing with the client. */
export function QuotationPrintPage({ id }: { id: string }) {
  return <PrintPreview key={id} id={id} />;
}

function previewBasis(quote: QuoteDetail, settings: Map<string, unknown> | undefined) {
  return hashKey([quote, quotationDocumentStatus(quote, todayIst()), quote.documentContacts ? null : docSettings(settings)]);
}

function PrintPreview({ id }: { id: string }) {
  const q = useQuery({
    queryKey: quotePrintKey(id), queryFn: async () => checkQuotationId(id, await api<QuoteDetail>(quotePrintPath(id))),
    retry: false, refetchOnWindowFocus: 'always',
  });
  const settingsQ = useSettings(!!q.data && !q.data.documentContacts);
  const mounted = useRef(false);
  const busy = useRef(false);
  const [checking, setChecking] = useState(false);
  const [review, setReview] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  const rendered = q.data && previewBasis(q.data, settingsQ.data);
  const latest = useRef(rendered);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useLayoutEffect(() => { latest.current = rendered; }, [rendered]);

  async function verify(print: boolean) {
    if (busy.current) return;
    busy.current = true;
    setChecking(true);
    try {
      const result = await q.refetch({ throwOnError: true });
      if (!mounted.current) return;
      const current = checkQuotationId(id, result.data);
      const company = current.documentContacts ? undefined : (await settingsQ.refetch({ throwOnError: true })).data;
      if (!mounted.current) return;
      if (!company && !current.documentContacts) throw new ApiError(0, 'PRINT_COMPANY', 'Could not confirm the company details.');
      setFailed(null);
      // A new status or price must be seen on screen before the print dialog opens.
      const changed = rendered !== previewBasis(current, company) || rendered !== latest.current;
      setReview(changed);
      if (print && !changed) window.print();
    } catch (error) {
      if (mounted.current) setFailed(error);
    } finally {
      busy.current = false;
      if (mounted.current) setChecking(false);
    }
  }

  const error = failed ?? q.error ?? (!q.data?.documentContacts && settingsQ.error);
  if (error) return (
    <div className="space-y-3 print:hidden">
      <BackLink to={`/quotations/${id}`}>Back to the quotation</BackLink>
      <ErrorBanner error={error} />
      <Button variant="secondary" loading={checking} onClick={() => void verify(false)}>Retry preview</Button>
    </div>
  );
  if (!q.data || (!q.data.documentContacts && !settingsQ.data)) return <LoadingState />;
  const quote = q.data;
  const { client, company: s } = quotationDocumentContacts(quote, docSettings(settingsQ.data));
  const status = quotationDocumentStatus(quote, todayIst());
  const watermark = status === 'DRAFT - NOT APPROVED' ? 'DRAFT – not approved' : status;
  const ref = quote.docNo ? `${quote.docNo}${quote.version > 1 ? ` (v${quote.version})` : ''}` : 'Draft';
  const specLabels = [...new Set(quote.tiers.flatMap((t) => t.specs.map((x) => x.label)))];
  const chosen = quote.acceptedTier;
  const splits = Object.fromEntries(quote.tiers.map((t) => [t.tier, splitByStages(t.taxablePaise, quote.stages)])) as Record<string, number[]>;

  return (
    <div className="space-y-5 print:space-y-0">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div>
          <BackLink to={`/quotations/${quote.id}`}>Back to the quotation</BackLink>
          <p className="mt-1 text-sm text-slate-500">Download the A4 proposal PDF to share with the client. The document includes all specifications and terms.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <QuotationPdfButton quote={quote} />
          <Button variant="secondary" icon={Printer} loading={checking} disabled={q.isFetching || (!quote.documentContacts && settingsQ.isFetching)} onClick={() => void verify(true)}>
            Print preview
          </Button>
        </div>
      </div>

      {review && <p role="status" className="rounded-lg bg-blue-50 px-4 py-3 text-sm text-blue-900 print:hidden">Quotation details changed. Review the updated preview, then choose Print preview again.</p>}

      {isWorksQuote(quote) ? (
        <WorksDocument quote={quote} works={quote.works} client={client} company={s} watermark={watermark} ref_={ref} />
      ) : (
      <article
        aria-label="Construction proposal"
        className="relative mx-auto max-w-[210mm] space-y-5 text-[12.5px] leading-snug text-slate-900 print:max-w-none print:space-y-0"
      >
        {/* ---- page 1: cover ---- */}
        <section aria-label="Cover" className={cn(page, 'flex min-h-[297mm] flex-col overflow-hidden rounded-sm shadow-pop ring-1 ring-slate-200 print:min-h-[270mm] print:rounded-none print:shadow-none print:ring-0 print:break-after-page')}>
          {watermark && <Watermark text={watermark} />}
          <header className="flex items-start justify-between gap-6">
            <div className="flex items-center gap-3">
              <LogoMark className="size-12 rounded-lg print:shadow-none" />
              <div>
                <p className="text-xl leading-tight font-bold tracking-tight">{s.companyName}</p>
                <p className="text-slate-600">Design and build, turnkey homes</p>
              </div>
            </div>
            <dl className="grid shrink-0 grid-cols-[max-content_auto] gap-x-3 gap-y-0.5 text-right">
              <dt className="text-slate-500">Ref.</dt>
              <dd className="font-semibold tabular-nums">{ref}</dd>
              <dt className="text-slate-500">Date</dt>
              <dd className="tabular-nums">{formatDate(quote.quoteDate)}</dd>
              <dt className="text-slate-500">Valid until</dt>
              <dd className="tabular-nums">{formatDate(quote.validUntil)}</dd>
            </dl>
          </header>

          <div className="mt-[34mm]">
            <p className="text-[12px] font-semibold tracking-[0.2em] text-blue-700 uppercase">Construction proposal</p>
            <h1 className="mt-3 text-[34px] leading-[1.1] font-bold tracking-tight text-slate-900">Your home, built three ways</h1>
            <p className="mt-4 max-w-[130mm] text-[14px] leading-relaxed text-slate-600">
              Prepared for <span className="font-semibold text-slate-900">{client.name}</span>
              {quote.siteLocation ? ` for the plot at ${quote.siteLocation}` : ''}. Each tier is priced on the same {sqft(quote.builtUpSqft)} built-up area, so you can
              compare what changes and what it costs.
            </p>
          </div>

          <div className="mt-10 grid grid-cols-3 gap-3">
            {quote.tiers.map((t) => (
              <div key={t.tier} className={cn('rounded-lg border p-4', chosen === t.tier || (!chosen && t.tier === 'smart') ? 'border-blue-600 ring-1 ring-blue-600' : 'border-slate-300')}>
                <p className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">{t.label}</p>
                <p className="mt-1 text-[22px] font-bold tracking-tight tabular-nums">{rupees(t.totalPaise)}</p>
                <p className="text-[11px] text-slate-500">incl. GST · {rupees(t.ratePaise)}/sq ft</p>
                {t.tagline && <p className="mt-2 text-[11.5px] text-slate-700">{t.tagline}</p>}
                {chosen === t.tier && <p className="mt-2 text-[11px] font-semibold text-blue-700">Selected</p>}
              </div>
            ))}
          </div>

          <dl className="mt-10 grid grid-cols-2 gap-x-8 gap-y-3 border-t border-slate-300 pt-5">
            <Item label="Client" value={client.name} sub={client.phone} />
            <Item label="Site" value={quote.siteLocation ?? client.location ?? '—'} sub={[quote.plotAreaSqft && `Plot ${sqft(quote.plotAreaSqft)}`, quote.plotDimensions, quote.facing && `${quote.facing} facing`].filter(Boolean).join(' · ')} />
            <Item label="Built-up area" value={sqft(quote.builtUpSqft)} sub={quote.floors.map((f) => `${f.name} ${Number(f.areaSqft).toLocaleString('en-IN')}`).join(' · ')} />
            <Item label="GST" value={`${bpsPct(quote.gstBps)} on the contract value`} sub="Shown separately on every bill" />
          </dl>

          <footer className="mt-auto flex items-end justify-between gap-6 border-t border-slate-300 pt-4 text-[11px] text-slate-500">
            <div>
              {s.companyAddress && <p className="whitespace-pre-line">{s.companyAddress}</p>}
              {s.companyGstin && <p>GSTIN: {s.companyGstin}</p>}
            </div>
            <p className="text-right">Page 1 of 3</p>
          </footer>
        </section>

        {/* ---- page 2: comparison and specifications ---- */}
        <section aria-label="Tier comparison" className={cn(page, 'overflow-hidden rounded-sm shadow-pop ring-1 ring-slate-200 print:rounded-none print:shadow-none print:ring-0 print:break-after-page')}>
          {watermark && <Watermark text={watermark} />}
          <PageHead title="Price comparison" ref_={ref} />
          <table className="mt-4 w-full border-collapse">
            <thead>
              <tr>
                <th scope="col" className={`${head} text-left`}></th>
                {QUOTE_TIERS.map((t) => (
                  <th key={t} scope="col" className={`${head} w-[24%] text-right`}>
                    {TIER_LABEL[t]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <Row label="Rate per sq ft" cells={quote.tiers.map((t) => rupees(t.ratePaise))} />
              <Row label={`Construction (${sqft(quote.builtUpSqft)})`} cells={quote.tiers.map((t) => formatINR(t.constructionPaise))} />
              {quote.extras.length > 0 && <Row label="Extras" cells={quote.tiers.map((t) => formatINR(t.extrasPaise))} />}
              <Row label="Contract value" strong cells={quote.tiers.map((t) => formatINR(t.taxablePaise))} />
              <Row label={`CGST ${bpsPct(quote.gstBps / 2)}`} cells={quote.tiers.map((t) => formatINR(t.cgstPaise))} />
              <Row label={`SGST ${bpsPct(quote.gstBps / 2)}`} cells={quote.tiers.map((t) => formatINR(t.sgstPaise))} />
              {quote.tiers.some((t) => t.roundOffPaise !== 0) && <Row label="Round off" cells={quote.tiers.map((t) => formatINR(t.roundOffPaise))} />}
              <tr className="bg-slate-100 print:bg-slate-100">
                <th scope="row" className={`${cell} text-left text-[13.5px] font-bold`}>
                  Total
                </th>
                {quote.tiers.map((t) => (
                  <td key={t.tier} className={`${num} text-[13.5px] font-bold`}>
                    {formatINR(t.totalPaise)}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>

          {quote.extras.length > 0 && (
            <>
              <h3 className="mt-5 text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Extras, in every tier</h3>
              <table className="mt-1.5 w-full border-collapse">
                <tbody>
                  {quote.extras.map((x, i) => (
                    <tr key={i}>
                      <td className={cell}>{x.description}</td>
                      <td className={num}>
                        {Number(x.qty).toLocaleString('en-IN')} {x.unit} × {formatINR(x.ratePaise)}
                      </td>
                      <td className={`${num} w-[24%] font-medium`}>{formatINR(x.amountPaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}

          <h2 className="mt-7 text-[15px] font-bold tracking-tight">Specifications</h2>
          <table className="mt-2 w-full border-collapse">
            <thead>
              <tr>
                <th scope="col" className={`${head} w-[19%] text-left`}>
                  Item
                </th>
                {QUOTE_TIERS.map((t) => (
                  <th key={t} scope="col" className={`${head} text-left`}>
                    {TIER_LABEL[t]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {specLabels.map((label) => (
                <tr key={label} className="break-inside-avoid">
                  <th scope="row" className={`${cell} text-left font-semibold`}>
                    {label}
                  </th>
                  {quote.tiers.map((t) => (
                    <td key={t.tier} className={`${cell} whitespace-pre-line text-[11.5px]`}>
                      {specification(t.specs, label)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <PageFoot n={2} />
        </section>

        {/* ---- page 3: stages and terms ---- */}
        <section aria-label="Payment stages and terms" className={cn(page, 'overflow-hidden rounded-sm shadow-pop ring-1 ring-slate-200 print:rounded-none print:shadow-none print:ring-0')}>
          {watermark && <Watermark text={watermark} />}
          <PageHead title="Payment stages" ref_={ref} />
          <p className="mt-1 text-slate-600">Billed as each stage is reached on site; GST is added to every stage bill.</p>
          <table className="mt-3 w-full border-collapse">
            <thead>
              <tr>
                <th scope="col" className={`${head} w-8 text-center`}>
                  #
                </th>
                <th scope="col" className={`${head} text-left`}>
                  Stage
                </th>
                <th scope="col" className={`${head} text-right`}>
                  Share
                </th>
                {quote.tiers.map((t) => (
                  <th key={t.tier} scope="col" className={cn(head, 'text-right', chosen === t.tier && 'text-blue-800')}>
                    {t.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {quote.stages.map((st, i) => (
                <tr key={i}>
                  <td className={`${cell} text-center text-slate-500`}>{i + 1}</td>
                  <td className={cell}>{st.name}</td>
                  <td className={num}>{bpsPct(st.bps)}</td>
                  {quote.tiers.map((t) => (
                    <td key={t.tier} className={num}>
                      {formatINR(splits[t.tier]![i]!)}
                    </td>
                  ))}
                </tr>
              ))}
              <tr className="bg-slate-100 font-semibold print:bg-slate-100">
                <td className={cell}></td>
                <td className={cell}>Contract value, before GST</td>
                <td className={num}>100%</td>
                {quote.tiers.map((t) => (
                  <td key={t.tier} className={num}>
                    {formatINR(t.taxablePaise)}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
          {chosen && (
            <p className="mt-2 rounded border border-slate-300 px-3 py-2 print:border-slate-500">
              <span className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Selected tier, in words · </span>
              {amountInWords(quote.tiers.find((t) => t.tier === chosen)!.totalPaise)} including GST
            </p>
          )}

          <h2 className="mt-7 text-[15px] font-bold tracking-tight">Terms</h2>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-[11.5px] text-slate-800">
            {proposalTerms(quote.terms).map((l, i) => (
                <li key={i}>{l}</li>
              ))}
          </ol>

          <div className="mt-12 grid grid-cols-2 gap-10 break-inside-avoid">
            <div>
              <p className="font-medium">For {s.companyName}</p>
              <p className="mt-14 border-t border-slate-900 pt-1 text-slate-700">Authorised signatory</p>
            </div>
            <div>
              <p className="font-medium">Accepted by the client</p>
              <p className="mt-14 border-t border-slate-900 pt-1 text-slate-700">
                {client.name} · tier chosen: {chosen ? TIER_LABEL[chosen] : '________'} · date: ________
              </p>
            </div>
          </div>
          <PageFoot n={3} />
        </section>
      </article>
      )}
    </div>
  );
}

/**
 * Pass 11, 2b.7: a works quotation as a priced bill of quantities, grouped by trade with
 * subtotals, then GST, the total, the payment stages and the terms. From the saved quotation
 * (?print=1 carries no cost); never our cost, the list rate or the margin.
 */
function WorksDocument({ quote, works, client, company: s, watermark, ref_ }: {
  quote: QuoteDetail; works: WorksTotals; client: { name: string; phone: string | null; location: string | null };
  company: { companyName: string; companyAddress: string; companyGstin: string | null }; watermark: string | null; ref_: string;
}) {
  // Pass 13, 2.1: optional lines print after the total, never in it.
  const lines = (quote.lines ?? []).filter((l) => !l.optional);
  const options = (quote.lines ?? []).filter((l) => l.optional);
  const groups = worksByTrade(lines);
  const split = splitByStages(works.taxablePaise, quote.stages);
  let n = 0;
  return (
    <article aria-label="Quotation for works" className="relative mx-auto max-w-[210mm] space-y-5 text-[12.5px] leading-snug text-slate-900 print:max-w-none print:space-y-0">
      <section aria-label="Bill of quantities" className={cn(page, 'overflow-hidden rounded-sm shadow-pop ring-1 ring-slate-200 print:rounded-none print:shadow-none print:ring-0 print:break-after-page')}>
        {watermark && <Watermark text={watermark} />}
        <header className="flex items-start justify-between gap-6">
          <div className="flex items-center gap-3">
            <LogoMark className="size-12 rounded-lg print:shadow-none" />
            <div>
              <p className="text-xl leading-tight font-bold tracking-tight">{s.companyName}</p>
              <p className="text-slate-600">Construction works</p>
            </div>
          </div>
          <dl className="grid shrink-0 grid-cols-[max-content_auto] gap-x-3 gap-y-0.5 text-right">
            <dt className="text-slate-500">Ref.</dt>
            <dd className="font-semibold tabular-nums">{ref_}</dd>
            <dt className="text-slate-500">Date</dt>
            <dd className="tabular-nums">{formatDate(quote.quoteDate)}</dd>
            <dt className="text-slate-500">Valid until</dt>
            <dd className="tabular-nums">{formatDate(quote.validUntil)}</dd>
          </dl>
        </header>
        <p className="mt-8 text-[12px] font-semibold tracking-[0.2em] text-blue-700 uppercase">Quotation for works</p>
        <h1 className="mt-2 text-[24px] leading-tight font-bold tracking-tight">Prepared for {client.name}</h1>
        <p className="mt-1 text-slate-600">
          {groups.map((g) => TRADE_LABEL[g.trade]).join(', ')}
          {quote.siteLocation ? ` at ${quote.siteLocation}` : ''}. Rates exclude GST; work is measured on site and billed at these rates.
        </p>
        <table className="mt-5 w-full border-collapse">
          <thead>
            <tr>
              <th scope="col" className={`${head} w-8 text-center`}>No.</th>
              <th scope="col" className={`${head} text-left`}>Work</th>
              <th scope="col" className={`${head} text-right`}>Quantity</th>
              <th scope="col" className={`${head} text-left`}>Unit</th>
              <th scope="col" className={`${head} text-right`}>Rate</th>
              <th scope="col" className={`${head} text-right`}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <Fragment key={g.trade}>
                <tr className="break-inside-avoid">
                  <th scope="rowgroup" colSpan={6} className={`${cell} bg-white text-left font-semibold text-blue-800`}>{TRADE_LABEL[g.trade]}</th>
                </tr>
                {g.lines.map((l) => (
                  <tr key={l.lineNo} className="break-inside-avoid">
                    <td className={`${cell} text-center text-slate-500`}>{++n}</td>
                    <td className={cell}>{l.description}</td>
                    <td className={num}>{Number(l.qty).toLocaleString('en-IN')}</td>
                    <td className={cell}>{TRADE_UNIT_LABEL[l.unit]}</td>
                    <td className={num}>{formatINR(l.ratePaise)}</td>
                    <td className={num}>{formatINR(l.amountPaise)}</td>
                  </tr>
                ))}
                <tr className="bg-slate-50 print:bg-slate-50">
                  <td colSpan={5} className={`${cell} text-right font-semibold`}>Subtotal, {TRADE_LABEL[g.trade]}</td>
                  <td className={`${num} font-semibold`}>{formatINR(g.subtotalPaise)}</td>
                </tr>
              </Fragment>
            ))}
            <tr><td colSpan={5} className={`${cell} text-right font-semibold`}>Total, before GST</td><td className={`${num} font-semibold`}>{formatINR(works.taxablePaise)}</td></tr>
            <tr><td colSpan={5} className={`${cell} text-right`}>CGST {bpsPct(quote.gstBps / 2)}</td><td className={num}>{formatINR(works.cgstPaise)}</td></tr>
            <tr><td colSpan={5} className={`${cell} text-right`}>SGST {bpsPct(quote.gstBps / 2)}</td><td className={num}>{formatINR(works.sgstPaise)}</td></tr>
            {works.roundOffPaise !== 0 && <tr><td colSpan={5} className={`${cell} text-right`}>Round off</td><td className={num}>{formatINR(works.roundOffPaise)}</td></tr>}
            <tr className="bg-slate-100 print:bg-slate-100">
              <th scope="row" colSpan={5} className={`${cell} text-right text-[13.5px] font-bold`}>Total, incl. GST</th>
              <td className={`${num} text-[13.5px] font-bold`}>{formatINR(works.totalPaise)}</td>
            </tr>
          </tbody>
        </table>
        <p className="mt-2 text-slate-600">{amountInWords(works.totalPaise)} including GST.</p>
        {options.length > 0 && (
          <section aria-label="Optional, not included unless you ask" className="mt-5 break-inside-avoid">
            <h3 className="text-[13px] font-semibold text-slate-900">Optional, not included unless you ask</h3>
            <p className="text-[11.5px] text-slate-600">These are not in the total above. Tell us which you want; GST is added on what you take.</p>
            <table className="mt-2 w-full border-collapse">
              <tbody>
                {options.map((l, i) => (
                  <tr key={l.lineNo} className="break-inside-avoid">
                    <td className={`${cell} w-8 text-center text-slate-500`}>O{i + 1}</td>
                    <td className={cell}>{TRADE_LABEL[l.trade]}: {l.description}</td>
                    <td className={num}>{Number(l.qty).toLocaleString('en-IN')}</td>
                    <td className={cell}>{TRADE_UNIT_LABEL[l.unit]}</td>
                    <td className={num}>{formatINR(l.ratePaise)}</td>
                    <td className={num}>{formatINR(l.amountPaise)}</td>
                  </tr>
                ))}
                <tr className="bg-amber-50 print:bg-amber-50">
                  <td colSpan={5} className={`${cell} text-right font-semibold`}>Optional, before GST</td>
                  <td className={`${num} font-semibold`}>{formatINR(options.reduce((s, l) => s + l.amountPaise, 0))}</td>
                </tr>
              </tbody>
            </table>
          </section>
        )}
        <dl className="mt-6 grid grid-cols-2 gap-x-8 gap-y-3 border-t border-slate-300 pt-4">
          <Item label="Client" value={client.name} sub={client.phone ?? undefined} />
          <Item label="Site" value={quote.siteLocation ?? client.location ?? '—'} />
        </dl>
        <p className="mt-6 text-right text-[11px] text-slate-500">Page 1 of 2</p>
      </section>

      <section aria-label="Payment stages and terms" className={cn(page, 'overflow-hidden rounded-sm shadow-pop ring-1 ring-slate-200 print:rounded-none print:shadow-none print:ring-0')}>
        {watermark && <Watermark text={watermark} />}
        <PageHead title="Payment stages" ref_={ref_} />
        <p className="mt-1 text-slate-600">Amounts are the total before GST; GST is added to every stage bill.</p>
        <table className="mt-3 w-full border-collapse">
          <thead>
            <tr>
              <th scope="col" className={`${head} w-8 text-center`}>#</th>
              <th scope="col" className={`${head} text-left`}>Stage</th>
              <th scope="col" className={`${head} text-right`}>Share</th>
              <th scope="col" className={`${head} text-right`}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {quote.stages.map((st, i) => (
              <tr key={i}>
                <td className={`${cell} text-center text-slate-500`}>{i + 1}</td>
                <td className={cell}>{st.name}</td>
                <td className={num}>{bpsPct(st.bps)}</td>
                <td className={num}>{formatINR(split[i]!)}</td>
              </tr>
            ))}
            <tr className="bg-slate-100 font-semibold print:bg-slate-100">
              <td className={cell}></td>
              <td className={cell}>Total, before GST</td>
              <td className={num}>100%</td>
              <td className={num}>{formatINR(works.taxablePaise)}</td>
            </tr>
          </tbody>
        </table>
        <h2 className="mt-7 text-[15px] font-bold tracking-tight">Terms</h2>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-[11.5px] text-slate-800">
          {proposalTerms(quote.terms, true).map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ol>
        <div className="mt-12 grid grid-cols-2 gap-10 break-inside-avoid">
          <div>
            <p className="font-medium">For {s.companyName}</p>
            <p className="mt-14 border-t border-slate-900 pt-1 text-slate-700">Authorised signatory</p>
          </div>
          <div>
            <p className="font-medium">Accepted by the client</p>
            <p className="mt-14 border-t border-slate-900 pt-1 text-slate-700">{client.name} · date: ________</p>
          </div>
        </div>
        <footer className="mt-8 flex items-end justify-between gap-6 border-t border-slate-300 pt-4 text-[11px] text-slate-500">
          <div>
            {s.companyAddress && <p className="whitespace-pre-line">{s.companyAddress}</p>}
            {s.companyGstin && <p>GSTIN: {s.companyGstin}</p>}
          </div>
          <p className="text-right">Page 2 of 2</p>
        </footer>
      </section>
    </article>
  );
}

function Watermark({ text }: { text: string }) {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden">
      <span className="-rotate-30 text-5xl font-bold whitespace-nowrap text-red-600/15">{text}</span>
    </div>
  );
}

function Item({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div>
      <dt className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">{label}</dt>
      <dd className="mt-0.5 text-[13.5px] font-semibold">{value}</dd>
      {sub && <dd className="text-slate-600">{sub}</dd>}
    </div>
  );
}

function PageHead({ title, ref_ }: { title: string; ref_: string }) {
  return (
    <header className="flex items-baseline justify-between gap-4 border-b-2 border-slate-900 pb-2">
      <h2 className="text-[17px] font-bold tracking-tight">{title}</h2>
      <p className="text-[11px] text-slate-500 tabular-nums">Proposal {ref_}</p>
    </header>
  );
}

function PageFoot({ n }: { n: number }) {
  return <p className="mt-8 text-right text-[11px] text-slate-500">Page {n} of 3</p>;
}

function Row({ label, cells, strong }: { label: string; cells: string[]; strong?: boolean }) {
  return (
    <tr>
      <th scope="row" className={cn(cell, 'text-left', strong ? 'font-semibold' : 'font-normal')}>
        {label}
      </th>
      {cells.map((c, i) => (
        <td key={i} className={cn(num, strong && 'font-semibold')}>
          {c}
        </td>
      ))}
    </tr>
  );
}
