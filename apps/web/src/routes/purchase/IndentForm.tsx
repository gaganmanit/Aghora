import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Send, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Card, Field, IconButton, Input, LoadingState, Select, StickyBar, Textarea, toast } from '../../components/ui';
import { projectLabel, useProjects } from '../../masterData';
import { shiftDays, todayIst } from '../../workflow';
import { useItems } from './parts';
import { CATEGORY_LABEL, fmtQty, INDENT_LISTS_KEY, indentKey, type IndentDetail, type Item } from './types';

interface LineValues {
  key: number;
  itemId: string;
  qty: string;
  note: string;
}

const QTY_RE = /^\d{1,11}(\.\d{1,3})?$/;
let nextKey = 1;
const blank = (): LineValues => ({ key: nextKey++, itemId: '', qty: '', note: '' });

/**
 * Raise or edit an indent, phone first: the site, the date it is needed by, and items with
 * big quantity boxes. "Submit" saves and sends it for approval in one go.
 */
export function IndentForm({ indent, onSaved, onCancel }: { indent?: IndentDetail; onSaved: (i: IndentDetail) => void; onCancel?: () => void }) {
  const projects = useProjects();
  const items = useItems();
  if (projects.error || items.error) return <ErrorBanner error={projects.error ?? items.error} />;
  if (!projects.data || !items.data) return <LoadingState />;
  return <Inner indent={indent} projects={projects.data} items={items.data} onSaved={onSaved} onCancel={onCancel} />;
}

