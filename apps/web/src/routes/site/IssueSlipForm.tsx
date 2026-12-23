import { ERROR_MESSAGES } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Hammer, Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Button, Card, Field, IconButton, Input, LoadingState, PageHeader, Select, StickyBar, toast } from '../../components/ui';
import { projectLabel, useProjects } from '../../masterData';
import { todayIst } from '../../workflow';
import { qtyUnit, STOCK_KEY, type StockBalance } from '../purchase/types';

const QTY_RE = /^\d{1,11}(\.\d{1,3})?$/;
const MAX_LINES = 20;
/** The site stock page (a section route, typed loosely like the other section paths). */
const STOCK_PATH: string = '/stock';
let nextKey = 1;
interface Row { key: number; itemId: string; qty: string }
const blank = (): Row => ({ key: nextKey++, itemId: '', qty: '' });

interface OpenOrder { id: string; docNo: string | null; title: string; contractorId: string; contractorName: string }

/**
 * Pass 9, 3.1: /stock/issue, the issue slip. For a slab pour the site issues cement, sand,
 * aggregate and steel to one contractor: the site, date, contractor and work order are chosen
 * once, then each item and its quantity. The whole slip is saved or nothing is ("Only 12 bag of
 * cement…" names the short item). Quantities only: no rate or value is shown on the site.
 */
export function IssueSlipPage() {
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={STOCK_PATH}>Site stock</BackLink>}
        title="Issue material"
        description="Material taken from site stock for the work, several items on one slip."
      />
      <IssueSlipForm />
    </div>
  );
}

