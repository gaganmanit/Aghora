import { zodResolver } from '@hookform/resolvers/zod';
import { normaliseIndianMobile, ROLES } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { api } from '../api';
import { Ellipsis, FolderKanban, KeyRound, LogOut, Pencil, Plus, Power, ShieldCheck, UserRound, Users as UsersIcon } from 'lucide-react';
import { ErrorBanner } from '../components/ErrorBanner';
import {
  Avatar,
  Badge,
  Button,
  Checkbox,
  DataTable,
  Drawer,
  DropdownMenu,
  Field as FormField,
  FormActions,
  FormSection,
  formatIstDate,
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
import { PasswordResetDialog } from './PasswordResetDialog';
import { UserEditDialog } from './UserEditDialog';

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
  /** Pass 11, 4.2: the latest sign-in, or null if never. */
  lastSignInAt?: string | null;
}

const ROLE_HELP: Record<UserRow['role'], string> = {
  owner: 'Everything, including users and settings.',
  manager: 'Approves and posts documents; sees all reports.',
  accountant: 'Enters vouchers, bills and invoices for approval.',
  supervisor: 'Marks attendance on the sites assigned to them.',
};

const createSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(100),
  // Pass 11, 4.1: "+91 98000 00050" is saved as its ten digits.
  phone: z.string().trim().transform(normaliseIndianMobile).pipe(z.string().regex(/^\+?\d{10,15}$/, 'Phone must be 10 to 15 digits')),
  email: z.string().trim().email('Invalid email').nullish().or(z.literal('').transform(() => null)),
  password: z.string().min(8, 'Password must be at least 8 characters').max(200),
  role: z.enum(ROLES),
});
type CreateValues = z.input<typeof createSchema>;

/** Pass 11, 4.2: the sites a supervisor works on, ticked in the New user form and on Assign projects. */
function SitePicker({ projects, selected, onToggle }: { projects: Project[]; selected: Set<string>; onToggle: (id: string) => void }) {
  if (projects.length === 0) return <p className="text-sm text-slate-500">No projects yet.</p>;
  return (
    <fieldset>
      <legend className="mb-2 flex w-full items-center justify-between text-sm font-semibold text-slate-900">
        Sites
        <span className="text-label font-normal text-slate-500 tabular-nums">
          {selected.size} of {projects.length} selected
        </span>
      </legend>
      <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
        {projects.map((p) => (
          <Checkbox
            key={p.id}
            className="px-3.5 py-2.5 hover:bg-slate-50"
            checked={selected.has(p.id)}
            onChange={() => onToggle(p.id)}
            label={
              <>
                <span className="tabular-nums">{p.code}</span> <span className="font-normal text-slate-600">{p.name}</span>
              </>
            }
            description={p.siteAddress || undefined}
          />
        ))}
      </div>
    </fieldset>
  );
}

const toggled = (s: Set<string>, id: string) => {
  const n = new Set(s);
  if (n.has(id)) n.delete(id);
  else n.add(id);
  return n;
};

function CreateUserForm({ projects, onDone, onCancel }: { projects: Project[]; onDone: () => void; onCancel: () => void }) {
  const qc = useQueryClient();
  const [sites, setSites] = useState(new Set<string>());
  const {
    register,
    handleSubmit,
    setError,
    watch,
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
  const role = watch('role');
  return (
    <form
      onSubmit={handleSubmit((d) => save.mutate({ ...d, ...(d.role === 'supervisor' && sites.size > 0 ? { projectIds: [...sites] } : {}) }))}
      noValidate
      className="flex flex-col gap-6"
    >
      <ErrorBanner error={save.error} setError={setError as never} />
      <FormSection title="Person" icon={UserRound} columns={1}>
        <FormField label="Name" error={errors.name?.message}>
          <Input aria-invalid={!!errors.name} {...register('name')} />
        </FormField>
        <FormField label="Email (optional)" hint="They can sign in with a code sent here, so check the spelling." error={errors.email?.message}>
          <Input type="email" aria-invalid={!!errors.email} {...register('email')} />
        </FormField>
        <FormField label="Role" hint={ROLE_HELP[role as UserRow['role']]} error={errors.role?.message}>
          <Select {...register('role')}>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {cap(r)}
              </option>
            ))}
          </Select>
        </FormField>
      </FormSection>
      {role === 'supervisor' && (
        <FormSection title="Sites" description="The supervisor sees these sites on first sign-in." icon={FolderKanban} columns={1}>
          <SitePicker projects={projects.filter((p) => p.status === 'active')} selected={sites} onToggle={(id) => setSites((s) => toggled(s, id))} />
        </FormSection>
      )}
      <FormSection title="Sign-in" description="Share the phone number and password with them; they can change the password later." icon={KeyRound}>
        <FormField label="Phone (login)" hint="10-digit mobile number. +91 is not needed." error={errors.phone?.message}>
          <Input inputMode="tel" autoComplete="off" aria-invalid={!!errors.phone} {...register('phone')} />
        </FormField>
        <FormField label="Password" hint="At least 8 characters" error={errors.password?.message}>
          <Input type="password" autoComplete="new-password" aria-invalid={!!errors.password} {...register('password')} />
        </FormField>
      </FormSection>
      <FormActions>
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" loading={save.isPending}>
          {save.isPending ? 'Saving…' : 'Create user'}
        </Button>
      </FormActions>
    </form>
  );
}

