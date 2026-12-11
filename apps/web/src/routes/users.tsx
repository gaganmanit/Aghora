import { zodResolver } from '@hookform/resolvers/zod';
import { ROLES } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { api } from '../api';
import { Ellipsis, FolderKanban, KeyRound, Plus, Power, ShieldCheck, Users as UsersIcon } from 'lucide-react';
import { ErrorBanner } from '../components/ErrorBanner';
import {
  Avatar,
  Badge,
  Button,
  DataTable,
  Drawer,
  DropdownMenu,
  Field as FormField,
  Input,
  PageHeader,
  SearchInput,
  Select,
  StatusBadge,
  TableToolbar,
  toast,
  type BadgeTone,
  type Column,
} from '../components/ui';
import type { Project } from './masters/types';

const ROLE_TONE: Record<UserRow['role'], BadgeTone> = { owner: 'violet', manager: 'blue', accountant: 'green', supervisor: 'amber' };
const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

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
        <Input aria-invalid={!!errors.name} {...register('name')} />
      </FormField>
      <FormField label="Phone (login)" error={errors.phone?.message}>
        <Input inputMode="tel" aria-invalid={!!errors.phone} {...register('phone')} />
      </FormField>
      <FormField label="Email (optional)" error={errors.email?.message}>
        <Input type="email" aria-invalid={!!errors.email} {...register('email')} />
      </FormField>
      <FormField label="Role" error={errors.role?.message}>
        <Select {...register('role')}>
          {ROLES.map((r) => (
            <option key={r} value={r}>{cap(r)}</option>
          ))}
        </Select>
      </FormField>
      <FormField label="Password" hint="At least 8 characters" error={errors.password?.message}>
        <Input type="password" autoComplete="new-password" aria-invalid={!!errors.password} {...register('password')} />
      </FormField>
      <div className="pt-2">
        <Button type="submit" loading={save.isPending}>{save.isPending ? 'Saving…' : 'Create user'}</Button>
      </div>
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
      <p className="text-sm text-slate-500">A site supervisor sees and marks attendance only on the projects ticked here.</p>
      {projects.length === 0 && <p className="text-sm text-slate-500">No projects yet.</p>}
      <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
        {projects.map((p) => (
          <label key={p.id} className="flex min-h-12 cursor-pointer items-center gap-3 px-3.5 hover:bg-slate-50">
            <input type="checkbox" className="size-4" checked={selected.has(p.id)} onChange={() => toggle(p.id)} />
            <span className="text-sm">
              <span className="font-medium text-slate-900">{p.code}</span> <span className="text-slate-600">{p.name}</span>
            </span>
          </label>
        ))}
      </div>
      <Button loading={save.isPending} onClick={() => save.mutate()}>Save projects</Button>
    </div>
  );
}

export function UsersPage() {
  const qc = useQueryClient();
  const [panel, setPanel] = useState<'new' | UserRow | null>(null);
  const [q, setQ] = useState('');
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<UserRow[]>('/api/users') });
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api<Project[]>('/api/projects') });

  const setActive = useMutation({
    mutationFn: (u: UserRow) => api(`/api/users/${u.id}`, { method: 'PATCH', body: { active: !u.active } }),
    onSuccess: (_r, u) => {
      toast.success(u.active ? `${u.name} deactivated` : `${u.name} activated`);
      return qc.invalidateQueries({ queryKey: ['users'] });
    },
  });
  const revoke = useMutation({
    mutationFn: (u: UserRow) => api<{ revoked: number }>(`/api/users/${u.id}/sessions/revoke`, { method: 'POST' }),
    onSuccess: (r, u) => toast.success('Sessions revoked', `Signed ${u.name} out of ${r.revoked} session${r.revoked === 1 ? '' : 's'}.`),
  });

  const rows = (users.data ?? []).filter((u) => {
    const n = q.trim().toLowerCase();
    return !n || [u.name, u.phone, u.email, u.ssoUsername, u.role].some((t) => t?.toLowerCase().includes(n));
  });

  const columns: Column<UserRow>[] = [
    {
      header: 'Name',
      cell: (u) => (
        <div className="flex items-center gap-3">
          <Avatar name={u.name} size="sm" />
          <div className="min-w-0">
            <p className="truncate font-medium text-slate-900">{u.name}</p>
            {u.email && <p className="truncate text-label text-slate-500">{u.email}</p>}
          </div>
        </div>
      ),
    },
    {
      header: 'Phone',
      cell: (u) =>
        u.phone ?? (u.ssoUsername ? (
          <span className="inline-flex items-center gap-1.5 text-slate-600">
            <ShieldCheck className="size-3.5 text-blue-600" aria-hidden="true" />
            urjaai SSO ({u.ssoUsername})
          </span>
        ) : (
          ''
        )),
      className: 'tabular-nums',
    },
    { header: 'Role', cell: (u) => <Badge tone={ROLE_TONE[u.role]}>{cap(u.role)}</Badge> },
    {
      header: 'Projects',
      cell: (u) => (u.role === 'supervisor' ? <span className="tabular-nums">{u.projectIds.length}</span> : <span className="text-slate-500">All</span>),
    },
    { header: 'Status', cell: (u) => <StatusBadge status={u.active ? 'active' : 'inactive'} /> },
    {
      header: 'Actions',
      srOnlyHeader: true,
      width: '1%',
      cell: (u) => (
        <DropdownMenu
          label={`Actions for ${u.name}`}
          width="w-52"
          items={[
            ...(u.role === 'supervisor' ? [{ label: 'Assign projects', icon: FolderKanban, onSelect: () => setPanel(u) }] : []),
            { label: 'Revoke sessions', icon: KeyRound, onSelect: () => revoke.mutate(u) },
            { type: 'separator' as const },
            { label: u.active ? 'Deactivate' : 'Activate', icon: Power, danger: u.active, onSelect: () => setActive.mutate(u) },
          ]}
          trigger={(p) => (
            <button {...p} type="button" aria-label={`Actions for ${u.name}`} className="flex size-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 aria-expanded:bg-slate-100">
              <Ellipsis className="size-[18px]" aria-hidden="true" />
            </button>
          )}
        />
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        title="Users"
        description="People who can sign in, their role and the sites they work on."
        actions={<Button icon={Plus} onClick={() => setPanel('new')}>Add user</Button>}
      />
      <div className="mb-4">
        <ErrorBanner error={users.error ?? setActive.error ?? revoke.error} />
      </div>
      <DataTable
        label="Users"
        columns={columns}
        rows={rows}
        rowKey={(u) => u.id}
        loading={users.isPending}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search name, phone, email or role" label="Search users" className="sm:max-w-sm" />
          </TableToolbar>
        }
        empty={{ icon: UsersIcon, title: q ? 'No users match' : 'No users', description: q ? 'Try a different search.' : undefined }}
      />
      {panel === 'new' && (
        <Drawer title="New user" description="They sign in with their phone number and this password." onClose={() => setPanel(null)}>
          <CreateUserForm onDone={() => { setPanel(null); toast.success('User created'); }} />
        </Drawer>
      )}
      {panel && panel !== 'new' && (
        <Drawer title={`Projects for ${panel.name}`} onClose={() => setPanel(null)}>
          <ProjectsForm user={panel} projects={projects.data ?? []} onDone={() => { setPanel(null); toast.success('Projects saved'); }} />
        </Drawer>
      )}
    </div>
  );
}
