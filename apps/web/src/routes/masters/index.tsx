import { useState } from 'react';
import { Tabs } from '../../components/Tabs';
import { AccountsTab } from './AccountsTab';
import { PartiesTab } from './PartiesTab';
import { ProjectsTab } from './ProjectsTab';

const TABS = [
  { id: 'projects', label: 'Projects' },
  { id: 'parties', label: 'Parties' },
  { id: 'accounts', label: 'Accounts' },
] as const;

export function MastersPage() {
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('projects');
  return (
    <div>
      <h1 className="mb-4 text-2xl font-bold">Masters</h1>
      <Tabs label="Masters" tabs={TABS} value={tab} onChange={setTab} />
      {tab === 'projects' && <ProjectsTab />}
      {tab === 'parties' && <PartiesTab />}
      {tab === 'accounts' && <AccountsTab />}
    </div>
  );
}
