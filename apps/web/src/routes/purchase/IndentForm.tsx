import { can, RECOVERY, CONFLICT_MESSAGES } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Send, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { api, ApiError, fetchMe } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Card, Field, formatDate, IconButton, Input, LoadingState, Select, StickyBar, Textarea, toast } from '../../components/ui';
import { projectLabel, useProjects } from '../../masterData';
import { shiftDays, todayIst } from '../../workflow';
import { IndentRecovery, useIndentCreation } from './IndentRecovery';
import { useItems } from './parts';
import { refreshProcurement } from './refresh';
import { CATEGORY_LABEL, fmtQty, indentKey, type IndentDetail, type Item } from './types';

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
export function IndentForm({ indent, onSaved, onCancel, detailUnavailable, start }: {
  indent?: IndentDetail;
  detailUnavailable?: boolean;
  onSaved: (i: IndentDetail) => void;
  onCancel?: () => void;
  /** Pass 8, 1.6: a new indent opened from a link (Running low) starts with this site and one line of this item. */
  start?: { projectId?: string; itemId?: string };
}) {
  const projects = useProjects();
  const items = useItems();
  const me = useMe();
  const error = projects.error ?? items.error ?? me.error;
  if (!projects.data || !items.data || !me.data) return error ? <ErrorBanner error={error} /> : <LoadingState />;
  return (
    <>
      {error && <div className="mb-4 space-y-2">
        <ErrorBanner error={error} />
        <Button variant="secondary" loading={projects.isFetching || items.isFetching || me.isFetching}
          onClick={() => { void projects.refetch(); void items.refetch(); void me.refetch(); }}>Check lists again</Button>
      </div>}
      <Inner key={JSON.stringify([me.data.id, indent?.id])} indent={indent} operatorId={me.data.id} unavailable={!!error || !!detailUnavailable}
        projects={projects.data} items={items.data} onSaved={onSaved} onCancel={onCancel} start={indent ? undefined : start} />
    </>
  );
}

