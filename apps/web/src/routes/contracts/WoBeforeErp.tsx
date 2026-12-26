import { formatINR, TDS_SECTION_393_NOTE, tdsSectionLabel, WORK_BEFORE_ERP_NOTE } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { History } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Card, Dialog, Field, Input, LoadingState, Select, toast } from '../../components/ui';
import { finalAccountKey } from './WoFinalAccount';
import { qtyUnit } from './parts';
import { woKey, type WoDetail } from './types';

/** GET /api/work-orders/:id/before-erp (the office). */
export interface WorkBeforeErp {
  lines: Array<{ woItemId: string; lineNo: number; description: string; uom: string; qty: string; settledPaise: number; tdsPaise: number; statementDocumentId: string; statementTitle: string; note: string | null }>;
  settledPaise: number;
  tdsPaise: number;
  /** "Settled before the ERP: ₹x, TDS deducted then ₹y". */
  text: string;
  /** The order's TDS section with the section 393 note. */
  tdsLabel: string;
}

export const beforeErpKey = (id: string) => ['work-orders', id, 'before-erp'] as const;
const NONE: WorkBeforeErp = { lines: [], settledPaise: 0, tdsPaise: 0, text: '', tdsLabel: '' };

interface Draft {
  qty: string;
  settledPaise: number | null;
  tdsPaise: number | null;
}

