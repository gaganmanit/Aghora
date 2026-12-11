import { zodResolver } from '@hookform/resolvers/zod';
import { accountCreateSchema, PARTY_TYPES } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useForm, type Resolver } from 'react-hook-form';
import { api } from '../../api';
import { BookOpen, Folder, Landmark, Plus } from 'lucide-react';
import { ErrorBanner } from '../../components/ErrorBanner';
import { FormField } from '../../components/FormField';
import { Badge, Button, cn, DataTable, Drawer, SearchInput, Select, TableToolbar, type BadgeTone, type Column } from '../../components/ui';
import { btnPrimary, inputClass } from '../../components/ui';
import type { Account } from './types';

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
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['accounts'] });
      onDone();
    },
  });
  return (
    <form onSubmit={handleSubmit((d) => save.mutate(d))} noValidate className="space-y-4">
      <ErrorBanner error={save.error} setError={setError as never} />
      <FormField label="Code" hint="4 to 6 digits" error={errors.code?.message}>
        <input className={inputClass} inputMode="numeric" aria-invalid={!!errors.code} {...register('code')} />
      </FormField>
      <FormField label="Name" error={errors.name?.message}>
        <input className={inputClass} aria-invalid={!!errors.name} {...register('name')} />
      </FormField>
      <FormField label="Under group" error={errors.parentId?.message}>
        <select className={inputClass} aria-invalid={!!errors.parentId} {...register('parentId')}>
          <option value="">Choose a group</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>{g.code} {g.name}</option>
          ))}
        </select>
      </FormField>
      <label className="flex min-h-11 items-center gap-3"><input type="checkbox" className="size-5" {...register('isCashBank')} /> Cash or bank account</label>
      <label className="flex min-h-11 items-center gap-3"><input type="checkbox" className="size-5" {...register('requiresProject')} /> Every entry needs a project</label>
      <fieldset className="rounded-lg border border-slate-300 p-3">
        <legend className="px-1 text-sm font-medium">Control account for parties (optional)</legend>
        {PARTY_TYPES.map((t) => (
          <label key={t} className="flex min-h-11 items-center gap-3 capitalize">
            <input type="checkbox" className="size-5" value={t} {...register('controlPartyType')} /> {t}
          </label>
        ))}
        {errors.controlPartyType?.message && <p role="alert" className="text-sm text-red-700">{String(errors.controlPartyType.message)}</p>}
      </fieldset>
      <button type="submit" className={btnPrimary} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Create ledger'}</button>
    </form>
  );
}

const KIND_TONE: Record<Account['kind'], BadgeTone> = { asset: 'blue', liability: 'amber', equity: 'violet', income: 'green', expense: 'red' };

export function AccountsTab() {
  const [adding, setAdding] = useState(false);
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
        </span>
      ),
    },
    { header: 'Kind', cell: (a) => <Badge tone={KIND_TONE[a.kind]} size="sm">{a.kind[0]!.toUpperCase() + a.kind.slice(1)}</Badge> },
    { header: 'Type', cell: (a) => <span className="text-slate-600">{a.isGroup ? 'Group' : a.isCashBank ? 'Cash / bank' : 'Ledger'}</span> },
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
            <Button icon={Plus} onClick={() => setAdding(true)}>
              Add ledger
            </Button>
          </TableToolbar>
        }
        empty={{ icon: BookOpen, title: searching ? 'No accounts match' : 'No accounts.' }}
      />
      {adding && (
        <Drawer title="New ledger" onClose={() => setAdding(false)}>
          <AccountForm groups={groups} onDone={() => setAdding(false)} />
        </Drawer>
      )}
    </div>
  );
}
