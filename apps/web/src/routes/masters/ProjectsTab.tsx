import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, Plus } from 'lucide-react';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, Checkbox, DataTable, Drawer, SearchInput, StatusBadge, TableToolbar, toast, type Column } from '../../components/ui';
import { setupText } from '../sales/ProjectSetup';
import { stateLabel } from '../../states';
import { ProjectCloseDialog } from './ProjectCloseDialog';
import { ProjectForm } from './ProjectForm';
import type { Project } from './types';

export function ProjectsTab() {
  const qc = useQueryClient();
  const [editing, setEditing] = useState<Project | 'new' | null>(null);
  const [q, setQ] = useState('');
  // Pass 10, 3.6 (U7): Close opens the check first; nothing acts on the first tap. Reopen is unchanged.
  const [closing, setClosing] = useState<Project | null>(null);
  // Pass 12, 4.8: live projects by default; closed ones with Show closed.
  const [showClosed, setShowClosed] = useState(false);
  const list = useQuery({ queryKey: ['projects', 'list', showClosed ? 'all' : 'active'], queryFn: () => api<Project[]>(showClosed ? '/api/projects' : '/api/projects?status=active') });
  // Pass 11, 2.4: "Set up: x of y" beside a project until every step is done.
  const setup = useQuery({
    queryKey: ['projects', 'setup'],
    queryFn: () => api<Array<{ projectId: string; done: number; total: number }>>('/api/project-setup'),
  });
  const setupOf = new Map((setup.data ?? []).map((s) => [s.projectId, s]));
  const reopen = useMutation({
    mutationFn: (p: Project) => api<Project>(`/api/projects/${p.id}`, { method: 'PATCH', body: { status: 'active' } }),
    onSuccess: (_r, p) => {
      toast.success(`${p.name} reopened`);
      return qc.invalidateQueries({ queryKey: ['projects'] });
    },
  });

  const needle = q.trim().toLowerCase();
  const rows = (list.data ?? []).filter((p) => !needle || [p.code, p.name, p.siteAddress].some((t) => t.toLowerCase().includes(needle)));

  const columns: Column<Project>[] = [
    {
      header: 'Project',
      cell: (p) => (
        <div className="flex items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500">
            <Building2 className="size-[18px]" aria-hidden="true" strokeWidth={1.8} />
          </span>
          <div className="min-w-0">
            <p className="truncate font-medium text-slate-900">{p.name}</p>
            <p className="truncate text-label text-slate-500">
              <span className="font-medium text-slate-600">{p.code}</span> · {p.siteAddress}
            </p>
          </div>
        </div>
      ),
    },
    { header: 'Type', cell: (p) => <Badge tone={p.type === 'turnkey' ? 'blue' : 'violet'}>{p.type === 'turnkey' ? 'Turnkey' : 'Development'}</Badge> },
    { header: 'State', hideOnSmall: true, cell: (p) => <span className="whitespace-nowrap">{stateLabel(p.stateCode)}</span> },
    {
      header: 'Status',
      cell: (p) => {
        const s = setupOf.get(p.id);
        const to: string = `/projects/${p.id}/setup`;
        return (
          <div className="flex flex-col items-start gap-1">
            <StatusBadge status={p.status} />
            {s && s.done < s.total && (
              <Link to={to} className="whitespace-nowrap text-label font-medium text-blue-700 hover:underline">
                {setupText(s)}
              </Link>
            )}
          </div>
        );
      },
    },
    {
      header: 'Actions',
      srOnlyHeader: true,
      width: '1px',
      cell: (p) => (
        <div className="flex justify-end gap-1.5">
          <Button size="sm" variant="secondary" onClick={() => setEditing(p)}>
            Edit
          </Button>
          <Button size="sm" variant="ghost" disabled={reopen.isPending} onClick={() => (p.status === 'active' ? setClosing(p) : reopen.mutate(p))}>
            {p.status === 'active' ? 'Close' : 'Reopen'}
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <ErrorBanner error={list.error ?? reopen.error} />
      <DataTable
        label="Projects"
        columns={columns}
        rows={rows}
        rowKey={(p) => p.id}
        loading={list.isPending}
        toolbar={
          <TableToolbar className="justify-between">
            <SearchInput value={q} onChange={setQ} placeholder="Search code, name or site" label="Search projects" className="sm:max-w-sm" />
            <Checkbox label="Show closed" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} />
            <Button icon={Plus} onClick={() => setEditing('new')}>
              Add project
            </Button>
          </TableToolbar>
        }
        empty={{
          icon: Building2,
          title: q ? 'No projects match' : 'No projects yet',
          description: q ? 'Try a different search.' : 'Add a site to start booking costs, attendance and bills against it.',
          action: !q && (
            <Button icon={Plus} onClick={() => setEditing('new')}>
              Add project
            </Button>
          ),
        }}
      />
      {closing && <ProjectCloseDialog project={closing} onClose={() => setClosing(null)} />}
      {editing && (
        <Drawer title={editing === 'new' ? 'New project' : `Edit ${editing.name}`} onClose={() => setEditing(null)}>
          <ProjectForm key={editing === 'new' ? 'new' : editing.id} project={editing === 'new' ? undefined : editing} onDone={() => setEditing(null)} />
        </Drawer>
      )}
    </div>
  );
}
