import { formatINR } from '@aghora/shared';
import { ErrorBanner } from '../../components/ErrorBanner';
import { formatDate, LoadingState } from '../../components/ui';
import { docSettings, useSettings } from '../../masterData';
import { cell, head, num, PrintSheet, Signatures } from '../contracts/print';
import { LABOUR_REGISTER_NOTE, useLabourRegister, type RegisterQuery } from './LabourRegister';

/**
 * Pass 10, 3.7 (research L1): the register of wages and attendance on A4, for the period and site
 * chosen on the register screen. A working register: which statutory registers apply is for the CA.
 */
export function LabourRegisterPrint(q: RegisterQuery) {
  const register = useLabourRegister(q);
  const settings = useSettings();
  if (register.error || settings.error) return <ErrorBanner error={register.error ?? settings.error} />;
  if (!register.data || !settings.data) return <LoadingState />;
  const r = register.data;
  const total = (pick: (x: (typeof r.rows)[number]) => number) => r.rows.reduce((s, x) => s + pick(x), 0);
  return (
    <PrintSheet
      label="Labour register"
      title="Labour register"
      subtitle={`${formatDate(r.from)} to ${formatDate(r.to)}`}
      back="/labour/register"
      backLabel="Back to the register"
      hint="A4 preview. Wages and attendance per labourer for the period."
      watermark={null}
      settings={docSettings(settings.data)}
    >
      <p className="mt-3 text-slate-700">{LABOUR_REGISTER_NOTE}</p>
      <table aria-label="Labour register" className="mt-3 w-full border-collapse text-[11.5px]">
        <thead>
          <tr>
            <th className={`${head} text-left`}>Labourer</th>
            <th className={`${head} text-left`}>Sites</th>
            <th className={`${head} text-right`}>Days</th>
            <th className={`${head} text-right`}>OT hrs</th>
            <th className={`${head} text-right`}>Earned</th>
            <th className={`${head} text-right`}>Advances</th>
            <th className={`${head} text-right`}>Kharchi</th>
            <th className={`${head} text-right`}>Paid</th>
            <th className={`${head} text-right`}>{`Balance on ${formatDate(r.to)}`}</th>
          </tr>
        </thead>
        <tbody>
          {r.rows.map((x) => (
            <tr key={x.partyId}>
              <td className={cell}>{x.name}</td>
              <td className={cell}>{x.sites.join(', ')}</td>
              <td className={num}>{x.days}</td>
              <td className={num}>{x.otHours}</td>
              <td className={num}>{formatINR(x.earnedPaise)}</td>
              <td className={num}>{formatINR(x.advancesPaise)}</td>
              <td className={num}>{formatINR(x.kharchiPaise)}</td>
              <td className={num}>{formatINR(x.paidPaise)}</td>
              <td className={num}>{formatINR(x.balancePaise)}</td>
            </tr>
          ))}
          {r.rows.length === 0 && (
            <tr>
              <td className={cell} colSpan={9}>No wages in this period.</td>
            </tr>
          )}
        </tbody>
        {r.rows.length > 0 && (
          <tfoot>
            <tr className="font-semibold">
              <td className={cell} colSpan={2}>Total</td>
              <td className={num}>{String(total((x) => Number(x.days)))}</td>
              <td className={num}>{String(total((x) => Number(x.otHours)))}</td>
              <td className={num}>{formatINR(total((x) => x.earnedPaise))}</td>
              <td className={num}>{formatINR(total((x) => x.advancesPaise))}</td>
              <td className={num}>{formatINR(total((x) => x.kharchiPaise))}</td>
              <td className={num}>{formatINR(total((x) => x.paidPaise))}</td>
              <td className={num}>{formatINR(total((x) => x.balancePaise))}</td>
            </tr>
          </tfoot>
        )}
      </table>
      <Signatures names={['Prepared by', 'Checked by']} />
    </PrintSheet>
  );
}