function ProjectsForm({ user, projects, onDone, onCancel }: { user: UserRow; projects: Project[]; onDone: () => void; onCancel: () => void }) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState(new Set(user.projectIds));
  const save = useMutation({
    mutationFn: () => api(`/api/users/${user.id}/projects`, { method: 'PUT', body: { projectIds: [...selected] } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['users'] });
      onDone();
    },
  });
  return (
    <div className="flex flex-1 flex-col gap-4">
      <ErrorBanner error={save.error} />
      <SitePicker projects={projects} selected={selected} onToggle={(id) => setSelected((s) => toggled(s, id))} />
      <FormActions>
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button loading={save.isPending} onClick={() => save.mutate()}>
          Save projects
        </Button>
      </FormActions>
    </div>
  );
}

export function UsersPage() {
  const qc = useQueryClient();
  const [panel, setPanel] = useState<'new' | UserRow | null>(null);
  const [dialog, setDialog] = useState<{ kind: 'edit' | 'reset'; user: UserRow } | null>(null);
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
    {
      header: 'Last sign-in',
      cell: (u) =>
        u.lastSignInAt ? (
          <span className="text-slate-600">Last signed in {formatIstDate(u.lastSignInAt)}</span>
        ) : u.ssoUsername ? (
          ''
        ) : (
          <span className="text-amber-700">Never signed in</span>
        ),
    },
    { header: 'Status', cell: (u) => <StatusBadge status={u.active ? 'active' : 'inactive'} /> },
    {
      header: 'Actions',
      srOnlyHeader: true,
      width: '1px',
      cell: (u) => (
        <DropdownMenu
          label={`Actions for ${u.name}`}
          width="w-52"
          items={[
            { label: 'Edit user', icon: Pencil, onSelect: () => setDialog({ kind: 'edit', user: u }) },
            // An SSO owner has no ERP password to reset.
            ...(u.ssoUsername === null ? [{ label: 'Reset password', icon: KeyRound, onSelect: () => setDialog({ kind: 'reset', user: u }) }] : []),
            ...(u.role === 'supervisor' ? [{ label: 'Assign projects', icon: FolderKanban, onSelect: () => setPanel(u) }] : []),
            { label: 'Revoke sessions', icon: LogOut, onSelect: () => revoke.mutate(u) },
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
          <CreateUserForm
            projects={projects.data ?? []}
            onCancel={() => setPanel(null)}
            onDone={() => {
              setPanel(null);
              toast.success('User created');
            }}
          />
        </Drawer>
      )}
      {panel && panel !== 'new' && (
        <Drawer title={`Projects for ${panel.name}`} description="A site supervisor sees and marks attendance only on the projects ticked here." onClose={() => setPanel(null)}>
          <ProjectsForm
            user={panel}
            projects={projects.data ?? []}
            onCancel={() => setPanel(null)}
            onDone={() => {
              setPanel(null);
              toast.success('Projects saved');
            }}
          />
        </Drawer>
      )}
      {dialog?.kind === 'edit' && <UserEditDialog user={dialog.user} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'reset' && <PasswordResetDialog user={dialog.user} onClose={() => setDialog(null)} />}
    </div>
  );
}