function Inner({
  indent,
  projects,
  items,
  onSaved,
  onCancel,
}: {
  indent?: IndentDetail;
  projects: { id: string; code: string; name: string; status: string }[];
  items: Item[];
  onSaved: (i: IndentDetail) => void;
  onCancel?: () => void;
}) {
  const qc = useQueryClient();
  const active = projects.filter((p) => p.status === 'active');
  const [projectId, setProjectId] = useState(indent?.projectId ?? (active.length === 1 ? active[0]!.id : ''));
  const [requiredBy, setRequiredBy] = useState(indent?.requiredBy ?? shiftDays(todayIst(), 3));
  const [note, setNote] = useState(indent?.note ?? '');
  const [lines, setLines] = useState<LineValues[]>(
    indent ? indent.lines.map((l) => ({ key: nextKey++, itemId: l.itemId, qty: fmtQty(l.qty), note: l.note ?? '' })) : [blank()],
  );
  const [tried, setTried] = useState(false);
  const usable = items.filter((i) => i.active || lines.some((l) => l.itemId === i.id));
  const byId = new Map(items.map((i) => [i.id, i]));

  const lineErr = (l: LineValues) => ({
    itemId: !l.itemId ? 'Choose the item' : lines.filter((x) => x.itemId === l.itemId).length > 1 ? 'This item is already on the indent' : undefined,
    qty: !QTY_RE.test(l.qty.trim()) || Number(l.qty) <= 0 ? 'Enter how much is needed' : undefined,
  });
  const headErr = {
    projectId: !projectId ? 'Choose the site' : undefined,
    requiredBy: !/^\d{4}-\d{2}-\d{2}$/.test(requiredBy) ? 'Choose the date' : undefined,
  };
  const invalid = Object.values(headErr).some(Boolean) || lines.some((l) => Object.values(lineErr(l)).some(Boolean));

  // A draft created by an earlier attempt whose submit failed: retries update it, not add another.
  const created = useRef<string | null>(null);
  const save = useMutation({
    mutationFn: async (submit: boolean) => {
      const body = {
        projectId,
        requiredBy,
        note: note.trim() || null,
        lines: lines.map((l) => ({ itemId: l.itemId, qty: l.qty.trim(), note: l.note.trim() || null })),
      };
      const existing = indent?.id ?? created.current;
      let saved = existing
        ? await api<IndentDetail>(`/api/indents/${existing}`, { method: 'PATCH', body })
        : await api<IndentDetail>('/api/indents', { method: 'POST', body });
      created.current = saved.id;
      if (submit) saved = await api<IndentDetail>(`/api/indents/${saved.id}/submit`, { method: 'POST', body: {} });
      return { saved, submit };
    },
    onSuccess: async ({ saved, submit }) => {
      qc.setQueryData(indentKey(saved.id), saved);
      await Promise.all([qc.invalidateQueries({ queryKey: INDENT_LISTS_KEY }), qc.invalidateQueries({ queryKey: ['approvals'] })]);
      toast.success(submit ? `Indent ${saved.docNo ?? ''} sent for approval` : 'Draft saved');
      onSaved(saved);
    },
  });
  const go = (submit: boolean) => {
    setTried(true);
    if (!invalid) save.mutate(submit);
  };
  const setLine = (key: number, patch: Partial<LineValues>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  return (
    <form
      noValidate
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        go(true);
      }}
    >
      <ErrorBanner error={save.error} />
      <Card title="Where and when">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Site" error={tried ? headErr.projectId : undefined}>
            <Select value={projectId} aria-invalid={tried && !!headErr.projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">Choose the site</option>
              {active.map((p) => (
                <option key={p.id} value={p.id}>
                  {projectLabel(p)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Needed by" error={tried ? headErr.requiredBy : undefined}>
            <Input type="date" value={requiredBy} min={indent ? undefined : todayIst()} onChange={(e) => setRequiredBy(e.target.value)} />
          </Field>
        </div>
      </Card>

      <Card flush title={<span id="ind-lines-h">Items needed</span>} description={`${lines.length} ${lines.length === 1 ? 'item' : 'items'}`} aria-labelledby="ind-lines-h">
        <ol className="divide-y divide-slate-200">
          {lines.map((l, i) => {
            const n = i + 1;
            const e = tried ? lineErr(l) : { itemId: undefined, qty: undefined };
            const item = byId.get(l.itemId);
            return (
              <li key={l.key} className="px-4 py-4 md:px-5">
                <fieldset className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_11rem_2.25rem] sm:items-start">
                  <legend className="sr-only">Item {n}</legend>
                  <div className="flex items-start gap-3">
                    <span className="mt-8 flex size-7 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-600 tabular-nums">{n}</span>
                    <Field label="Item" className="min-w-0 flex-1" error={e.itemId} hint={item ? `${CATEGORY_LABEL[item.category]} · per ${item.uom}` : undefined}>
                      <Select aria-label={`Item ${n}`} className="md:min-h-11" value={l.itemId} aria-invalid={!!e.itemId} onChange={(ev) => setLine(l.key, { itemId: ev.target.value })}>
                        <option value="">Choose an item</option>
                        {usable.map((it) => (
                          <option key={it.id} value={it.id}>
                            {it.name}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  </div>
                  <div className="flex items-start gap-2 pl-10 sm:pl-0">
                    <Field label="Quantity" className="flex-1" error={e.qty}>
                      <div className="relative">
                        <Input
                          aria-label={`Item ${n} quantity`}
                          inputMode="decimal"
                          inputSize="lg"
                          className="pr-14 text-right text-lg font-semibold tabular-nums"
                          value={l.qty}
                          aria-invalid={!!e.qty}
                          onChange={(ev) => setLine(l.key, { qty: ev.target.value })}
                        />
                        <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-slate-500">{item?.uom ?? ''}</span>
                      </div>
                    </Field>
                    <div className="sm:hidden">
                      <IconButton icon={Trash2} label={`Remove item ${n}`} className="mt-7" disabled={lines.length <= 1} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} />
                    </div>
                  </div>
                  <div className="hidden sm:block">
                    <IconButton icon={Trash2} label={`Remove item ${n}`} className="mt-7" disabled={lines.length <= 1} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} />
                  </div>
                  <Field label="Note for this item (optional)" className="pl-10 sm:col-span-2">
                    <Input value={l.note} placeholder="e.g. 8 mm and 10 mm mixed" maxLength={200} onChange={(ev) => setLine(l.key, { note: ev.target.value })} />
                  </Field>
                </fieldset>
              </li>
            );
          })}
        </ol>
        <div className="border-t border-slate-200 bg-slate-50/60 px-4 py-2 md:px-5">
          <Button variant="ghost" size="sm" icon={Plus} className="text-blue-700 hover:text-blue-800" onClick={() => setLines((ls) => [...ls, blank()])}>
            Add item
          </Button>
        </div>
      </Card>

      <Card title="Note (optional)" description="Anything the approver or the office should know.">
        <Textarea rows={3} aria-label="Note" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Slab casting on Monday" />
      </Card>

      <StickyBar>
        <div className="flex items-center gap-3">
          {onCancel && (
            <Button variant="ghost" className="mr-auto" onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button variant="secondary" className={onCancel ? '' : 'ml-auto'} disabled={save.isPending} loading={save.isPending && save.variables === false} onClick={() => go(false)}>
            Save draft
          </Button>
          <Button type="submit" icon={Send} disabled={save.isPending} loading={save.isPending && save.variables === true}>
            Submit
          </Button>
        </div>
      </StickyBar>
    </form>
  );
}
