import type { UseFormRegisterReturn } from 'react-hook-form';
import { Field as FormField, Input } from '../../components/ui';
import { projectLabel } from '../../masterData';
import type { Account, Party, Project } from '../masters/types';

/** Pick lists a voucher form works from. */
export interface Refs {
  accounts: Account[];
  parties: Party[];
  projects: Project[];
}

export const cashBankAccounts = (accounts: Account[]) => accounts.filter((a) => a.isCashBank && !a.isGroup && a.active);

// Retention is often released after completion. Keep an existing draft's site visible too.
export function ProjectOptions({ projects, includeClosed, selected }: { projects: Project[]; includeClosed?: boolean; selected?: string }) {
  return (
    <>
      <option value="">No project</option>
      {projects
        .filter((p) => p.status === 'active' || includeClosed || p.id === selected)
        .map((p) => (
          <option key={p.id} value={p.id}>
            {projectLabel(p)}{p.status === 'closed' ? ' (closed)' : ''}
          </option>
        ))}
    </>
  );
}


/** Pass 8, 1.1: the cheque or UTR number of a payment, receipt or contra (optional, up to 40 characters). */
export function InstrumentField({ registration, error }: { registration: UseFormRegisterReturn; error?: string }) {
  return (
    <FormField label="Cheque / UTR no." hint="Optional" error={error}>
      <Input autoComplete="off" maxLength={40} aria-invalid={!!error} {...registration} />
    </FormField>
  );
}

/** The trimmed number to send, or null when the box is blank. */
export const instrumentOf = (v: string | undefined) => (v ?? '').trim() || null;

/** Message for a cheque or UTR number that is too long, or null. */
export const instrumentError = (v: string | undefined) => ((v ?? '').trim().length > 40 ? 'Keep the cheque or UTR number to 40 characters' : null);