function Inner({
  operatorId,
  unavailable,
  indent,
  projects,
  items,
  onSaved,
  onCancel,
  start,
}: {
  operatorId: string;
  unavailable: boolean;
  indent?: IndentDetail;
  projects: { id: string; code: string; name: string; status: string }[];
  items: Item[];
  onSaved: (i: IndentDetail) => void;
  onCancel?: () => void;
  start?: { projectId?: string; itemId?: string };
}) {
  const qc = useQueryClient();
  const active = projects.filter((p) => p.status === 'active');
  const startSite = active.find((p) => p.id === start?.projectId)?.id;
  const startItem = items.find((i) => i.active && i.id === start?.itemId)?.id;
  const [projectId, setProjectId] = useState(indent?.projectId ?? startSite ?? (active.length === 1 ? active[0]!.id : ''));
  const [requiredBy, setRequiredBy] = useState(indent?.requiredBy ?? shiftDays(todayIst(), 3));
  const [note, setNote] = useState(indent?.note ?? '');
  const [lines, setLines] = useState<LineValues[]>(
    indent ? indent.lines.map((l) => ({ key: nextKey++, itemId: l.itemId, qty: fmtQty(l.qty), note: l.note ?? '' })) : [{ ...blank(), itemId: startItem ?? '' }],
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

  const [base, setBase] = useState(indent);
  const [actorId] = useState(operatorId);
  const creation = useIndentCreation(actorId, !indent);
  const started = useRef(false);
  const [needsReview, setNeedsReview] = useState(false);
  const [reviewed, setReviewed] = useState<IndentDetail>();
  const stale = !!(indent && base && (indent.status !== 'draft' || Date.parse(indent.updatedAt) > Date.parse(base.updatedAt)));
  const blocked = unavailable || needsReview || stale || actorId !== operatorId;
  const checkOperator = async () => {
    const current = await fetchMe();
    if (current.id !== actorId || !can(current.role, 'indents.create')) {
      throw new ApiError(409, 'INDENT_OPERATOR_CHANGED', RECOVERY.otherLogin('indent'));
    }
  };
  const verify = (copy: IndentDetail, expectedId?: string) => {
    if (!copy.id || (expectedId && copy.id !== expectedId) || copy.createdBy !== actorId || !Number.isFinite(Date.parse(copy.updatedAt))) {
      throw new ApiError(409, 'INDENT_CHANGED', RECOVERY.unexpectedReply('indent'));
    }
  };
  const review = useMutation({
    retry: false,
    mutationFn: async () => {
      if (!base) return;
      await checkOperator();
      const latest = await api<IndentDetail>(`/api/indents/${base.id}`);
      verify(latest, base.id);
      if (Date.parse(latest.updatedAt) < Date.parse(base.updatedAt)) {
        throw new ApiError(409, 'INDENT_CHANGED', CONFLICT_MESSAGES.INDENT_CHANGED);
      }
      setReviewed(latest);
      qc.setQueryData(indentKey(latest.id), latest);
    },
    onMutate: () => setReviewed(undefined),
  });
  const save = useMutation({
    retry: false,
    mutationFn: async (submit: boolean) => {
      await checkOperator();
      const body = {
        projectId,
        requiredBy,
        note: note.trim() || null,
        lines: lines.map((l) => ({ itemId: l.itemId, qty: l.qty.trim(), note: l.note.trim() || null })),
      };
      let saved = base
        ? await api<IndentDetail>(`/api/indents/${base.id}`, { method: 'PATCH', headers: { 'if-match': JSON.stringify(base.updatedAt) }, body })
        : await creation.create(body);
      verify(saved, base?.id);
      // A duplicate initial request can resolve to a newer copy. Open it for review.
      if ('replayed' in saved && saved.replayed) return { saved, submit: false, recovered: true };
      if (saved.status !== 'draft') throw new ApiError(409, 'INDENT_CHANGED', CONFLICT_MESSAGES.INDENT_CHANGED);
      // Keep the acknowledged identity and revision even when submission fails.
      setBase(saved);
      if (submit) {
        const result = await api<IndentDetail>(`/api/indents/${saved.id}/submit`, {
          method: 'POST', headers: { 'if-match': JSON.stringify(saved.updatedAt) }, body: {},
        });
        verify(result, saved.id);
        if (result.status !== 'submitted') throw new ApiError(409, 'INDENT_CHANGED', CONFLICT_MESSAGES.INDENT_CHANGED);
        saved = result;
      }
      return { saved, submit };
    },
    onSuccess: async ({ saved, submit, recovered }) => {
      qc.setQueryData(indentKey(saved.id), saved);
      await Promise.all([refreshProcurement(qc), qc.invalidateQueries({ queryKey: ['approvals'] })]);
      toast.success(recovered ? 'Saved indent found' : submit ? `Indent ${saved.docNo ?? ''} sent for approval` : 'Draft saved');
      onSaved(saved);
    },
    onError: error => {
      if (error instanceof ApiError && ['INDENT_CHANGED', 'NOT_EDITABLE', 'INVALID_TRANSITION'].includes(error.code)) {
        setNeedsReview(true);
        setReviewed(undefined);
      }
    },
    onSettled: () => { started.current = false; },
  });
  const go = (submit: boolean) => {
    if (blocked || started.current || review.isPending) return;
    setTried(true);
    if (!invalid) {
      started.current = true;
      save.mutate(submit);
    }
  };
  const adopt = (copy: IndentDetail, keepNote: boolean) => {
    setProjectId(copy.projectId);
    setRequiredBy(copy.requiredBy);
    if (!keepNote) setNote(copy.note ?? '');
    setLines(copy.lines.map(l => ({ key: nextKey++, itemId: l.itemId, qty: fmtQty(l.qty), note: l.note ?? '' })));
    setBase(copy);
    setNeedsReview(false);
    setReviewed(undefined);
    setTried(false);
    review.reset();
    save.reset();
  };
  const setLine = (key: number, patch: Partial<LineValues>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  if (creation.pending) {
    return <IndentRecovery actor={actorId} checkOperator={checkOperator} onSaved={onSaved} error={save.error} />;
  }

  return (
    <form
      noValidate
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        go(true);
      }}
    >
      {!needsReview && <ErrorBanner error={save.error} shownBelow={actorId !== operatorId ? ['INDENT_OPERATOR_CHANGED'] : undefined} />}
      {actorId !== operatorId && <p role="alert">{RECOVERY.otherLogin('indent')}</p>}
      {base && (needsReview || stale) && operatorId === actorId && (
        <Card title="The saved indent changed" description="Your entries are still below. Review the latest copy before saving.">
          <Button variant="secondary" loading={review.isPending} disabled={unavailable} onClick={() => review.mutate()}>Review saved indent</Button>
          <ErrorBanner error={review.error} />
          {reviewed && (
            <div className="mt-3 space-y-2 text-sm wrap-anywhere">
              <p className="font-semibold">{reviewed.projectCode} {reviewed.projectName} · Needed by {formatDate(reviewed.requiredBy)}</p>
              <ol className="list-decimal space-y-1 pl-5">{reviewed.lines.map(l => (
                <li key={l.id}>{l.itemName} · {fmtQty(l.qty)} {l.uom}{l.note && ' · ' + l.note}</li>
              ))}</ol>
              <p>{reviewed.note || 'No saved note'}</p>
              {reviewed.status !== 'draft' ? (
                <p>This indent is already {reviewed.status}. Copy any entries you need before closing.</p>
              ) : indent && Date.parse(indent.updatedAt) > Date.parse(reviewed.updatedAt) ? (
                <p>A newer copy of this indent was saved. Look at it again before you save.</p>
              ) : (
                <>
                  <p>Using this copy replaces the site, date and items below. Review the result before saving.</p>
                  <div className="flex flex-wrap gap-2">
                    {note.trim() && (reviewed.note ?? '') !== note.trim() && (
                      <Button variant="secondary" className="max-w-full whitespace-normal" disabled={unavailable} onClick={() => adopt(reviewed, true)}>Use saved indent and keep my note</Button>
                    )}
                    <Button variant="secondary" disabled={unavailable} onClick={() => adopt(reviewed, false)}>Use saved indent</Button>
                  </div>
                </>
              )}
            </div>
          )}
        </Card>
      )}
      <fieldset disabled={save.isPending} className="min-w-0 space-y-5">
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

      </fieldset>
      <StickyBar>
        <div className="flex items-center gap-1 sm:gap-3">
          {onCancel && (
            <Button variant="ghost" disabled={save.isPending} className="mr-auto max-sm:px-2" onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button variant="secondary" className={onCancel ? 'max-sm:px-2' : 'ml-auto'} disabled={save.isPending || blocked} loading={save.isPending && save.variables === false} onClick={() => go(false)}>
            Save draft
          </Button>
          <Button type="submit" className="max-sm:px-2" icon={Send} disabled={save.isPending || blocked} loading={save.isPending && save.variables === true}>
            Submit
          </Button>
        </div>
      </StickyBar>
    </form>
  );
}
