import { Select } from '../../components/ui';
import { useAccounts } from '../../masterData';
import { cashBankAccounts } from '../vouchers/fields';

/** Cash and bank ledgers for a receipt or payment; the voucher that results is a draft for the accountant. */
export function CashBankSelect({ value, onChange, invalid }: { value: string; onChange: (id: string) => void; invalid?: boolean }) {
  const accounts = cashBankAccounts(useAccounts().data ?? []);
  return (
    <Select value={value} aria-invalid={invalid || undefined} onChange={(e) => onChange(e.target.value)}>
      <option value="">Choose cash or bank</option>
      {accounts.map((a) => (
        <option key={a.id} value={a.id}>
          {a.code} {a.name}
        </option>
      ))}
    </Select>
  );
}
