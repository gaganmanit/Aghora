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

