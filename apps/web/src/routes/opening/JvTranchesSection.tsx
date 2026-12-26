import { formatINR, PAID_BEFORE_ERP_NOTE } from '@aghora/shared';
import { useQueries, useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import { MoneyInput } from '../../components/MoneyInput';
import { Input, Select } from '../../components/ui';
import { JV_LIST_KEY, jvKey, type JvDetail, type JvRow } from '../jv/types';
import { RowsEditor } from './RowsEditor';
import type { RowDraft, SectionProps } from './types';

interface Ref {
  trancheId?: string;
  paidOn?: string;
  reference?: string;
  proofDocumentId?: string;
}
const refOf = (r: RowDraft): Ref => (r.ref ?? {}) as Ref;

/** The row's ref as the server takes it; the reference and the day also fill the row's number and date. */
function withRef(r: RowDraft, patch: Partial<Ref>): Partial<RowDraft> {
  const ref = { ...refOf(r), ...patch };
  return { ref: ref as Record<string, unknown>, docNo: ref.reference || null, docDate: ref.paidOn || null };
}

interface TrancheOption {
  id: string;
  label: string;
  projectId: string;
}

/** Every land payment of the JV agreements linked to a project, labelled with the agreement. */
function useTrancheOptions(): TrancheOption[] {
  const list = useQuery({ queryKey: JV_LIST_KEY, queryFn: () => api<JvRow[]>('/api/jv') });
  const linked = (list.data ?? []).filter((a) => a.projectId);
  const details = useQueries({ queries: linked.map((a) => ({ queryKey: jvKey(a.id), queryFn: () => api<JvDetail>(`/api/jv/${a.id}`) })) });
  return details.flatMap((d) =>
    d.data && d.data.projectId
      ? d.data.tranches.map((t) => ({ id: t.id, projectId: d.data!.projectId!, label: `${d.data!.code} · ${t.lineNo}. ${t.name} · ${formatINR(t.amountPaise)}` }))
      : [],
  );
}

function ProofPicker({ row, set, name }: { row: RowDraft; set: (p: Partial<RowDraft>) => void; name: string }) {
  const project = row.projectId;
  const docs = useQuery({
    queryKey: ['opening', 'project-proofs', project],
    enabled: !!project,
    queryFn: () => api<Array<{ id: string; title: string }>>(`/api/dms/documents?${new URLSearchParams({ projectId: project! })}`),
  });
  return (
    <Select aria-label={name} disabled={!project} value={refOf(row).proofDocumentId ?? ''} onChange={(e) => set(withRef(row, { proofDocumentId: e.target.value || undefined }))}>
      <option value="">{docs.data?.length === 0 ? 'File the proof in Documents first' : 'Choose the filed proof'}</option>
      {(docs.data ?? []).map((d) => (
        <option key={d.id} value={d.id}>
          {d.title}
        </option>
      ))}
    </Select>
  );
}

/**
 * Pass 11, 2.6: land payments (JV tranches) made before the ERP, one row each: the agreement and
 * its tranche, the day it was paid, the cheque or transfer reference, the amount and the proof filed
 * on the agreement's project. The amount posts to the refundable deposit or land advance ledger like
 * a payment made in the app; no bank line comes from it, as the money left the bank before the books.
 */
export function JvTranchesSection({ opening, rows, editable }: SectionProps) {
  const tranches = useTrancheOptions();
  return (
    <RowsEditor
      section="jv_tranches"
      opening={opening}
      rows={rows}
      editable={editable}
      noun="payment"
      blank={{ ref: {}, debitPaise: 0, creditPaise: 0 }}
      intro={
        <div className="space-y-1 text-sm text-slate-600">
          <p>
            One row for each land payment already made to the landowners before the books started. It counts as paid on the agreement, and its ticket closes. The money left the bank before the start date, so no bank line comes from it.
          </p>
          <p className="text-label text-slate-500">{PAID_BEFORE_ERP_NOTE}.</p>
        </div>
      }
      fields={[
        {
          label: 'Land payment',
          wide: true,
          cell: (r, set, name) => (
            <Select
              aria-label={name}
              value={refOf(r).trancheId ?? ''}
              onChange={(e) => {
                const t = tranches.find((x) => x.id === e.target.value);
                set({ partyId: null, projectId: t?.projectId ?? null, ...withRef(r, { trancheId: t?.id, proofDocumentId: undefined }) });
              }}
            >
              <option value="">Choose the agreement's land payment</option>
              {tranches.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </Select>
          ),
        },
        {
          label: 'Paid on',
          cell: (r, set, name) => <Input aria-label={name} type="date" max={opening.asOf} value={refOf(r).paidOn ?? ''} onChange={(e) => set(withRef(r, { paidOn: e.target.value || undefined }))} />,
        },
        {
          label: 'Cheque or transfer reference',
          cell: (r, set, name) => <Input aria-label={name} maxLength={40} value={refOf(r).reference ?? ''} onChange={(e) => set(withRef(r, { reference: e.target.value }))} />,
        },
        {
          label: 'Amount paid',
          cell: (r, set, name) => (
            <MoneyInput aria-label={name} align="right" value={r.debitPaise || null} onChange={(p) => set({ debitPaise: p != null && Number.isFinite(p) ? p : 0, creditPaise: 0 })} />
          ),
        },
        { label: 'Proof in Documents', wide: true, cell: (r, set, name) => <ProofPicker row={r} set={set} name={name} /> },
      ]}
    />
  );
}
