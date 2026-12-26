import { can, QA_STAGE_LABEL, QA_STAGES, STARTER_CHECKLIST_NOTE, TRADE_LABEL, TRADES, type QaStage, type Trade } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowDown, ArrowUp, ClipboardList, Pencil, Plus, Save, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DocLoadError } from '../../components/DocLoadError';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Badge, Button, buttonClass, Card, Checkbox, DataTable, DocPageSkeleton, Field, IconButton, Input, PageHeader, SearchInput, Select, StatusBadge, TableToolbar, Textarea, toast, type Column } from '../../components/ui';
import { QualityTabs } from './parts';
import { QUALITY_PATH, type TemplateDetail, type TemplateRow } from './types';

const LIST = `${QUALITY_PATH}/checklists`;
const KEY = ['qa-templates'] as const;

/** Stage checklists inspections are filled from. */
export function ChecklistsPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [stage, setStage] = useState<QaStage | ''>('');
  const list = useQuery({ queryKey: KEY, queryFn: () => api<TemplateRow[]>('/api/qa-templates') });
  const canManage = !!me && can(me.role, 'quality.manage');
  const rows = (list.data ?? [])
    .filter((t) => (!stage || t.stage === stage) && matches(q, t.code, t.name, t.description))
    .sort((a, b) => Number(b.active) - Number(a.active) || QA_STAGES.indexOf(a.stage) - QA_STAGES.indexOf(b.stage) || a.name.localeCompare(b.name));
  const columns: Column<TemplateRow>[] = [
    {
      header: 'Checklist',
      cell: (t) => (
        <span className="block min-w-0">
          <Link to="/quality/checklists/$id" params={{ id: t.id }} className="font-medium text-slate-900 hover:text-blue-700 hover:underline">
            {t.name}
          </Link>
          {t.description && <span className="block truncate text-label text-slate-500">{t.description}</span>}
        </span>
      ),
    },
    { header: 'Code', hideOnSmall: true, cell: (t) => <span className="font-mono text-xs whitespace-nowrap text-slate-600">{t.code}</span> },
    { header: 'Stage', cell: (t) => <span className="text-slate-700">{QA_STAGE_LABEL[t.stage]}</span> },
    { header: 'Checks', numeric: true, cell: (t) => t.itemCount },
    { header: 'Critical', numeric: true, hideOnSmall: true, cell: (t) => (t.criticalCount ? <span className="font-medium text-red-700">{t.criticalCount}</span> : <span className="text-slate-300">0</span>) },
    { header: 'Used', numeric: true, hideOnSmall: true, cell: (t) => t.inspectionCount },
    { header: 'Status', cell: (t) => <StatusBadge status={t.active ? 'active' : 'retired'} /> },
  ];
  const newButton = canManage && (
    <Link to="/quality/checklists/new" className={buttonClass()}>
      <Plus className="size-4" aria-hidden="true" />
      New checklist
    </Link>
  );
  return (
    <div>
      <PageHeader title="Quality" description="Checklists for each stage of a house, from excavation to finishing. Inspections copy the checks they start with." actions={newButton} tabs={<QualityTabs />} />
      <ErrorBanner error={list.error} />
      <DataTable
        label="Checklists"
        columns={columns}
        rows={rows}
        rowKey={(t) => t.id}
        loading={list.isPending}
        onRowClick={(t) => void navigate({ to: '/quality/checklists/$id', params: { id: t.id } })}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search checklists" label="Search checklists" />
            <Select aria-label="Stage" value={stage} onChange={(e) => setStage(e.target.value as QaStage | '')} wrapperClassName="sm:w-52">
              <option value="">All stages</option>
              {QA_STAGES.map((s) => (
                <option key={s} value={s}>
                  {QA_STAGE_LABEL[s]}
                </option>
              ))}
            </Select>
          </TableToolbar>
        }
        empty={{ icon: ClipboardList, title: 'No checklists', description: 'Add a checklist for a stage of work.', action: newButton }}
        mobileCard={(t) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[15px] font-medium text-slate-900">{t.name}</p>
              <p className="mt-0.5 text-label text-slate-500">
                {QA_STAGE_LABEL[t.stage]} · {t.itemCount} checks{t.criticalCount ? ` · ${t.criticalCount} critical` : ''}
              </p>
            </div>
            {!t.active && <StatusBadge status="retired" size="sm" />}
          </div>
        )}
      />
    </div>
  );
}

