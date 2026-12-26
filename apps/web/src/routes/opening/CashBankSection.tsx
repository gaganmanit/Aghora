import { SITE_IMPREST_ACCOUNT } from '@aghora/shared';
import { Select } from '../../components/ui';
import { accountLabel, projectLabel, useAccounts, useProjects } from '../../masterData';
import { amountFields, RowsEditor } from './RowsEditor';
import type { SectionProps } from './types';

/** Pass 11, 1.1: cash in hand, each bank account and site cash (per site) on the start date. */
export function CashBankSection({ opening, rows, editable }: SectionProps) {
  const accounts = (useAccounts().data ?? []).filter((a) => a.isCashBank && !a.isGroup && a.active);
  const projects = useProjects().data ?? [];
  const siteCash = accounts.find((a) => a.systemKey === SITE_IMPREST_ACCOUNT)?.id;
  return (
    <RowsEditor
      section="cash_bank"
      opening={opening}
      rows={rows}
      editable={editable}
      noun="balance"
      blank={{ debitPaise: 0, creditPaise: 0 }}
      intro={<p className="text-sm text-slate-600">The balance of each cash and bank account at the start of the start date, as the bank statement and the cash book show it. An overdraft is a credit. No bank account in the list? Add it under Masters, Accounts.</p>}
      fields={[
        {
          label: 'Cash or bank',
          wide: true,
          cell: (r, set, name) => (
            <Select aria-label={name} value={r.accountId ?? ''} onChange={(e) => set({ accountId: e.target.value || null, projectId: e.target.value === siteCash ? r.projectId : null })}>
              <option value="">Choose</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountLabel(a)}
                </option>
              ))}
            </Select>
          ),
        },
        {
          label: 'Site (site cash only)',
          cell: (r, set, name) => (
            <Select aria-label={name} value={r.projectId ?? ''} disabled={r.accountId !== siteCash} onChange={(e) => set({ projectId: e.target.value || null })}>
              <option value="">No site</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {projectLabel(p)}
                </option>
              ))}
            </Select>
          ),
        },
        ...amountFields({ debit: 'Balance held', credit: 'Overdraft' }),
      ]}
    />
  );
}