function IssueSlipForm() {
  const me = useMe().data;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const projects = useProjects();
  const balances = useQuery({ queryKey: [...STOCK_KEY, 'balances', me?.id], queryFn: () => api<StockBalance[]>('/api/stock/balances'), enabled: !!me });
  const onHand = useMemo(() => (balances.data ?? []).filter((b) => Number(b.qty) > 0), [balances.data]);
  const sites = useMemo(() => (projects.data ?? []).filter((p) => onHand.some((b) => b.projectId === p.id)), [projects.data, onHand]);
  const [projectId, setProjectId] = useState('');
  const [date, setDate] = useState(todayIst());
  const [contractorId, setContractorId] = useState('');
  const [workOrderId, setWorkOrderId] = useState('');
  const [note, setNote] = useState('');
  const [rows, setRows] = useState<Row[]>([blank()]);
  const [tried, setTried] = useState(false);
  // One request per slip: a retry after a lost reply sends the same id, so nothing is issued twice.
  const requestId = useRef(crypto.randomUUID());
  useEffect(() => {
    if (!projectId && sites.length === 1) setProjectId(sites[0]!.id);
  }, [projectId, sites]);

  const orders = useQuery({
    queryKey: [...STOCK_KEY, 'open-orders', me?.id, projectId],
    queryFn: () => api<OpenOrder[]>(`/api/work-orders?projectId=${projectId}&open=true`),
    enabled: !!projectId,
  });
  const contractors = [...new Map((orders.data ?? []).map((o) => [o.contractorId, o.contractorName])).entries()];
  const theirOrders = (orders.data ?? []).filter((o) => o.contractorId === contractorId);
  const chooseOrder = theirOrders.length > 1;
  const items = onHand.filter((b) => b.projectId === projectId);
  const balanceOf = (itemId: string) => items.find((b) => b.itemId === itemId);

  const rowErr = (r: Row) => {
    const b = balanceOf(r.itemId);
    return {
      itemId: !r.itemId || !b ? 'Choose the item' : rows.some((o) => o !== r && o.itemId === r.itemId) ? ERROR_MESSAGES.SLIP_ITEM_TWICE : undefined,
      qty: !QTY_RE.test(r.qty.trim()) || Number(r.qty) <= 0 ? 'Enter the quantity used' : b && Number(r.qty) > Number(b.qty) ? `Only ${qtyUnit(b.qty, b.uom)} at site` : undefined,
    };
  };
  const headErr = {
    projectId: !projectId ? 'Choose the site' : undefined,
    date: !/^\d{4}-\d{2}-\d{2}$/.test(date) ? 'Choose the date' : date > todayIst() ? 'Cannot be a future date' : undefined,
    workOrderId: chooseOrder && !theirOrders.some((o) => o.id === workOrderId) ? ERROR_MESSAGES.WORK_ORDER_REQUIRED : undefined,
  };
  const invalid = Object.values(headErr).some(Boolean) || rows.some((r) => Object.values(rowErr(r)).some(Boolean));
  const setRow = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const save = useMutation({
    retry: false,
    mutationFn: () =>
      api<{ slipId: string; movements: unknown[] }>('/api/stock/issue-slips', {
        method: 'POST',
        body: {
          projectId,
          date,
          ...(contractorId ? { contractorId } : {}),
          ...(contractorId && chooseOrder ? { workOrderId } : {}),
          note: note.trim() || null,
          requestId: requestId.current,
          expectedOperatorId: me!.id,
          lines: rows.map((r) => ({ itemId: r.itemId, qty: r.qty.trim() })),
        },
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: STOCK_KEY });
      toast.success(rows.length === 1 ? 'Issued 1 item' : `Issued ${rows.length} items on one slip`);
      void navigate({ to: STOCK_PATH });
    },
    onError: (error) => {
      // A refusal (short stock, a closed order) saved nothing: the next try is a new request.
      if (error instanceof ApiError && [400, 403, 409, 422].includes(error.status)) requestId.current = crypto.randomUUID();
    },
  });

  const loadError = [projects, balances].find((q) => q.error && q.data === undefined)?.error;
  if (loadError) return <ErrorBanner error={loadError} />;
  if (!projects.data || !balances.data || !me) return <LoadingState />;
  /** Any change clears the last refusal: the next press is a new try. */
  const touch = () => save.reset();

  return (
    <form
      noValidate
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (!invalid && !save.isPending) save.mutate();
      }}
    >
      <ErrorBanner error={save.error} />
      <fieldset disabled={save.isPending} className="space-y-5">
        <Card title="Site and contractor">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Site" error={tried ? headErr.projectId : undefined}>
              <Select
                value={projectId}
                aria-invalid={tried && !!headErr.projectId}
                onChange={(e) => {
                  touch();
                  setProjectId(e.target.value);
                  setRows([blank()]);
                  setContractorId('');
                  setWorkOrderId('');
                }}
              >
                <option value="">Choose the site</option>
                {sites.map((p) => (
                  <option key={p.id} value={p.id}>
                    {projectLabel(p)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Date" error={tried ? headErr.date : undefined}>
              <Input type="date" inputSize="lg" max={todayIst()} value={date} onChange={(e) => (touch(), setDate(e.target.value))} />
            </Field>
            <Field
              label="Given to (contractor)"
              className="sm:col-span-2"
              hint={orders.isError ? 'Contractors could not be loaded. The slip can still be issued as direct work.' : 'Once for the whole slip. The daily report starts with this split.'}
            >
              <Select value={contractorId} disabled={!projectId} onChange={(e) => {
                  touch();
                  setContractorId(e.target.value);
                  setWorkOrderId('');
                }}>
                <option value="">Direct work (no contractor)</option>
                {contractors.map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </Select>
            </Field>
            {chooseOrder && (
              <Field label="For which work order?" className="sm:col-span-2" error={tried ? headErr.workOrderId : undefined}>
                <Select value={workOrderId} aria-invalid={tried && !!headErr.workOrderId} onChange={(e) => (touch(), setWorkOrderId(e.target.value))}>
                  <option value="">Choose the work order</option>
                  {theirOrders.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.docNo} {o.title}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <Field label="Used for (optional)" className="sm:col-span-2">
              <Input inputSize="lg" maxLength={300} value={note} placeholder="e.g. Slab, 1st floor" onChange={(e) => (touch(), setNote(e.target.value))} />
            </Field>
          </div>
        </Card>

        <Card title="Items" description="Each item once, with the quantity taken.">
          <ul className="space-y-4">
            {rows.map((r, idx) => {
              const n = idx + 1;
              const b = balanceOf(r.itemId);
              const err: Partial<ReturnType<typeof rowErr>> = tried ? rowErr(r) : {};
              return (
                <li key={r.key} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 sm:grid-cols-[minmax(0,1fr)_10rem_auto] sm:items-end">
                  <Field label={`Item ${n}`} error={err.itemId} className="col-span-2 sm:col-span-1" hint={b ? `${qtyUnit(b.qty, b.uom)} at site` : undefined}>
                    <Select aria-label={`Line ${n} item`} value={r.itemId} disabled={!projectId} aria-invalid={!!err.itemId} onChange={(e) => (touch(), setRow(r.key, { itemId: e.target.value }))}>
                      <option value="">{projectId ? 'Choose the item' : 'Choose the site first'}</option>
                      {items.map((i) => (
                        <option key={i.itemId} value={i.itemId}>
                          {i.itemName}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label={b ? `Quantity (${b.uom})` : 'Quantity'} error={err.qty}>
                    <Input
                      inputMode="decimal"
                      inputSize="lg"
                      className="text-right text-lg font-semibold tabular-nums"
                      aria-label={`Line ${n} quantity`}
                      aria-invalid={!!err.qty}
                      value={r.qty}
                      onChange={(e) => (touch(), setRow(r.key, { qty: e.target.value }))}
                    />
                  </Field>
                  {rows.length > 1 && (
                    <IconButton icon={Trash2} label={`Remove line ${n}`} className="self-end" onClick={() => (touch(), setRows((rs) => rs.filter((o) => o.key !== r.key)))} />
                  )}
                </li>
              );
            })}
          </ul>
          {rows.length < MAX_LINES && (
            <Button type="button" variant="secondary" icon={Plus} className="mt-4" disabled={!projectId} onClick={() => (touch(), setRows((rs) => [...rs, blank()]))}>
              Add item
            </Button>
          )}
        </Card>
      </fieldset>

      <StickyBar>
        <div className="flex items-center justify-end gap-2">
          <Button type="submit" icon={Hammer} loading={save.isPending}>
            Issue material
          </Button>
        </div>
      </StickyBar>
    </form>
  );
}
