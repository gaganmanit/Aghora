import { formatINR } from '@aghora/shared';
import { Button, Callout } from '../../components/ui';
import type { PoDetail } from './types';

export interface EnteredOrder {
  vendor: string;
  site: string;
  poDate: string;
  expectedDate: string | null;
  terms: string | null;
  notes: string | null;
  lines: Array<{ description: string; qty: string; ratePaise: number | null; gstBps: string }>;
}
function Copy({ name, values }: { name: string; values: EnteredOrder }) {
  return <section aria-label={name} className="min-w-0 rounded-lg border border-slate-200 p-3">
    <h3 className="mb-3 font-semibold text-slate-900">{name}</h3>
    <dl className="space-y-2 text-sm">
      {([['Vendor', values.vendor], ['Site', values.site], ['Order date', values.poDate], ['Expected delivery', values.expectedDate], ['Terms', values.terms], ['Approver note', values.notes]] as const).map(([label, value]) => <div key={label}>
        <dt className="font-medium text-slate-700">{label}</dt><dd className="whitespace-pre-wrap break-words text-slate-600 [overflow-wrap:anywhere]">{value || 'Not set'}</dd>
      </div>)}
    </dl>
    <ol className="mt-3 space-y-2 border-t border-slate-200 pt-3 text-sm">
      {values.lines.map((line, index) => <li key={index} className="min-w-0 space-y-1">
        <p className="font-medium break-words text-slate-800 [overflow-wrap:anywhere]">{line.description || `Line ${index + 1}`}</p>
        <dl className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-1">
          <dt className="text-slate-500">Quantity</dt><dd className="break-words tabular-nums [overflow-wrap:anywhere]">{line.qty || 'Not set'}</dd>
          <dt className="text-slate-500">Rate</dt><dd className="break-words tabular-nums [overflow-wrap:anywhere]">{line.ratePaise == null || !Number.isFinite(line.ratePaise) ? 'Not set' : formatINR(line.ratePaise)}</dd>
          <dt className="text-slate-500">GST</dt><dd>{line.gstBps === '' ? 'Not set' : `${Number(line.gstBps) / 100}%`}</dd>
        </dl>
      </li>)}
    </ol>
  </section>;
}
export function PoDraftReview({ saved, entered, canAdopt, onAdopt }: { saved: PoDetail; entered: EnteredOrder; canAdopt: boolean; onAdopt: () => void }) {
  const values: EnteredOrder = {
    vendor: saved.vendorName, site: `${saved.projectCode} ${saved.projectName}`, poDate: saved.poDate,
    expectedDate: saved.expectedDate, terms: saved.terms, notes: saved.notes,
    lines: saved.lines.map(line => ({ description: line.description, qty: line.qty, ratePaise: line.ratePaise ?? null, gstBps: String(line.gstBps) })),
  };
  return <div className="space-y-3">
    {saved.status !== 'draft' && <Callout tone="warning" title="Order is no longer a draft">This order is {saved.status}. Your entered changes are kept for review.</Callout>}
    <div className="grid gap-3 md:grid-cols-2"><Copy name="Your entered order" values={entered} /><Copy name="Saved order" values={values} /></div>
    {canAdopt && <div className="space-y-2">
      <p className="text-sm text-slate-600">Using the saved order replaces your entries in this form. You can review it before saving.</p>
      <Button variant="secondary" onClick={onAdopt}>Use saved order</Button>
    </div>}
  </div>;
}
