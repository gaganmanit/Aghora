import { OPENING_DUE, OPENING_DUE_KINDS, type OpeningDueKind } from '@aghora/shared';
import { MoneyInput } from '../../components/MoneyInput';
import { Input, Select } from '../../components/ui';
import { projectLabel, useParties, useProjects } from '../../masterData';
import { RowsEditor } from './RowsEditor';
import type { RowDraft, SectionProps } from './types';

const PARTY_TYPES: Record<OpeningDueKind, readonly string[]> = {
  bill: ['vendor', 'contractor'],
  invoice: ['client'],
  advance_paid: ['vendor', 'contractor'],
  advance_received: ['client'],
  wages_due: ['labour'],
  labour_advance: ['labour'],
  retention_held: ['contractor'],
};

const kindOf = (r: RowDraft): OpeningDueKind => (OPENING_DUE_KINDS as readonly string[]).includes(String(r.ref?.kind)) ? (r.ref!.kind as OpeningDueKind) : 'bill';
const amountOf = (r: RowDraft) => (r.debitPaise ?? 0) + (r.creditPaise ?? 0);
/** The amount on the side the kind of due posts on. */
const onSide = (kind: OpeningDueKind, paise: number): Partial<RowDraft> =>
  OPENING_DUE[kind].side === 'debit' ? { debitPaise: paise, creditPaise: 0 } : { creditPaise: paise, debitPaise: 0 };

/**
 * Pass 11, 1.1: old dues, one row per bill, invoice or advance still open on the start date. An old
 * bill or invoice keeps its own number and date, so it is listed and aged from that date. It claims
 * no input tax and adds nothing to GSTR-1.
 */
export function PartyDuesSection({ opening, rows, editable }: SectionProps) {
  const parties = useParties().data ?? [];
  const projects = (useProjects().data ?? []).filter((p) => p.status === 'active');
  return (
    <RowsEditor
      section="party_dues"
      opening={opening}
      rows={rows}
      editable={editable}
      noun="due"
      blank={{ ref: { kind: 'bill' }, debitPaise: 0, creditPaise: 0 }}
      intro={<p className="text-sm text-slate-600">One row for each bill, invoice or advance still open on the start date. Give an old bill its own number and date: it is listed in Bills to pay and aged from that date. Payments settle the oldest bill first. Retention we hold needs its site, so it can be released from the contractor's page.</p>}
      fields={[
        {
          label: 'Kind',
          cell: (r, set, name) => (
            <Select aria-label={name} value={kindOf(r)} onChange={(e) => {
              const kind = e.target.value as OpeningDueKind;
              const keepDoc = kind === 'bill' || kind === 'invoice';
              set({ ref: { kind }, ...onSide(kind, amountOf(r)), partyId: null, ...(keepDoc ? {} : { docNo: null, docDate: null }) });
            }}>
              {OPENING_DUE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {OPENING_DUE[k].label}
                </option>
              ))}
            </Select>
          ),
        },
        {
          label: 'Party',
          cell: (r, set, name) => (
            <Select aria-label={name} value={r.partyId ?? ''} onChange={(e) => set({ partyId: e.target.value || null })}>
              <option value="">Choose the {OPENING_DUE[kindOf(r)].parties}</option>
              {parties
                .filter((p) => PARTY_TYPES[kindOf(r)].includes(p.type) && (p.active || p.id === r.partyId))
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </Select>
          ),
        },
        {
          label: 'Bill or invoice no.',
          cell: (r, set, name) => (
            <Input aria-label={name} maxLength={40} disabled={kindOf(r) !== 'bill' && kindOf(r) !== 'invoice'} value={r.docNo ?? ''} onChange={(e) => set({ docNo: e.target.value })} />
          ),
        },
        {
          label: 'Its date',
          cell: (r, set, name) => (
            <Input aria-label={name} type="date" max={opening.asOf} disabled={kindOf(r) !== 'bill' && kindOf(r) !== 'invoice'} value={r.docDate ?? ''} onChange={(e) => set({ docDate: e.target.value || null })} />
          ),
        },
        {
          label: 'Project',
          cell: (r, set, name) => (
            <Select aria-label={name} value={r.projectId ?? ''} onChange={(e) => set({ projectId: e.target.value || null })}>
              <option value="">{kindOf(r) === 'retention_held' ? 'Choose the site' : 'No project'}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {projectLabel(p)}
                </option>
              ))}
            </Select>
          ),
        },
        {
          label: 'Amount still open',
          cell: (r, set, name) => (
            <MoneyInput aria-label={name} align="right" value={amountOf(r) || null} onChange={(p) => set(onSide(kindOf(r), p != null && Number.isFinite(p) ? p : 0))} />
          ),
        },
      ]}
    />
  );
}