/** Enter the work settled before the ERP: a quantity, what was paid and the TDS deducted then, per line. */
function BeforeErpDialog({ wo, done, onClose }: { wo: WoDetail; done: Set<string>; onClose: () => void }) {
  const qc = useQueryClient();
  const open = wo.items.filter((i) => !done.has(i.id));
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [statement, setStatement] = useState('');
  const docs = useQuery({
    queryKey: ['work-orders', wo.id, 'before-erp', 'statements', wo.projectId],
    queryFn: () => api<Array<{ id: string; title: string }>>(`/api/dms/documents?${new URLSearchParams({ projectId: wo.projectId })}`),
  });
  const lines = open
    .map((i) => ({ i, d: drafts[i.id] }))
    .filter(({ d }) => d && d.qty.trim() !== '')
    .map(({ i, d }) => ({ woItemId: i.id, qty: d!.qty.trim(), settledPaise: d!.settledPaise ?? 0, tdsPaise: d!.tdsPaise ?? 0 }));
  const save = useMutation({
    mutationFn: () => api<WorkBeforeErp>(`/api/work-orders/${wo.id}/before-erp`, { method: 'POST', body: { lines, statementDocumentId: statement } }),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: beforeErpKey(wo.id) }),
        qc.invalidateQueries({ queryKey: woKey(wo.id) }),
        qc.invalidateQueries({ queryKey: finalAccountKey(wo.id) }),
      ]);
      toast.success('Work before the ERP saved');
      onClose();
    },
  });
  const set = (id: string, patch: Partial<Draft>) => setDrafts((d) => ({ ...d, [id]: { qty: '', settledPaise: null, tdsPaise: null, ...d[id], ...patch } }));
  return (
    <Dialog
      title="Work settled before the ERP"
      size="lg"
      onClose={onClose}
      description="Work on this order that the contractor did and was paid for before the books started. It counts towards the order's quantity and is never billed. Each line once."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={lines.length === 0 || !statement} onClick={() => save.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {open.map((i) => (
          <fieldset key={i.id} className="rounded-lg border border-slate-200 p-3">
            <legend className="px-1 text-sm font-medium text-slate-900">
              {i.description} <span className="font-normal text-slate-500">· ordered {qtyUnit(i.qty, i.uom)}</span>
            </legend>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field compact label={`Quantity done (${i.uom})`}>
                <Input aria-label={`${i.description}: quantity done`} inputMode="decimal" value={drafts[i.id]?.qty ?? ''} onChange={(e) => set(i.id, { qty: e.target.value })} />
              </Field>
              <Field compact label="Paid for it">
                <MoneyInput aria-label={`${i.description}: paid for it`} align="right" value={drafts[i.id]?.settledPaise ?? null} onChange={(p) => set(i.id, { settledPaise: p != null && Number.isFinite(p) ? p : null })} />
              </Field>
              <Field compact label="TDS deducted then">
                <MoneyInput aria-label={`${i.description}: TDS deducted then`} align="right" value={drafts[i.id]?.tdsPaise ?? null} onChange={(p) => set(i.id, { tdsPaise: p != null && Number.isFinite(p) ? p : null })} />
              </Field>
            </div>
          </fieldset>
        ))}
        <Field label="Signed statement in Documents" hint="The contractor's signed statement of the work done and paid, filed on this site.">
          <Select value={statement} onChange={(e) => setStatement(e.target.value)}>
            <option value="">{docs.data?.length === 0 ? 'File the statement in Documents first' : 'Choose the statement'}</option>
            {(docs.data ?? []).map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </Select>
        </Field>
        <ErrorBanner error={save.error} />
      </div>
    </Dialog>
  );
}

/**
 * Pass 11, 3.4 (research C2): work on an issued order done and settled with the contractor before the
 * ERP, for the office. Each line shows the quantity, what was paid and the TDS deducted then, with
 * the order's TDS section and the section 393 note. Nothing posts for it.
 */
export function WoBeforeErp({ wo, canEnter }: { wo: WoDetail; canEnter: boolean }) {
  // Read only when the order has some (each item says how much); otherwise there is nothing to list.
  const any = wo.items.some((i) => Number(i.beforeErpQty ?? 0) > 0);
  const q = useQuery({ queryKey: beforeErpKey(wo.id), queryFn: () => api<WorkBeforeErp>(`/api/work-orders/${wo.id}/before-erp`), enabled: any });
  const [open, setOpen] = useState(false);
  const b = any ? q.data : NONE;
  const done = new Set((b?.lines ?? []).map((l) => l.woItemId));
  const more = canEnter && wo.items.some((i) => !done.has(i.id));
  if (b && b.lines.length === 0 && !more) return null;
  return (
    <Card
      title="Before the ERP"
      aria-label="Work settled before the ERP"
      actions={
        more && (
          <Button size="sm" variant="secondary" icon={History} onClick={() => setOpen(true)}>
            Enter work before the ERP
          </Button>
        )
      }
    >
      {q.error && <ErrorBanner error={q.error} />}
      {!b && !q.error && <LoadingState />}
      {b && b.lines.length === 0 && <p className="text-sm text-slate-500">Nothing entered. Use this only when the contractor started before the order was in the app.</p>}
      {b && b.lines.length > 0 && (
        <div className="space-y-3 text-sm">
          <ul className="divide-y divide-slate-100">
            {b.lines.map((l) => (
              <li key={l.woItemId} className="flex items-baseline justify-between gap-3 py-1.5">
                <span className="min-w-0">
                  <span className="font-medium text-slate-900">{l.description}</span>
                  <span className="block text-label text-slate-500">
                    {qtyUnit(l.qty, l.uom)} before the ERP · {l.statementTitle}
                  </span>
                </span>
                <span className="shrink-0 text-right tabular-nums">
                  {formatINR(l.settledPaise)}
                  <span className="block text-label text-slate-500">TDS {formatINR(l.tdsPaise)}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="font-medium text-slate-900">{b.text}</p>
          <p className="text-label text-slate-500">TDS: {wo.tdsSection ? tdsSectionLabel(wo.tdsSection) : `TDS (${TDS_SECTION_393_NOTE})`}</p>
          <p className="text-label text-slate-500">{WORK_BEFORE_ERP_NOTE}</p>
        </div>
      )}
      {open && <BeforeErpDialog wo={wo} done={done} onClose={() => setOpen(false)} />}
    </Card>
  );
}
