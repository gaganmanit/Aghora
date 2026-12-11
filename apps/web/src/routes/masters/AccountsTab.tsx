import { zodResolver } from '@hookform/resolvers/zod';
import { accountCreateSchema, PARTY_TYPES } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useForm, type Resolver } from 'react-hook-form';
import { api } from '../../api';
import { DataTable, type Column } from '../../components/DataTable';
import { Drawer } from '../../components/Drawer';
import { ErrorBanner } from '../../components/ErrorBanner';
import { FormField } from '../../components/FormField';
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

export function AccountsTab() {
  const [adding, setAdding] = useState(false);
  const list = useQuery({ queryKey: ['accounts'], queryFn: () => api<Account[]>('/api/accounts') });
  const rows = list.data ?? [];
  const groups = useMemo(() => rows.filter((a) => a.isGroup), [rows]);
  const depth = useMemo(() => {
    const byId = new Map(rows.map((a) => [a.id, a]));
    const d = (a: Account): number => (a.parentId && byId.get(a.parentId) ? 1 + d(byId.get(a.parentId)!) : 0);
    return new Map(rows.map((a) => [a.id, d(a)]));
  }, [rows]);

  const columns: Column<Account>[] = [
    { header: 'Code', cell: (a) => a.code },
    { header: 'Name', cell: (a) => <span style={{ paddingLeft: `${(depth.get(a.id) ?? 0) * 16}px` }} className={a.isGroup ? 'font-semibold' : ''}>{a.name}</span> },
    { header: 'Kind', cell: (a) => <span className="capitalize">{a.kind}</span> },
    { header: 'Type', cell: (a) => (a.isGroup ? 'Group' : a.isCashBank ? 'Cash / bank' : 'Ledger') },
  ];

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <button className={btnPrimary} onClick={() => setAdding(true)}>Add ledger</button>
      </div>
      <ErrorBanner error={list.error} />
      {list.isPending ? <p>Loading…</p> : <DataTable columns={columns} rows={rows} rowKey={(a) => a.id} empty="No accounts." />}
      {adding && (
        <Drawer title="New ledger" onClose={() => setAdding(false)}>
          <AccountForm groups={groups} onDone={() => setAdding(false)} />
        </Drawer>
      )}
    </div>
  );
}
