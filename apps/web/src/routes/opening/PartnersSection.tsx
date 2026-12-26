import { OPENING_PARTNERS_NOTE } from '@aghora/shared';
import { Select } from '../../components/ui';
import { useParties } from '../../masterData';
import { amountFields, RowsEditor } from './RowsEditor';
import type { SectionProps } from './types';

/** Pass 11, 1.1: each partner's capital and current account on the start date, on the partner's own ledgers. */
export function PartnersSection({ opening, rows, editable }: SectionProps) {
  const partners = (useParties().data ?? []).filter((p) => p.type === 'partner');
  return (
    <RowsEditor
      section="partners"
      opening={opening}
      rows={rows}
      editable={editable}
      noun="partner balance"
      blank={{ ref: { ledger: 'capital', side: 'credit' }, debitPaise: 0, creditPaise: 0 }}
      intro={
        <p className="text-sm text-slate-600">
          What each partner has in the firm. Capital put in is a credit; drawings beyond it are a debit. {OPENING_PARTNERS_NOTE}
        </p>
      }
      fields={[
        {
          label: 'Partner',
          cell: (r, set, name) => (
            <Select aria-label={name} value={r.partyId ?? ''} onChange={(e) => set({ partyId: e.target.value || null })}>
              <option value="">Choose the partner</option>
              {partners.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          ),
        },
        {
          label: 'Account',
          cell: (r, set, name) => (
            <Select aria-label={name} value={r.ref?.ledger === 'current' ? 'current' : 'capital'} onChange={(e) => set({ ref: { ...r.ref, ledger: e.target.value } })}>
              <option value="capital">Capital</option>
              <option value="current">Current account</option>
            </Select>
          ),
        },
        ...amountFields({ debit: 'Debit (drawn)', credit: 'Credit (put in)' }),
      ]}
    />
  );
}
