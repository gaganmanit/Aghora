import { zodResolver } from '@hookform/resolvers/zod';
import { ROLES } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { api } from '../api';
import { DataTable, type Column } from '../components/DataTable';
import { Drawer } from '../components/Drawer';
import { ErrorBanner } from '../components/ErrorBanner';
import { FormField } from '../components/FormField';
import { StatusBadge } from '../components/StatusBadge';
import { btnPrimary, btnSmall, inputClass } from '../components/ui';
import type { Project } from './masters/types';

interface UserRow {
  id: string;
  name: string;
  phone: string | null;
  ssoUsername: string | null;
  email: string | null;
  role: (typeof ROLES)[number];
  active: boolean;
  projectIds: string[];
}

const createSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(100),
  phone: z.string().trim().regex(/^\+?\d{10,15}$/, 'Phone must be 10 to 15 digits'),
  email: z.string().trim().email('Invalid email').nullish().or(z.literal('').transform(() => null)),
  password: z.string().min(8, 'Password must be at least 8 characters').max(200),
  role: z.enum(ROLES),
});
type CreateValues = z.input<typeof createSchema>;

function CreateUserForm({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<CreateValues>({
    resolver: zodResolver(createSchema),
    defaultValues: { name: '', phone: '', email: '', password: '', role: 'supervisor' },
  });
  const save = useMutation({
    mutationFn: (body: unknown) => api('/api/users', { method: 'POST', body }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['users'] });
      onDone();
    },
  });
  return (
    <form onSubmit={handleSubmit((d) => save.mutate(d))} noValidate className="space-y-4">
      <ErrorBanner error={save.error} setError={setError as never} />
      <FormField label="Name" error={errors.name?.message}>
        <input className={inputClass} {...register('name')} />
      </FormField>
      <FormField label="Phone (login)" error={errors.phone?.message}>
        <input className={inputClass} inputMode="tel" {...register('phone')} />
      </FormField>
      <FormField label="Email (optional)" error={errors.email?.message}>
        <input className={inputClass} type="email" {...register('email')} />
      </FormField>
      <FormField label="Role" error={errors.role?.message}>
        <select className={inputClass} {...register('role')}>
          {ROLES.map((r) => (
            <option key={r} value={r}>{r[0]!.toUpperCase() + r.slice(1)}</option>
          ))}
        </select>
      </FormField>
      <FormField label="Password" hint="At least 8 characters" error={errors.password?.message}>
        <input className={inputClass} type="password" autoComplete="new-password" {...register('password')} />
      </FormField>
      <button type="submit" className={btnPrimary} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Create user'}</button>
    </form>
  );
}

function ProjectsForm({ user, projects, onDone }: { user: UserRow; projects: Project[]; onDone: () => void }) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState(new Set(user.projectIds));
  const save = useMutation({
    mutationFn: () => api(`/api/users/${user.id}/projects`, { method: 'PUT', body: { projectIds: [...selected] } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['users'] });
      onDone();
    },
  });
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  return (
    <div className="space-y-3">
      <ErrorBanner error={save.error} />
      {projects.length === 0 && <p>No projects yet.</p>}
      {projects.map((p) => (
        <label key={p.id} className="flex min-h-11 items-center gap-3">
          <input type="checkbox" className="size-5" checked={selected.has(p.id)} onChange={() => toggle(p.id)} />
          {p.code} {p.name}
        </label>
      ))}
      <button className={btnPrimary} disabled={save.isPending} onClick={() => save.mutate()}>Save projects</button>
    </div>
  );
}

export function UsersPage() {
  const qc = useQueryClient();
  const [panel, setPanel] = useState<'new' | UserRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<UserRow[]>('/api/users') });
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api<Project[]>('/api/projects') });

  const setActive = useMutation({
    mutationFn: (u: UserRow) => api(`/api/users/${u.id}`, { method: 'PATCH', body: { active: !u.active } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });
  const revoke = useMutation({
    mutationFn: (u: UserRow) => api<{ revoked: number }>(`/api/users/${u.id}/sessions/revoke`, { method: 'POST' }),
    onSuccess: (r, u) => setNotice(`Signed ${u.name} out of ${r.revoked} session${r.revoked === 1 ? '' : 's'}.`),
  });

  const columns: Column<UserRow>[] = [
    { header: 'Name', cell: (u) => u.name },
    { header: 'Phone', cell: (u) => u.phone ?? (u.ssoUsername ? `urjaai SSO (${u.ssoUsername})` : '') },
    { header: 'Role', cell: (u) => <span className="capitalize">{u.role}</span> },
    { header: 'Projects', numeric: true, cell: (u) => (u.role === 'supervisor' ? u.projectIds.length : 'All') },
    { header: 'Status', cell: (u) => <StatusBadge status={u.active ? 'active' : 'inactive'} /> },
    {
      header: 'Actions',
      cell: (u) => (
        <div className="flex gap-2">
          {u.role === 'supervisor' && <button className={btnSmall} onClick={() => setPanel(u)}>Projects</button>}
          <button className={btnSmall} onClick={() => setActive.mutate(u)}>{u.active ? 'Deactivate' : 'Activate'}</button>
          <button className={btnSmall} onClick={() => revoke.mutate(u)}>Revoke sessions</button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Users</h1>
        <button className={btnPrimary} onClick={() => setPanel('new')}>Add user</button>
      </div>
      <ErrorBanner error={users.error ?? setActive.error ?? revoke.error} />
      {notice && <p role="status" className="rounded-lg bg-green-50 p-3 text-green-900">{notice}</p>}
      {users.isPending ? <p>Loading…</p> : <DataTable columns={columns} rows={users.data ?? []} rowKey={(u) => u.id} empty="No users." />}
      {panel === 'new' && (
        <Drawer title="New user" onClose={() => setPanel(null)}>
          <CreateUserForm onDone={() => setPanel(null)} />
        </Drawer>
      )}
      {panel && panel !== 'new' && (
        <Drawer title={`Projects for ${panel.name}`} onClose={() => setPanel(null)}>
          <ProjectsForm user={panel} projects={projects.data ?? []} onDone={() => setPanel(null)} />
        </Drawer>
      )}
    </div>
  );
}
