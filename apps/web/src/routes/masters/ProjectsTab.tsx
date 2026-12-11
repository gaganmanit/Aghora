import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api';
import { DataTable, type Column } from '../../components/DataTable';
import { Drawer } from '../../components/Drawer';
import { ErrorBanner } from '../../components/ErrorBanner';
import { StatusBadge } from '../../components/StatusBadge';
import { btnPrimary, btnSmall } from '../../components/ui';
import { ProjectForm } from './ProjectForm';
import type { Project } from './types';

export function ProjectsTab() {
  const qc = useQueryClient();
  const [editing, setEditing] = useState<Project | 'new' | null>(null);
  const list = useQuery({ queryKey: ['projects'], queryFn: () => api<Project[]>('/api/projects') });
  const setStatus = useMutation({
    mutationFn: (p: Project) => api<Project>(`/api/projects/${p.id}`, { method: 'PATCH', body: { status: p.status === 'active' ? 'closed' : 'active' } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['projects'] }),
  });

  const columns: Column<Project>[] = [
    { header: 'Code', cell: (p) => p.code },
    { header: 'Name', cell: (p) => p.name },
    { header: 'Type', cell: (p) => <span className="capitalize">{p.type}</span> },
    { header: 'State', cell: (p) => p.stateCode },
    { header: 'Status', cell: (p) => <StatusBadge status={p.status} /> },
    {
      header: 'Actions',
      cell: (p) => (
        <div className="flex gap-2">
          <button className={btnSmall} onClick={() => setEditing(p)}>Edit</button>
          <button className={btnSmall} disabled={setStatus.isPending} onClick={() => setStatus.mutate(p)}>
            {p.status === 'active' ? 'Close' : 'Reopen'}
          </button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <button className={btnPrimary} onClick={() => setEditing('new')}>Add project</button>
      </div>
      <ErrorBanner error={list.error ?? setStatus.error} />
      {list.isPending ? <p>Loading…</p> : <DataTable columns={columns} rows={list.data ?? []} rowKey={(p) => p.id} empty="No projects yet." />}
      {editing && (
        <Drawer title={editing === 'new' ? 'New project' : `Edit ${editing.name}`} onClose={() => setEditing(null)}>
          <ProjectForm key={editing === 'new' ? 'new' : editing.id} project={editing === 'new' ? undefined : editing} onDone={() => setEditing(null)} />
        </Drawer>
      )}
    </div>
  );
}
