import { formatINR } from '@aghora/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { MessageCircle, Printer } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import { langParam, ShareLangSwitch, type ShareLang } from '../../components/ShareLang';
import { BackLink, Button, formatDate, LoadingState, LogoMark } from '../../components/ui';
import { docSettings, useSettings } from '../../masterData';
import { whatsappHref } from '../../components/share';
import { wageSheetKey, type WageSheetDetail, type WageSheetLine } from './types';

const cell = 'border border-slate-300 px-2 py-2 align-middle print:border-slate-600';
const num = `${cell} text-right tabular-nums whitespace-nowrap`;
const head = 'border border-slate-300 bg-slate-100 px-2 py-1.5 text-[11px] font-semibold tracking-wide text-slate-700 uppercase print:border-slate-600';

/** One labourer's wage slip (their own figures only), opened in WhatsApp to their number. */
export function wageSlipHref(slip: { text: string; phone: string | null }): string {
  return whatsappHref(slip.phone, slip.text);
}

/**
 * Pass 8, 4.1 (research L1): the wage sheet as an A4 landscape register for the labourers to sign
 * or put their thumb on when the cash is handed out, with a WhatsApp slip per labourer. A working
 * register, not the statutory form: the labour consultant confirms the format.
 */
export function WageRegisterPrint({ id }: { id: string }) {
  const q = useQuery({ queryKey: wageSheetKey(id), queryFn: () => api<WageSheetDetail>(`/api/wage-sheets/${id}`) });
  const settingsQ = useSettings();
  // Pass 13, 1.7: each labourer's own language, or one language for the next slip only.
  const [lang, setLang] = useState<ShareLang | undefined>();
  const slip = useMutation({
    mutationFn: (partyId: string) => api<{ text: string; phone: string | null }>(`/api/wage-sheets/${id}/slip-text/${partyId}${langParam(lang)}`),
    onSuccess: (s) => {
      setLang(undefined);
      window.open(wageSlipHref(s), '_blank', 'noopener');
    },
  });
  if (q.error) return <DocLoadError error={q.error} backTo="/labour/wage-sheets" backLabel="All wage sheets" />;
  if (settingsQ.error) return <ErrorBanner error={settingsQ.error} />;
  if (!q.data || !settingsQ.data) return <LoadingState />;
  const s = q.data;
  const company = docSettings(settingsQ.data);
  const paid = s.lines.some((l) => l.netPaidPaise != null);
  const sum = (pick: (l: WageSheetLine) => number) => s.lines.reduce((t, l) => t + pick(l), 0);
  const money = (paise: number | null | undefined) => (paise == null ? '' : formatINR(paise));

  return (
    <div className="space-y-5 print:space-y-0">
      <style>{'@media print { @page { size: A4 landscape; margin: 10mm; } }'}</style>
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div>
          <BackLink to={`/labour/wage-sheets/${s.id}`}>Back to the wage sheet</BackLink>
          <p className="mt-1 text-sm text-slate-500">A4 landscape. Print it, hand out the cash, and have each labourer sign or put a thumb impression.</p>
        </div>
        <Button icon={Printer} onClick={() => window.print()}>
          Print register
        </Button>
      </div>
      {!paid && (
        <p className="recovery rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200 print:hidden">
          This sheet has no payment voucher yet, so the advance set off and net paid columns are blank. Press Pay on the sheet first to fill them.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600 print:hidden">
        <span>WhatsApp slips in</span>
        <ShareLangSwitch value={lang} onChange={setLang} own />
      </div>
      <ErrorBanner error={slip.error} />

      <article
        aria-label="Wage register to print"
        className="mx-auto max-w-[297mm] overflow-x-auto rounded-sm bg-white px-[10mm] py-[9mm] text-[12.5px] leading-snug text-slate-900 shadow-pop ring-1 ring-slate-200 print:max-w-none print:overflow-visible print:rounded-none print:p-0 print:shadow-none print:ring-0"
      >
        <header className="flex items-start justify-between gap-6 border-b-2 border-slate-900 pb-3">
          <div className="flex items-start gap-3">
            <LogoMark className="size-10 rounded-lg print:shadow-none" />
            <div>
              <h1 className="text-lg leading-tight font-bold tracking-tight">{company.companyName}</h1>
              <p className="mt-0.5 font-medium">
                {s.projectCode} {s.projectName}
              </p>
            </div>
          </div>
          <div className="shrink-0 text-right">
            <p className="text-base font-bold tracking-[0.08em] uppercase">Wage register</p>
            <p className="tabular-nums">
              {formatDate(s.fromDate)} to {formatDate(s.toDate)}
            </p>
            {s.docNo && <p className="tabular-nums text-slate-600">{s.docNo}</p>}
          </div>
        </header>

        <table aria-label="Wage register" className="mt-4 w-full border-collapse">
          <thead>
            <tr>
              <th className={head}>No.</th>
              <th className={`${head} text-left`}>Name</th>
              <th className={head}>Present</th>
              <th className={head}>Half</th>
              <th className={head}>OT hours</th>
              <th className={head}>Rate</th>
              <th className={head}>Wages</th>
              <th className={head}>Advance set off</th>
              <th className={head}>Net paid</th>
              <th className={`${head} w-[44mm]`}>Signature or thumb</th>
            </tr>
          </thead>
          <tbody>
            {s.lines.map((l, i) => (
              <tr key={l.lineNo} className="h-[13mm]">
                <td className={`${cell} text-center tabular-nums`}>{i + 1}</td>
                <td className={cell}>
                  <span className="font-medium">{l.partyName}</span>
                  <button
                    type="button"
                    className="ml-2 inline-flex items-center text-primary-700 hover:underline print:hidden"
                    aria-label={`Send slip to ${l.partyName} on WhatsApp`}
                    disabled={slip.isPending}
                    onClick={() => slip.mutate(l.partyId)}
                  >
                    <MessageCircle className="size-4" aria-hidden="true" />
                  </button>
                </td>
                <td className={num}>{l.presentDays}</td>
                <td className={num}>{l.halfDays}</td>
                <td className={num}>{l.otHours}</td>
                <td className={num}>{formatINR(l.dailyRatePaise)}</td>
                <td className={num}>{formatINR(l.amountPaise)}</td>
                <td className={num}>{money(l.setOffPaise)}</td>
                <td className={num}>{money(l.netPaidPaise)}</td>
                <td className={cell}></td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="font-semibold">
              <td className={cell} colSpan={2}>
                Total
              </td>
              <td className={num}>{sum((l) => l.presentDays)}</td>
              <td className={num}>{sum((l) => l.halfDays)}</td>
              <td className={num}></td>
              <td className={num}></td>
              <td className={num}>{formatINR(s.totalPaise)}</td>
              <td className={num}>{paid ? formatINR(sum((l) => l.setOffPaise ?? 0)) : ''}</td>
              <td className={num}>{paid ? formatINR(sum((l) => l.netPaidPaise ?? 0)) : ''}</td>
              <td className={cell}></td>
            </tr>
          </tfoot>
        </table>

        <footer className="mt-8 grid grid-cols-2 gap-10 text-[13px]">
          <p>Paid in cash on ____________________ by ______________________________</p>
          <p className="text-right">Checked by ______________________________</p>
        </footer>
        <p className="mt-4 text-[11px] text-slate-500">
          A working register of wages paid. The labour consultant confirms the format the state rules prescribe.
        </p>
      </article>
    </div>
  );
}
