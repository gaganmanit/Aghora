import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Landmark, Plus } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Dialog, Field, Input, toast } from '../../components/ui';
import type { Account } from './types';

/** Whether the chart has an active bank ledger under 1120 Bank Accounts. */
export function hasBankLedger(accounts: Account[]): boolean {
  const group = accounts.find((a) => a.systemKey === '1120');
  return accounts.some((a) => a.isCashBank && !a.isGroup && a.active && (!group || a.parentId === group.id));
}

/**
 * Pass 11, 1.2: add the firm's bank account as a cash-or-bank ledger under 1120 Bank Accounts,
 * named "{bank} ••{last digits}". The new ledger is usable in a payment straight away.
 */
export function AddBankDialog({ onClose, onCreated }: { onClose: () => void; onCreated?: (account: Account) => void }) {
  const qc = useQueryClient();
  const [bankName, setBankName] = useState('');
  const [lastDigits, setLastDigits] = useState('');
  const [ifsc, setIfsc] = useState('');
  const save = useMutation({
    mutationFn: () => api<Account>('/api/accounts/bank', { method: 'POST', body: { bankName: bankName.trim(), lastDigits: lastDigits.trim(), ifsc: ifsc.trim() || null } }),
    onSuccess: async (account) => {
      await Promise.all([qc.invalidateQueries({ queryKey: ['accounts'] }), qc.invalidateQueries({ queryKey: ['bank'] })]);
      toast.success('Bank account added', `${account.code} ${account.name}`);
      onCreated?.(account);
      onClose();
    },
  });
  return (
    <Dialog
      title="Add bank account"
      icon={Landmark}
      description="It becomes a ledger under 1120 Bank Accounts, ready for payments, receipts and the bank reconciliation."
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={bankName.trim().length < 2 || !/^\d{4,6}$/.test(lastDigits.trim())} onClick={() => save.mutate()}>
            Add the account
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Bank">
          <Input value={bankName} maxLength={80} placeholder="HDFC Bank" onChange={(e) => setBankName(e.target.value)} />
        </Field>
        <Field label="Last digits of the account number" hint="4 to 6 digits, as on the cheque book">
          <Input value={lastDigits} inputMode="numeric" maxLength={6} onChange={(e) => setLastDigits(e.target.value.replace(/\D/g, ''))} />
        </Field>
        <Field label="IFSC" hint="Optional">
          <Input value={ifsc} maxLength={11} className="uppercase" onChange={(e) => setIfsc(e.target.value.toUpperCase())} />
        </Field>
        <ErrorBanner error={save.error} />
      </div>
    </Dialog>
  );
}

/** The button that opens the dialog (voucher picker, bank reconciliation, Masters). */
export function AddBankButton({ onCreated, variant = 'secondary', size = 'sm' }: { onCreated?: (account: Account) => void; variant?: 'primary' | 'secondary'; size?: 'sm' | 'md' }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant={variant} size={size} icon={Plus} onClick={() => setOpen(true)}>
        Add bank account
      </Button>
      {open && <AddBankDialog onClose={() => setOpen(false)} onCreated={onCreated} />}
    </>
  );
}
