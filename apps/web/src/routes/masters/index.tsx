import { BookOpen, Building2, Contact } from 'lucide-react';
import { useState } from 'react';
import { PageHeader, Tabs } from '../../components/ui';
import { AccountsTab } from './AccountsTab';
import { PartiesTab } from './PartiesTab';
import { ProjectsTab } from './ProjectsTab';

const TABS = [
  { id: 'projects', label: 'Projects', icon: Building2 },
  { id: 'parties', label: 'Parties', icon: Contact },
  { id: 'accounts', label: 'Chart of accounts', icon: BookOpen },
] as const;

export function MastersPage() {
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('projects');
  return (
    <div>
      <PageHeader title="Masters" description="Projects, clients, suppliers, labour and the chart of accounts." tabs={<Tabs label="Masters" tabs={TABS} value={tab} onChange={setTab} className="mb-0" />} />
      {tab === 'projects' && <ProjectsTab />}
      {tab === 'parties' && <PartiesTab />}
      {tab === 'accounts' && <AccountsTab />}
    </div>
  );
}
