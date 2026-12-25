import { zodResolver } from '@hookform/resolvers/zod';
import { accountCreateSchema, PARTY_TYPES } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useForm, type Resolver } from 'react-hook-form';
import { api } from '../../api';
import { BookOpen, Folder, Landmark, Plus, Settings2, Users } from 'lucide-react';
import { ErrorBanner } from '../../components/ErrorBanner';
import {
  Badge,
  Button,
  Checkbox,
  cn,
  DataTable,
  Dialog,
  Drawer,
  Field as FormField,
  FormActions,
  FormSection,
  Input,
  SearchInput,
  Select,
  TableToolbar,
  toast,
  type BadgeTone,
  type Column,
} from '../../components/ui';
import type { Account } from './types';
import { AddBankButton } from './AddBankDialog';

/** Pass 11, 1.2: a ledger the firm made may be renamed or retired; system and partner ledgers may not. */
const mayChange = (a: Account) => !a.isGroup && !a.systemKey && !a.partyId;

function RenameDialog({ account, onClose }: { account: Account; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(account.name);
  const save = useMutation({
    mutationFn: () => api<Account>(`/api/accounts/${account.id}`, { method: 'PATCH', body: { name: name.trim() } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['accounts'] });
      toast.success('Ledger renamed', 'Its entries and reports keep their history under the new name.');
      onClose();
    },
  });
  return (
    <Dialog
      title={`Rename ${account.code}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={name.trim().length < 2 || name.trim() === account.name} onClick={() => save.mutate()}>
            Rename
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <FormField label="Name">
          <Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
        </FormField>
        <ErrorBanner error={save.error} />
      </div>
    </Dialog>
  );
}

function LedgerActions({ account, onRename }: { account: Account; onRename: () => void }) {
  const qc = useQueryClient();
  const toggle = useMutation({
    mutationFn: () => api<Account>(`/api/accounts/${account.id}`, { method: 'PATCH', body: { active: !account.active } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['accounts'] });
      toast.success(account.active ? 'Ledger made inactive' : 'Ledger made active', `${account.code} ${account.name}`);
    },
    onError: (e) => toast.error(account.active ? 'Not made inactive' : 'Not made active', e instanceof Error ? e.message : undefined),
  });
  if (!mayChange(account)) return null;
  return (
    <span className="inline-flex gap-2">
      <Button size="sm" variant="ghost" onClick={onRename}>
        Rename
      </Button>
      <Button size="sm" variant="ghost" loading={toggle.isPending} onClick={() => toggle.mutate()}>
        {account.active ? 'Make inactive' : 'Make active'}
      </Button>
    </span>
  );
}

interface AccountValues {
  code: string;
  name: string;
  parentId: string;
  isCashBank: boolean;
  requiresProject: boolean;
  controlPartyType: string[];
}

const resolver: Resolver<AccountValues> = (values, ctx, opts) =>
  (zodResolver(accountCreateSchema) as unknown as Resolver<Record<string, unknown>>)(
    { ...values, controlPartyType: values.controlPartyType.length ? values.controlPartyType.join(',') : null },
    ctx,
    opts as never,
  ) as never;

function AccountForm({ groups, onDone }: { groups: Account[]; onDone: () => void }) {
  const qc = useQueryClient();
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<AccountValues>({
    resolver,
    defaultValues: { code: '', name: '', parentId: '', isCashBank: false, requiresProject: false, controlPartyType: [] },
  });
  const save = useMutation({
    mutationFn: (body: unknown) => api<Account>('/api/accounts', { method: 'POST', body }),
    onSuccess: async (saved) => {
      await qc.invalidateQueries({ queryKey: ['accounts'] });
      toast.success('Ledger created', `${saved.code} ${saved.name}`);
      onDone();
    },
  });
  return (
    <form onSubmit={handleSubmit((d) => save.mutate(d))} noValidate className="flex flex-col gap-6">
      <ErrorBanner error={save.error} setError={setError as never} />
      <FormSection title="Ledger" description="Where it sits in the chart of accounts." icon={BookOpen}>
        <FormField label="Code" hint="4 to 6 digits" error={errors.code?.message}>
          <Input inputMode="numeric" aria-invalid={!!errors.code} {...register('code')} />
        </FormField>
        <FormField label="Under group" error={errors.parentId?.message}>
          <Select aria-invalid={!!errors.parentId} {...register('parentId')}>
            <option value="">Choose a group</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.code} {g.name}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField label="Name" error={errors.name?.message} className="sm:col-span-2">
          <Input aria-invalid={!!errors.name} {...register('name')} />
        </FormField>
      </FormSection>
      <FormSection title="Behaviour" icon={Settings2} columns={1} gridClassName="grid gap-1">
        <Checkbox label="Cash or bank account" description="Offered as the cash/bank side of payments and receipts." {...register('isCashBank')} />
        <Checkbox label="Every entry needs a project" description="Use for site costs that must be charged to a project." {...register('requiresProject')} />
      </FormSection>
      <FormSection title="Control account for parties (optional)" description="Entries to this ledger must name a party of these types." icon={Users} gridClassName="grid gap-1 sm:grid-cols-2">
        {PARTY_TYPES.map((t) => (
          <Checkbox key={t} label={t[0]!.toUpperCase() + t.slice(1)} value={t} {...register('controlPartyType')} />
        ))}
        {errors.controlPartyType?.message && (
          <p role="alert" className="text-label font-medium text-red-700 sm:col-span-2">
            {String(errors.controlPartyType.message)}
          </p>
        )}
      </FormSection>
      <FormActions>
        <Button type="button" variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" loading={save.isPending}>
          {save.isPending ? 'Saving…' : 'Create ledger'}
        </Button>
      </FormActions>
    </form>
  );
}

const KIND_TONE: Record<Account['kind'], BadgeTone> = { asset: 'blue', liability: 'amber', equity: 'violet', income: 'green', expense: 'red' };

export function AccountsTab() {
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<Account | null>(null);
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('');
  const list = useQuery({ queryKey: ['accounts'], queryFn: () => api<Account[]>('/api/accounts') });
  const all = list.data ?? [];
  const groups = useMemo(() => all.filter((a) => a.isGroup), [all]);
  const depth = useMemo(() => {
    const byId = new Map(all.map((a) => [a.id, a]));
    const d = (a: Account): number => (a.parentId && byId.get(a.parentId) ? 1 + d(byId.get(a.parentId)!) : 0);
    return new Map(all.map((a) => [a.id, d(a)]));
  }, [all]);
  const needle = q.trim().toLowerCase();
  const searching = !!needle || !!kind;
  const rows = all.filter((a) => (!kind || a.kind === kind) && (!needle || a.code.includes(needle) || a.name.toLowerCase().includes(needle)));

  const columns: Column<Account>[] = [
    { header: 'Code', width: '96px', cell: (a) => <span className={cn('tabular-nums', a.isGroup ? 'font-semibold text-slate-900' : 'text-slate-600')}>{a.code}</span> },
    {
      header: 'Name',
      cell: (a) => (
        <span style={{ paddingLeft: `${searching ? 0 : (depth.get(a.id) ?? 0) * 20}px` }} className={cn('inline-flex items-center gap-2', a.isGroup ? 'font-semibold text-slate-900' : 'text-slate-700')}>
          {a.isGroup ? (
            <Folder className="size-4 text-slate-400" aria-hidden="true" />
          ) : a.isCashBank ? (
            <Landmark className="size-4 text-blue-500" aria-hidden="true" />
          ) : (
            <span className="size-4" aria-hidden="true" />
          )}
          {a.name}
          {!a.active && (
            <Badge tone="slate" size="sm">
              Inactive
            </Badge>
          )}
        </span>
      ),
    },
    { header: 'Kind', cell: (a) => <Badge tone={KIND_TONE[a.kind]} size="sm">{a.kind[0]!.toUpperCase() + a.kind.slice(1)}</Badge> },
    { header: 'Type', cell: (a) => <span className="text-slate-600">{a.isGroup ? 'Group' : a.isCashBank ? 'Cash / bank' : 'Ledger'}</span> },
    { header: 'Actions', cell: (a) => <LedgerActions account={a} onRename={() => setRenaming(a)} /> },
  ];

  return (
    <div className="space-y-4">
      <ErrorBanner error={list.error} />
      <DataTable
        label="Chart of accounts"
        columns={columns}
        rows={rows}
        rowKey={(a) => a.id}
        loading={list.isPending}
        toolbar={
          <TableToolbar className="justify-between">
            <div className="flex min-w-0 flex-1 flex-wrap gap-2 sm:gap-3">
              <SearchInput value={q} onChange={setQ} placeholder="Search code or name" label="Search accounts" className="sm:max-w-xs" />
              <Select aria-label="Kind" wrapperClassName="min-w-0 flex-1 sm:w-40 sm:flex-none" value={kind} onChange={(e) => setKind(e.target.value)}>
                <option value="">All kinds</option>
                {(['asset', 'liability', 'equity', 'income', 'expense'] as const).map((k) => (
                  <option key={k} value={k}>
                    {k[0]!.toUpperCase() + k.slice(1)}
                  </option>
                ))}
              </Select>
            </div>
            <div className="flex gap-2">
              <AddBankButton size="md" />
              <Button icon={Plus} onClick={() => setAdding(true)}>
                Add ledger
              </Button>
            </div>
          </TableToolbar>
        }
        empty={{ icon: BookOpen, title: searching ? 'No accounts match' : 'No accounts.' }}
      />
      {renaming && <RenameDialog account={renaming} onClose={() => setRenaming(null)} />}
      {adding && (
        <Drawer title="New ledger" description="Add a ledger under an existing group." onClose={() => setAdding(false)}>
          <AccountForm groups={groups} onDone={() => setAdding(false)} />
        </Drawer>
      )}
    </div>
  );
}