export function ChecklistDetailPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: [...KEY, id], queryFn: () => api<TemplateDetail>(`/api/qa-templates/${id}`) });
  const me = useMe().data;
  const [editing, setEditing] = useState(false);
  if (q.error) return <DocLoadError error={q.error} backTo={LIST} backLabel="Checklists" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  const t = q.data;
  if (editing) return <ChecklistForm initial={t} onDone={() => setEditing(false)} />;
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={LIST}>Checklists</BackLink>}
        title={t.name}
        badge={<StatusBadge status={t.active ? 'active' : 'retired'} />}
        meta={
          <>
            <span className="font-mono text-slate-700">{t.code}</span>
            <span aria-hidden="true">·</span>
            <span>{QA_STAGE_LABEL[t.stage]}</span>
            <span aria-hidden="true">·</span>
            <span>{t.trade ? TRADE_LABEL[t.trade] : 'Whole house'}</span>
            <span aria-hidden="true">·</span>
            <span>Used in {t.inspectionCount} inspections</span>
          </>
        }
        actions={
          can(me.role, 'quality.manage') && (
            <Button variant="secondary" icon={Pencil} onClick={() => setEditing(true)}>
              Edit
            </Button>
          )
        }
      />
      {t.description && <p className="mb-2 max-w-3xl text-sm text-slate-600">{t.description}</p>}
      <p className="mb-5 max-w-3xl text-label text-slate-500">{STARTER_CHECKLIST_NOTE}</p>
      <Card flush title={`${t.items.length} checks`}>
        <ol className="divide-y divide-slate-100">
          {t.items.map((i) => (
            <li key={i.lineNo} className="flex gap-3 px-4 py-3 md:px-5">
              <span className="w-6 shrink-0 text-right text-sm text-slate-400 tabular-nums">{i.lineNo}.</span>
              <div className="min-w-0">
                <p className="text-sm font-medium text-slate-900">
                  {i.text}
                  {i.critical && (
                    <Badge tone="red" size="sm" className="ml-2 align-middle">
                      Critical
                    </Badge>
                  )}
                </p>
                {i.hint && <p className="mt-0.5 text-label text-slate-500">{i.hint}</p>}
              </div>
            </li>
          ))}
        </ol>
      </Card>
    </div>
  );
}

export function NewChecklistPage() {
  return <ChecklistForm />;
}

interface Row {
  key: number;
  text: string;
  critical: boolean;
  hint: string;
}

let seq = 0;
const blank = (): Row => ({ key: ++seq, text: '', critical: false, hint: '' });

