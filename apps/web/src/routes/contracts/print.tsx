import { Printer } from 'lucide-react';
import type { ReactNode } from 'react';
import { BackLink, Button, LogoMark } from '../../components/ui';
import type { docSettings } from '../../masterData';
import { stateLabel } from '../../states';

/** Table cell classes shared by the contract documents (same print style as the purchase order). */
export const cell = 'border border-slate-300 px-2.5 py-1.5 align-top print:border-slate-500';
export const num = `${cell} text-right tabular-nums whitespace-nowrap`;
export const head = 'border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-[11px] font-semibold tracking-wide text-slate-700 uppercase print:border-slate-500 print:bg-slate-100';
export const boxTitle = 'text-[11px] font-semibold tracking-wide text-slate-500 uppercase';

type Settings = ReturnType<typeof docSettings>;

/** An A4 page with the toolbar above it (hidden in print), the firm's letterhead and an optional watermark. */
export function PrintSheet({
  label,
  title,
  subtitle,
  back,
  backLabel,
  hint,
  watermark,
  settings: s,
  onPrint,
  printing,
  printDisabled,
  actions,
  children,
}: {
  label: string;
  title: string;
  subtitle: string;
  back: string;
  backLabel: string;
  hint: string;
  watermark: string | null;
  settings: Settings;
  /** Optional freshness check for callers that verify their current document before printing. */
  onPrint?: () => void;
  printing?: boolean;
  printDisabled?: boolean;
  /** Buttons beside Print (Pass 9, 3.3: send to the contractor). */
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="space-y-5 print:space-y-0">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div>
          <BackLink to={back}>{backLabel}</BackLink>
          <p className="mt-1 text-sm text-slate-500">{hint}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {actions}
          <Button icon={Printer} onClick={onPrint ?? (() => window.print())} loading={printing} disabled={printDisabled}>
            Print
          </Button>
        </div>
      </div>
      <article
        aria-label={label}
        className="relative mx-auto max-w-[210mm] overflow-hidden rounded-sm bg-white px-[12mm] py-[11mm] text-[12.5px] leading-snug text-slate-900 shadow-pop ring-1 ring-slate-200 print:max-w-none print:rounded-none print:p-0 print:shadow-none print:ring-0"
      >
        {watermark && (
          <div aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden">
            <span className="-rotate-30 text-5xl font-bold whitespace-nowrap text-red-600/15">{watermark}</span>
          </div>
        )}
        <header className="flex items-start justify-between gap-6 border-b-2 border-slate-900 pb-4">
          <div className="flex items-start gap-3">
            <LogoMark className="size-11 rounded-lg print:shadow-none" />
            <div>
              <h1 className="text-xl leading-tight font-bold tracking-tight">{s.companyName}</h1>
              {s.companyAddress && <p className="mt-0.5 whitespace-pre-line text-slate-700">{s.companyAddress}</p>}
              <p className="mt-1 font-medium">GSTIN: {s.companyGstin ?? 'Not registered'}</p>
              <p className="text-slate-700">State: {stateLabel(s.companyState)}</p>
            </div>
          </div>
          <div className="shrink-0 text-right">
            <p className="text-lg font-bold tracking-[0.12em] uppercase">{title}</p>
            <p className="text-[11px] text-slate-500">{subtitle}</p>
            {watermark && <p className="mt-1 font-bold text-red-700">{watermark}</p>}
          </div>
        </header>
        {children}
      </article>
    </div>
  );
}

/** The contractor's block on a contract document. */
export function ContractorBlock({
  heading,
  c,
}: {
  heading: string;
  c: {
    name: string;
    gstin: string | null;
    pan: string | null;
    stateCode: string | null;
    phone: string | null;
    address: string | null;
  };
}) {
  return (
    <div className="border-r border-slate-300 p-3 print:border-slate-500">
      <h2 className={boxTitle}>{heading}</h2>
      <p className="mt-1 text-[13.5px] font-semibold">{c.name}</p>
      {c.address && <p className="whitespace-pre-wrap text-slate-700">{c.address}</p>}
      <p className="mt-1">GSTIN: {c.gstin ?? 'Unregistered'}</p>
      {c.pan && <p>PAN: {c.pan}</p>}
      {c.stateCode && <p>State: {stateLabel(c.stateCode)}</p>}
      {c.phone && <p>Phone: {c.phone}</p>}
    </div>
  );
}

/** Label/value pairs in the top-right box of a contract document. */
export function FactsBox({ rows }: { rows: Array<[string, ReactNode] | false | null | undefined> }) {
  return (
    <dl className="grid grid-cols-[max-content_1fr] content-start gap-x-4 gap-y-1 p-3">
      {rows
        .filter((r): r is [string, ReactNode] => !!r)
        .map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-slate-500">{k}</dt>
            <dd className="tabular-nums">{v}</dd>
          </div>
        ))}
    </dl>
  );
}

/** Signature boxes along the foot of the page. */
export function Signatures({ names, note }: { names: string[]; note?: ReactNode }) {
  return (
    <footer className="mt-12 break-inside-avoid">
      {note && <p className="mb-10 text-[11px] text-slate-500">{note}</p>}
      <div className="flex items-end justify-between gap-6">
        {names.map((n) => (
          <p key={n} className="min-w-36 border-t border-slate-900 px-4 pt-1 text-center text-slate-700">
            {n}
          </p>
        ))}
      </div>
    </footer>
  );
}
