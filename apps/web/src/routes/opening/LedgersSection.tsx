import { OPENING_ITC_NOTE } from '@aghora/shared';
import { Select } from '../../components/ui';
import { accountLabel, projectLabel, useAccounts, useProjects } from '../../masterData';
import { amountFields, RowsEditor } from './RowsEditor';
import type { SectionProps } from './types';

/** Ledgers another section of the opening owns (opening stock, tools and machines, land payments, retention held). */
const OWNED = new Set(['2150', '1195', '1210', '1220', '1400', '1410']);

/**
 * Pass 11, 1.1: any other ledger with a balance on the start date: GST credit, TDS receivable,
 * a loan. Retention held is in Old dues, with its contractor and site (review M-5). Cash and bank, parties and partners have their own sections.
 */
export function LedgersSection({ opening, rows, editable }: SectionProps) {
  const all = useAccounts().data ?? [];
  const ledgers = all.filter((a) => !a.isGroup && a.active && !a.isCashBank && !a.controlPartyType && !a.partyId && !(a.systemKey && OWNED.has(a.systemKey)));
  const projects = (useProjects().data ?? []).filter((p) => p.status === 'active');
  const needsProject = new Set(all.filter((a) => a.requiresProject || /^5[1-6]\d\d$/.test(a.code)).map((a) => a.id));
  return (
    <RowsEditor
      section="ledgers"
      opening={opening}
      rows={rows}
      editable={editable}
      noun="ledger balance"
      blank={{ debitPaise: 0, creditPaise: 0 }}
      intro={<p className="text-sm text-slate-600">Any other balance on the start date, such as GST credit, TDS receivable, a deposit or a loan. {OPENING_ITC_NOTE}</p>}
      fields={[
        {
          label: 'Ledger',
          wide: true,
          cell: (r, set, name) => (
            <Select aria-label={name} value={r.accountId ?? ''} onChange={(e) => set({ accountId: e.target.value || null })}>
              <option value="">Choose a ledger</option>
              {ledgers.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountLabel(a)}
                </option>
              ))}
            </Select>
          ),
        },
        {
          label: 'Project',
          cell: (r, set, name) => (
            <Select aria-label={name} value={r.projectId ?? ''} disabled={!r.accountId || !needsProject.has(r.accountId)} onChange={(e) => set({ projectId: e.target.value || null })}>
              <option value="">No project</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {projectLabel(p)}
                </option>
              ))}
            </Select>
          ),
        },
        ...amountFields({ debit: 'Debit', credit: 'Credit' }),
      ]}
    />
  );
}