function ChecklistForm({ initial, onDone }: { initial?: TemplateDetail; onDone?: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [code, setCode] = useState(initial?.code ?? '');
  const [name, setName] = useState(initial?.name ?? '');
  const [stage, setStage] = useState<QaStage>(initial?.stage ?? 'rcc_slab');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [trade, setTrade] = useState<Trade | ''>(initial?.trade ?? '');
  const [active, setActive] = useState(initial?.active ?? true);
  const [rows, setRows] = useState<Row[]>(() => (initial ? initial.items.map((i) => ({ key: ++seq, text: i.text, critical: i.critical, hint: i.hint ?? '' })) : [blank(), blank(), blank()]));
  const [tried, setTried] = useState(false);
  const items = rows.filter((r) => r.text.trim()).map((r) => ({ text: r.text.trim(), critical: r.critical, hint: r.hint.trim() || null }));
  const ok = name.trim() && (initial || code.trim()) && items.length > 0;
  const setRow = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const move = (idx: number, by: number) =>
    setRows((rs) => {
      const next = [...rs];
      const [r] = next.splice(idx, 1);
      next.splice(idx + by, 0, r!);
      return next;
    });

  const save = useMutation({
    mutationFn: () =>
      initial
        ? api<TemplateDetail>(`/api/qa-templates/${initial.id}`, { method: 'PATCH', body: { name: name.trim(), stage, description: description.trim() || null, trade: trade || null, active, items } })
        : api<TemplateDetail>('/api/qa-templates', { method: 'POST', body: { code: code.trim(), name: name.trim(), stage, description: description.trim() || null, trade: trade || null, items } }),
    onSuccess: async (t) => {
      await qc.invalidateQueries({ queryKey: KEY });
      toast.success(initial ? 'Checklist saved' : 'Checklist added');
      if (onDone) onDone();
      else void navigate({ to: '/quality/checklists/$id', params: { id: t.id } });
    },
  });

  return (
    <div className="pb-4">
      <PageHeader eyebrow={<BackLink to={initial ? `${LIST}/${initial.id}` : LIST}>{initial ? initial.name : 'Checklists'}</BackLink>} title={initial ? 'Edit checklist' : 'New checklist'} description={initial?.inspectionCount ? 'Changes apply to inspections started from now; earlier ones keep their checks.' : undefined} />
      <div className="space-y-5">
        <Card title="Checklist">
          <div className="grid gap-4 md:grid-cols-3">
            <Field label="Name" error={tried && !name.trim() ? 'Give it a name' : undefined}>
              <Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="e.g. Slab before concreting" />
            </Field>
            <Field label="Code" hint={initial ? 'Cannot be changed' : 'Letters, digits and dashes'} error={tried && !initial && !code.trim() ? 'Give it a code' : undefined}>
              <Input value={code} disabled={!!initial} maxLength={30} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="e.g. RCC-SLAB" />
            </Field>
            <Field label="Stage">
              <Select value={stage} onChange={(e) => setStage(e.target.value as QaStage)}>
                {QA_STAGES.map((s) => (
                  <option key={s} value={s}>
                    {QA_STAGE_LABEL[s]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Trade" hint="A works job with this trade is offered this checklist.">
              <Select value={trade} onChange={(e) => setTrade(e.target.value as Trade | '')}>
                <option value="">Whole house (no trade)</option>
                {TRADES.map((x) => (
                  <option key={x} value={x}>
                    {TRADE_LABEL[x]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Description (optional)" className="md:col-span-2">
              <Textarea rows={2} maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />
            </Field>
            {initial && <Checkbox label="In use (untick to retire it: no new inspections from it)" checked={active} onChange={(e) => setActive(e.target.checked)} />}
          </div>
        </Card>
        <Card flush title="Checks" description="A critical check holds billing on its own when it fails. The hint says what “pass” means.">
          <ol className="divide-y divide-slate-100">
            {rows.map((r, idx) => (
              <li key={r.key} className="grid gap-2 px-4 py-3 md:grid-cols-[2rem_minmax(0,1fr)_minmax(0,16rem)_auto_auto] md:items-center md:px-5">
                <span className="hidden text-right text-sm text-slate-400 tabular-nums md:block">{idx + 1}.</span>
                <Input aria-label={`Check ${idx + 1}`} value={r.text} maxLength={300} placeholder="What to check" onChange={(e) => setRow(r.key, { text: e.target.value })} />
                <Input aria-label={`Check ${idx + 1} hint`} value={r.hint} maxLength={300} placeholder="Tolerance or standard (optional)" onChange={(e) => setRow(r.key, { hint: e.target.value })} />
                <Checkbox label="Critical" checked={r.critical} onChange={(e) => setRow(r.key, { critical: e.target.checked })} />
                <div className="flex gap-1">
                  <IconButton icon={ArrowUp} size="sm" label={`Move check ${idx + 1} up`} disabled={idx === 0} onClick={() => move(idx, -1)} />
                  <IconButton icon={ArrowDown} size="sm" label={`Move check ${idx + 1} down`} disabled={idx === rows.length - 1} onClick={() => move(idx, 1)} />
                  <IconButton icon={Trash2} size="sm" label={`Remove check ${idx + 1}`} disabled={rows.length === 1} onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} />
                </div>
              </li>
            ))}
          </ol>
          <div className="border-t border-slate-200 p-3 md:px-5">
            <Button variant="ghost" size="sm" icon={Plus} onClick={() => setRows((rs) => [...rs, blank()])}>
              Add a check
            </Button>
          </div>
        </Card>
        {tried && items.length === 0 && <p className="text-sm font-medium text-red-700">Add at least one check.</p>}
        <ErrorBanner error={save.error} />
        <div className="flex justify-end gap-3">
          {onDone && (
            <Button variant="secondary" onClick={onDone}>
              Close
            </Button>
          )}
          <Button
            icon={Save}
            loading={save.isPending}
            onClick={() => {
              setTried(true);
              if (ok) save.mutate();
            }}
          >
            {initial ? 'Save checklist' : 'Add checklist'}
          </Button>
        </div>
      </div>
    </div>
  );
}
