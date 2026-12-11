import { projectLabel } from '../../masterData';
import type { Account, Party, Project } from '../masters/types';

/** Pick lists a voucher form works from. */
export interface Refs {
  accounts: Account[];
  parties: Party[];
  projects: Project[];
}

export const cashBankAccounts = (accounts: Account[]) => accounts.filter((a) => a.isCashBank && !a.isGroup && a.active);

export function ProjectOptions({ projects }: { projects: Project[] }) {
  return (
    <>
      <option value="">No project</option>
      {projects
        .filter((p) => p.status === 'active')
        .map((p) => (
          <option key={p.id} value={p.id}>
            {projectLabel(p)}
          </option>
        ))}
    </>
  );
}

