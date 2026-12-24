import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { MessageCircle, Printer } from 'lucide-react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DocLoadError } from '../../components/DocLoadError';
import { clipText, whatsappHref } from '../../components/share';
import { BackLink, Button, Callout, DocPageSkeleton, formatDate, LogoMark, PageHeader } from '../../components/ui';
import { HANDOVER_PATH } from './types';

/** The settings page is a plain string path to the router's types. */
const SETTINGS_PATH: string = '/settings';

export interface HandoverPackData {
  text: string;
  docNo: string;
  unit: string;
  projectName: string;
  handoverDate: string;
  dlpEndsOn: string;
  receivedBy: string;
  warranties: Array<{ item: string; vendorName: string | null; endsOn: string }>;
  /** Pass 10, 4.3: the papers filed with the handover, by name. */
  papers?: string[];
  company: { name: string; address: string; gstin: string | null };
  officeWhatsapp: string | null;
}

/**
 * Pass 9, 4.4 (research QA2): what the client keeps at handover: the certificate number, the DLP
 * end, each warranty and how to report a defect. A print, and the same text on WhatsApp (share.ts).
 * No rupee amount.
 */
export function HandoverPackPage({ id }: { id: string }) {
  const me = useMe().data;
  const q = useQuery({ queryKey: ['quality', 'handover-pack', id], queryFn: () => api<HandoverPackData>(`/api/handovers/${id}/pack-text`) });
  if (q.error) return <DocLoadError error={q.error} backTo={HANDOVER_PATH} backLabel="Handovers" />;
  if (!q.data) return <DocPageSkeleton />;
  const p = q.data;
  const share = () => window.open(whatsappHref(null, clipText(p.text)), '_blank', 'noopener');
  return (
    <div>
      <div className="print:hidden">
        <PageHeader
          eyebrow={<BackLink to={`/handover/${id}`}>{`Handover of ${p.unit}`}</BackLink>}
          title="Handover pack"
          description="For the client to keep: the certificate, the defect repair period, warranties and how to report a defect."
          actions={
            <>
              <Button variant="secondary" icon={Printer} onClick={() => window.print()}>
                Print
              </Button>
              <Button icon={MessageCircle} onClick={share}>
                Share on WhatsApp
              </Button>
            </>
          }
        />
        {!p.officeWhatsapp && (
          <Callout tone="warning" className="mb-5" title="Add the office WhatsApp number in Settings">
            Then the pack tells the client where to send a photo of a defect.{' '}
            {me?.role === 'owner' && (
              <Link to={SETTINGS_PATH} hash="office-whatsapp" className="font-medium underline">
                Open Settings
              </Link>
            )}
          </Callout>
        )}
      </div>
      <article aria-label="Handover pack" className="mx-auto max-w-2xl rounded-xl border border-slate-200 bg-white p-5 shadow-card print:max-w-none print:border-0 print:p-0 print:shadow-none md:p-8">
        <header className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
          <div>
            <p className="text-lg font-semibold text-slate-900">{p.company.name}</p>
            {p.company.address && <p className="text-label text-slate-500">{p.company.address}</p>}
          </div>
          <LogoMark className="size-9 shrink-0" />
        </header>
        <h1 className="mt-4 text-xl font-semibold text-slate-900">Handover pack</h1>
        <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
          <dt className="text-slate-500">Certificate</dt>
          <dd className="font-medium tabular-nums">{p.docNo}</dd>
          <dt className="text-slate-500">Home</dt>
          <dd>
            {p.unit}, {p.projectName}
          </dd>
          <dt className="text-slate-500">Handed over</dt>
          <dd>
            {formatDate(p.handoverDate)} to {p.receivedBy}
          </dd>
          <dt className="text-slate-500">Defects</dt>
          <dd className="font-medium">Defect repair period till {formatDate(p.dlpEndsOn)} (defects repaired free)</dd>
        </dl>
        {!!p.papers?.length && (
          <p className="mt-4 text-sm">
            <span className="font-semibold text-slate-900">Papers given: </span>
            {p.papers.join(', ')}
          </p>
        )}
        <h2 className="mt-5 text-sm font-semibold text-slate-900">Warranties</h2>
        {p.warranties.length === 0 ? (
          <p className="mt-1 text-sm text-slate-500">None on the register.</p>
        ) : (
          <ul className="mt-1.5 divide-y divide-slate-100 rounded-lg border border-slate-200">
            {p.warranties.map((w, i) => (
              <li key={i} className="flex flex-wrap justify-between gap-x-3 px-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="font-medium text-slate-900">{w.item}</span>
                  {w.vendorName && <span className="text-slate-500"> · {w.vendorName}</span>}
                </span>
                <span className="tabular-nums text-slate-700">until {formatDate(w.endsOn)}</span>
              </li>
            ))}
          </ul>
        )}
        {p.officeWhatsapp && <p className="mt-5 rounded-lg bg-slate-50 px-3 py-2.5 text-sm font-medium text-slate-900">To report a defect, WhatsApp {p.officeWhatsapp} with a photo.</p>}
      </article>
    </div>
  );
}
