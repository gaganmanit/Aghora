import { can, formatINR, plotAreaSqft, unitBulkSchema, unitCreateSchema, UNIT_KIND_LABEL, UNIT_KINDS, UNIT_STATUS_LABEL, UNIT_STATUSES, type UnitKind, type UnitStatus } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Building2, Compass, Grid3x3, Layers, List, Pencil, Plus, Ruler, Rows3, Tag, UserRound } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import {
  Button,
  Callout,
  Checkbox,
  cn,
  DataTable,
  DetailList,
  Drawer,
  EmptyState,
  Field,
  formatDate,
  Input,
  LoadingState,
  PageHeader,
  SegmentedTabs,
  Select,
  StatCard,
  Tabs,
  Textarea,
  toast,
  type Column,
} from '../../components/ui';
import { projectLabel, useProjects } from '../../masterData';
import { BookUnitDrawer } from './BookUnitDrawer';
import { areaText, fieldErrors, orNull } from './form';
import { UNIT_DOT, UNIT_TILE, UnitStatusBadge } from './parts';
import { compactINR, leadKey, sqft, UNITS_KEY, type LeadDetail, type UnitRow } from './types';

type Tab = 'all' | UnitStatus;
type View = 'grid' | 'list';

/** Unit inventory of a development project: a colour-coded floor grid or a list, booking from a unit. */
export function UnitsPage({ projectId: initialProject, leadId }: { projectId?: string; leadId?: string }) {
  const me = useMe().data;
  const navigate = useNavigate();
  const projectsQ = useProjects();
  const developments = (projectsQ.data ?? []).filter((p) => p.type === 'development' && p.status === 'active');
  const projectId = initialProject && developments.some((p) => p.id === initialProject) ? initialProject : developments[0]?.id;
  const [tab, setTab] = useState<Tab>('all');
  const [view, setView] = useState<View>('grid');
  const [open, setOpen] = useState<UnitRow | null>(null);
  const [mode, setMode] = useState<'view' | 'edit' | 'book'>('view');
  const [adding, setAdding] = useState<'one' | 'bulk' | null>(null);
  const list = useQuery({ queryKey: [...UNITS_KEY, projectId ?? ''], queryFn: () => api<UnitRow[]>(`/api/units?projectId=${projectId}`), enabled: !!projectId });
  const lead = useQuery({ queryKey: leadKey(leadId ?? ''), queryFn: () => api<LeadDetail>(`/api/leads/${leadId}`), enabled: !!leadId });
  const canManage = !!me && can(me.role, 'units.manage');
  const canBook = !!me && can(me.role, 'bookings.manage');

  const units = list.data ?? [];
  // Units kept for the landowners are not stock for sale (Pass 7, 2.7).
  const forSale = (u: UnitRow) => u.share !== 'landowner';
  const count = (s: UnitStatus) => units.filter((u) => u.status === s && (s !== 'available' || forSale(u))).length;
  const rows = tab === 'all' ? units : units.filter((u) => u.status === tab);
  const availableValue = units.filter((u) => u.status === 'available' && forSale(u)).reduce((s, u) => s + u.listPricePaise, 0);
  const landownerCount = units.filter((u) => !forSale(u)).length;
  const soldValue = units.filter((u) => u.status === 'booked' || u.status === 'sold').reduce((s, u) => s + (u.agreementValuePaise ?? 0), 0);

  const show = (u: UnitRow, m: 'view' | 'book' = 'view') => {
    setOpen(u);
    setMode(m);
  };
  const setProject = (id: string) => void navigate({ to: '/units', search: { projectId: id, ...(leadId ? { leadId } : {}) } });

  const columns: Column<UnitRow>[] = [
    {
      header: 'Unit',
      cell: (u) => (
        <div>
          <p className="font-medium text-slate-900">{u.unitNo}</p>
          <p className="text-label text-slate-500">{[u.block && `Block ${u.block}`, u.floor && `Floor ${u.floor}`].filter(Boolean).join(' · ') || '—'}</p>
        </div>
      ),
    },
    { header: 'Type', cell: (u) => u.unitType },
    { header: 'Area', numeric: true, cell: (u) => sqft(u.areaSqft) },
    { header: 'Facing', hideOnSmall: true, cell: (u) => u.facing ?? '—' },
    { header: 'List price', numeric: true, cell: (u) => formatINR(u.listPricePaise) },
    { header: 'Buyer', hideOnSmall: true, cell: (u) => (u.buyerName ? <span className="text-slate-800">{u.buyerName}</span> : <span className="text-slate-300">—</span>) },
    { header: 'Status', cell: (u) => (u.share === 'landowner' ? <span className="text-label font-medium text-amber-800">{LANDOWNER_LABEL}</span> : <UnitStatusBadge status={u.status} />) },
  ];

  const actions = canManage && projectId && (
    <>
      <Button variant="secondary" icon={Rows3} onClick={() => setAdding('bulk')}>
        Add a block
      </Button>
      <Button icon={Plus} onClick={() => setAdding('one')}>
        Add unit
      </Button>
    </>
  );

  return (
    <div>
      <PageHeader title="Units" description="Inventory of our own and JV developments: what is free, held on a token, booked or sold." actions={actions} />
      <ErrorBanner error={projectsQ.error ?? list.error} />
      {projectsQ.data && developments.length === 0 ? (
        <EmptyState icon={Building2} title="No development projects yet" description="Add a project of type Development in Masters; its units are listed here." />
      ) : (
        <>
          {lead.data && (
            <Callout tone="info" title={`Booking for ${lead.data.name}`} className="mb-4">
              <p>Choose an available unit to pre-book it for this lead.</p>
            </Callout>
          )}
          <div className="mb-4 flex flex-wrap items-end gap-3">
            <Field label="Project" className="w-full sm:w-80">
              <Select value={projectId ?? ''} onChange={(e) => setProject(e.target.value)}>
                {developments.map((p) => (
                  <option key={p.id} value={p.id}>
                    {projectLabel(p)}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard label="Available" icon={Building2} tone="green" loading={!list.data} value={count('available')} sub={`${compactINR(availableValue)} at list price${landownerCount ? ` · ${landownerCount} kept for the landowners` : ''}`} />
            <StatCard label="Held on token" icon={Tag} tone="amber" loading={!list.data} value={count('held')} sub="Pre-bookings awaiting agreement" />
            <StatCard label="Booked" icon={UserRound} tone="blue" loading={!list.data} value={count('booked')} sub="Agreement executed" />
            <StatCard label="Sold" icon={Layers} tone="violet" loading={!list.data} value={count('sold')} sub={`${compactINR(soldValue)} booked and sold`} />
          </div>

          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
            <Tabs
              label="Status"
              className="mb-0 min-w-0 basis-full lg:basis-0 lg:flex-1"
              value={tab}
              onChange={setTab}
              tabs={[{ id: 'all' as Tab, label: 'All', count: units.length }, ...UNIT_STATUSES.map((s) => ({ id: s as Tab, label: UNIT_STATUS_LABEL[s], count: count(s) }))]}
            />
            <SegmentedTabs
              label="View"
              value={view}
              onChange={setView}
              tabs={[
                { id: 'grid', label: 'Floor grid', icon: Grid3x3 },
                { id: 'list', label: 'List', icon: List },
              ]}
            />
          </div>

          {!list.data ? (
            <LoadingState />
          ) : units.length === 0 ? (
            <EmptyState
              icon={Building2}
              title="No units in this project yet"
              description={canManage ? 'Add units one at a time, or a whole block floor by floor.' : 'A manager adds the units of a project.'}
              action={
                canManage ? (
                  <Button icon={Rows3} onClick={() => setAdding('bulk')}>
                    Add a block
                  </Button>
                ) : undefined
              }
            />
          ) : view === 'grid' ? (
            <UnitGrid units={rows} onOpen={show} />
          ) : (
            <DataTable
              columns={columns}
              rows={rows}
              rowKey={(u) => u.id}
              onRowClick={(u) => show(u)}
              empty={{ icon: Building2, title: 'No units here', description: 'Try another status.' }}
              mobileCard={(u) => (
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="font-medium text-slate-900">
                      {u.unitNo} · {u.unitType}
                    </p>
                    <p className="text-label text-slate-500">
                      {sqft(u.areaSqft)} · {formatINR(u.listPricePaise)}
                    </p>
                    {u.buyerName && <p className="text-label text-slate-600">{u.buyerName}</p>}
                  </div>
                  <UnitStatusBadge status={u.status} size="sm" />
                </div>
              )}
            />
          )}
          <Legend />
        </>
      )}

      {open && mode === 'view' && (
        <UnitDrawer
          unit={open}
          canBook={canBook}
          canEdit={canManage}
          leadName={lead.data?.name}
          onBook={() => setMode('book')}
          onEdit={() => setMode('edit')}
          onClose={() => setOpen(null)}
        />
      )}
      {open && mode === 'book' && <BookUnitDrawer unit={open} leadId={leadId} onClose={() => setOpen(null)} />}
      {open && mode === 'edit' && <UnitFormDrawer projectId={open.projectId} unit={open} onClose={() => setOpen(null)} />}
      {adding === 'one' && projectId && <UnitFormDrawer projectId={projectId} onClose={() => setAdding(null)} />}
      {adding === 'bulk' && projectId && <BulkUnitsDrawer projectId={projectId} existing={units} onClose={() => setAdding(null)} />}
    </div>
  );
}

function Legend() {
  return (
    <ul className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-label text-slate-600" aria-label="Legend">
      {UNIT_STATUSES.map((s) => (
        <li key={s} className="flex items-center gap-1.5">
          <span className={cn('size-2.5 rounded-full', UNIT_DOT[s])} aria-hidden="true" />
          {UNIT_STATUS_LABEL[s]}
        </li>
      ))}
    </ul>
  );
}

const floorRank = (f: string | null) => (f == null ? 999 : /^g/i.test(f) ? 0 : Number.isFinite(Number(f)) ? Number(f) : 500);

/** Blocks side by side, floors top-down, units left to right. */
function UnitGrid({ units, onOpen }: { units: UnitRow[]; onOpen: (u: UnitRow, m?: 'view' | 'book') => void }) {
  const blocks = useMemo(() => {
    const byBlock = new Map<string, Map<string, UnitRow[]>>();
    for (const u of units) {
      const b = u.block ?? '';
      const f = u.floor ?? '';
      if (!byBlock.has(b)) byBlock.set(b, new Map());
      const floors = byBlock.get(b)!;
      floors.set(f, [...(floors.get(f) ?? []), u]);
    }
    return [...byBlock.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([block, floors]) => ({
        block,
        floors: [...floors.entries()]
          .sort(([a], [b]) => floorRank(b || null) - floorRank(a || null))
          .map(([floor, us]) => ({ floor, units: us.sort((x, y) => x.unitNo.localeCompare(y.unitNo, 'en', { numeric: true })) })),
      }));
  }, [units]);
  if (units.length === 0) return <EmptyState icon={Building2} title="No units here" description="Try another status." />;
  return (
    <div className="grid gap-4 2xl:grid-cols-2">
      {blocks.map(({ block, floors }) => (
        <section key={block} aria-label={block ? `Block ${block}` : 'Units'} className="rounded-xl border border-slate-200 bg-white p-4 shadow-card">
          <h2 className="mb-3 text-sm font-semibold text-slate-900">{block ? `Block ${block}` : 'Units'}</h2>
          <div className="space-y-2">
            {floors.map(({ floor, units: us }) => (
              <div key={floor} className="flex items-stretch gap-2">
                <span className="flex w-10 shrink-0 items-center justify-center rounded-md bg-slate-50 text-label font-medium text-slate-500" title={floor ? `Floor ${floor}` : undefined}>
                  {floor === '' ? '—' : /^g$/i.test(floor) ? 'G' : `F${floor}`}
                </span>
                <div className="grid min-w-0 flex-1 grid-cols-2 gap-2 sm:grid-cols-4">
                  {us.map((u) => (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => onOpen(u)}
                      aria-label={`Unit ${u.unitNo}, ${u.unitType}, ${UNIT_STATUS_LABEL[u.status]}${u.share === 'landowner' ? ", landowners' share" : ''}`}
                      className={cn('min-w-0 rounded-lg border px-2.5 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none', UNIT_TILE[u.status])}
                    >
                      <span className="flex items-center justify-between gap-1">
                        <span className="truncate text-sm font-semibold">{u.unitNo}</span>
                        <span className={cn('size-2 shrink-0 rounded-full', UNIT_DOT[u.status])} aria-hidden="true" />
                      </span>
                      <span className="flex items-baseline justify-between gap-1 text-label opacity-80">
                        <span className="truncate">{u.unitType}</span>
                        <span className="shrink-0 tabular-nums">{Number(u.areaSqft).toLocaleString('en-IN')} ft²</span>
                      </span>
                      <span className="block truncate text-label font-medium tabular-nums">{u.share === 'landowner' ? LANDOWNER_LABEL : (u.buyerName ?? compactINR(u.listPricePaise))}</span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function UnitDrawer({
  unit,
  canBook,
  canEdit,
  leadName,
  onBook,
  onEdit,
  onClose,
}: {
  unit: UnitRow;
  canBook: boolean;
  canEdit: boolean;
  leadName?: string;
  onBook: () => void;
  onEdit: () => void;
  onClose: () => void;
}) {
  const available = unit.status === 'available';
  const landowner = unit.share === 'landowner';
  return (
    <Drawer
      title={`Unit ${unit.unitNo}`}
      description={`${unit.unitType} · ${unit.projectName}`}
      onClose={onClose}
      footer={
        <>
          {available && canEdit && (
            <Button variant="secondary" icon={Pencil} onClick={onEdit}>
              Edit
            </Button>
          )}
          {available && canBook && !landowner && (
            <Button icon={Building2} onClick={onBook}>
              {leadName ? `Book for ${leadName}` : 'Book this unit'}
            </Button>
          )}
          {!available && unit.bookingId && (
            <Link to="/bookings/$id" params={{ id: unit.bookingId }} className="inline-flex min-h-11 items-center rounded-lg bg-blue-600 px-4 text-sm font-medium text-white hover:bg-blue-700 md:min-h-9">
              Open booking {unit.bookingNo}
            </Link>
          )}
        </>
      }
    >
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <UnitStatusBadge status={unit.status} />
          {unit.holdUntil && unit.status === 'held' && <span className="text-label text-slate-500">Held until {formatDate(unit.holdUntil)}</span>}
        </div>
        {landowner && (
          <Callout tone="warning">
            <p>{LANDOWNER_LABEL}. This unit is kept for the landowners and is not for sale.</p>
            {unit.landownerNote && <p className="mt-1 whitespace-pre-wrap">{unit.landownerNote}</p>}
          </Callout>
        )}
        <div className="rounded-xl border border-slate-200">
          <DetailList
            columns={2}
            items={[
              { label: 'Saleable area', icon: Ruler, value: sqft(unit.areaSqft), sub: unit.carpetAreaSqft ? `Carpet ${sqft(unit.carpetAreaSqft)}` : undefined },
              { label: 'Location', icon: Layers, value: [unit.block && `Block ${unit.block}`, unit.floor && `Floor ${unit.floor}`].filter(Boolean).join(', ') || '—' },
              { label: 'Facing', icon: Compass, value: unit.facing ?? '—' },
              // Pass 13, 2.7: a plot's sides, road and khasra number.
              unit.kind === 'plot' && {
                label: 'Plot',
                icon: Ruler,
                value: unit.plotLengthFt && unit.plotBreadthFt ? `${Number(unit.plotLengthFt)} × ${Number(unit.plotBreadthFt)} ft` : '—',
                sub: [unit.roadWidthFt && `${Number(unit.roadWidthFt)} ft road`, unit.corner && 'Corner', unit.khasraNo && `Khasra ${unit.khasraNo}`].filter(Boolean).join(' · ') || undefined,
              },
              { label: 'Rate', icon: Tag, value: `${formatINR(unit.ratePaise)}/sq ft`, sub: unit.otherChargesPaise ? `+ ${formatINR(unit.otherChargesPaise)} other charges` : undefined },
              { label: 'List price (before GST)', value: formatINR(unit.listPricePaise), wide: true },
              unit.buyerName && { label: 'Buyer', icon: UserRound, value: unit.buyerName, sub: unit.agreementValuePaise ? `Agreement ${formatINR(unit.agreementValuePaise)}` : undefined, wide: true },
              unit.notes && { label: 'Notes', value: <span className="font-normal whitespace-pre-wrap">{unit.notes}</span>, wide: true },
            ]}
          />
        </div>
        {!available && canEdit && <p className="text-label text-slate-500">A held, booked or sold unit cannot be edited; its price is fixed by the booking.</p>}
      </div>
    </Drawer>
  );
}

interface UnitDraft {
  unitNo: string;
  unitType: string;
  block: string;
  floor: string;
  area: string;
  carpet: string;
  ratePaise: number | null;
  otherPaise: number | null;
  facing: string;
  notes: string;
  landowner: boolean;
  landownerNote: string;
  /** Pass 13, 2.7: flat, house, plot or shop, and a plot's sides, road, corner and khasra number. */
  kind: UnitKind;
  length: string;
  breadth: string;
  road: string;
  corner: boolean;
  khasra: string;
}

/** Pass 13, 2.7: a plot's area from its two sides, when both are numbers; else null. */
function plotArea(length: string, breadth: string): string | null {
  try {
    return length.trim() && breadth.trim() ? plotAreaSqft(areaText(length), areaText(breadth)) : null;
  } catch {
    return null;
  }
}

const LANDOWNER_LABEL = "Landowners' share";

function UnitFormDrawer({ projectId, unit, onClose }: { projectId: string; unit?: UnitRow; onClose: () => void }) {
  const qc = useQueryClient();
  const [d, setD] = useState<UnitDraft>({
    unitNo: unit?.unitNo ?? '',
    unitType: unit?.unitType ?? '',
    block: unit?.block ?? '',
    floor: unit?.floor ?? '',
    area: unit ? String(Number(unit.areaSqft)) : '',
    carpet: unit?.carpetAreaSqft ? String(Number(unit.carpetAreaSqft)) : '',
    ratePaise: unit?.ratePaise ?? null,
    otherPaise: unit?.otherChargesPaise ?? 0,
    facing: unit?.facing ?? '',
    notes: unit?.notes ?? '',
    landowner: unit?.share === 'landowner',
    landownerNote: unit?.landownerNote ?? '',
    kind: unit?.kind ?? 'flat',
    length: unit?.plotLengthFt ? String(Number(unit.plotLengthFt)) : '',
    breadth: unit?.plotBreadthFt ? String(Number(unit.plotBreadthFt)) : '',
    road: unit?.roadWidthFt ? String(Number(unit.roadWidthFt)) : '',
    corner: unit?.corner ?? false,
    khasra: unit?.khasraNo ?? '',
  });
  const [tried, setTried] = useState(false);
  const set = (p: Partial<UnitDraft>) => setD((x) => ({ ...x, ...p }));
  const plot = d.kind === 'plot';
  // A plot with both sides has its area worked out; the area box then only shows it.
  const sidesArea = plot ? plotArea(d.length, d.breadth) : null;
  const fields = {
    unitNo: d.unitNo.trim().toUpperCase(),
    unitType: d.unitType.trim(),
    block: orNull(d.block.toUpperCase()),
    floor: orNull(d.floor),
    ...(sidesArea ? {} : { areaSqft: areaText(d.area) }),
    carpetAreaSqft: orNull(areaText(d.carpet)),
    ratePaise: d.ratePaise ?? 0,
    otherChargesPaise: d.otherPaise ?? 0,
    facing: orNull(d.facing),
    notes: orNull(d.notes),
    kind: d.kind,
    plotLengthFt: plot ? orNull(areaText(d.length)) : null,
    plotBreadthFt: plot ? orNull(areaText(d.breadth)) : null,
    roadWidthFt: plot ? orNull(areaText(d.road)) : null,
    corner: plot && d.corner,
    khasraNo: plot ? orNull(d.khasra) : null,
  };
  const areaShown = sidesArea ?? fields.areaSqft ?? '';
  // The landowners' share is set on an existing unit (owner or manager, while it is available).
  const shareFields = unit?.share !== undefined || d.landowner ? { share: d.landowner ? ('landowner' as const) : ('sale' as const), landownerNote: d.landowner ? orNull(d.landownerNote) : null } : {};
  const parsed = unitCreateSchema.safeParse({ projectId, ...fields });
  const errors = tried ? fieldErrors(parsed.error) : {};
  const price = parsed.success ? Math.round(Number(areaShown) * (fields.ratePaise / 100)) * 100 + fields.otherChargesPaise : null;
  const save = useMutation({
    mutationFn: () => (unit ? api(`/api/units/${unit.id}`, { method: 'PATCH', body: { ...fields, ...shareFields } }) : api('/api/units', { method: 'POST', body: { projectId, ...fields } })),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: UNITS_KEY });
      toast.success(unit ? `Unit ${fields.unitNo} saved` : `Unit ${fields.unitNo} added`);
      onClose();
    },
  });
  return (
    <Drawer
      title={unit ? `Edit unit ${unit.unitNo}` : 'Add a unit'}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="unit-form" loading={save.isPending}>
            {unit ? 'Save unit' : 'Add unit'}
          </Button>
        </>
      }
    >
      <form
        id="unit-form"
        noValidate
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (parsed.success) save.mutate();
        }}
      >
        <div className="sm:col-span-2">
          <ErrorBanner error={save.error} />
        </div>
        <Field label="Unit number" required error={errors.unitNo}>
          <Input value={d.unitNo} className="uppercase" maxLength={30} placeholder="A-101" onChange={(e) => set({ unitNo: e.target.value })} />
        </Field>
        <Field label="Type" required error={errors.unitType}>
          <Input value={d.unitType} maxLength={40} placeholder="2BHK" list="unit-types" onChange={(e) => set({ unitType: e.target.value })} />
        </Field>
        <Field label="Block" error={errors.block}>
          <Input value={d.block} className="uppercase" maxLength={30} onChange={(e) => set({ block: e.target.value })} />
        </Field>
        <Field label="Floor" error={errors.floor} hint="G for ground">
          <Input value={d.floor} maxLength={20} onChange={(e) => set({ floor: e.target.value })} />
        </Field>
        <Field label="Kind" required error={errors.kind}>
          <Select value={d.kind} onChange={(e) => set({ kind: e.target.value as UnitKind })}>
            {UNIT_KINDS.map((k) => (
              <option key={k} value={k}>
                {UNIT_KIND_LABEL[k]}
              </option>
            ))}
          </Select>
        </Field>
        {plot && (
          <>
            <Field label="Length (ft)" error={errors.plotLengthFt}>
              <Input inputMode="decimal" value={d.length} onChange={(e) => set({ length: e.target.value })} />
            </Field>
            <Field label="Breadth (ft)" error={errors.plotBreadthFt}>
              <Input inputMode="decimal" value={d.breadth} onChange={(e) => set({ breadth: e.target.value })} />
            </Field>
            <Field label="Road width (ft)" error={errors.roadWidthFt}>
              <Input inputMode="decimal" value={d.road} onChange={(e) => set({ road: e.target.value })} />
            </Field>
            <Field label="Khasra number" error={errors.khasraNo}>
              <Input value={d.khasra} maxLength={60} placeholder="112/3" onChange={(e) => set({ khasra: e.target.value })} />
            </Field>
            <div className="sm:col-span-2">
              <Checkbox label="Corner plot" checked={d.corner} onChange={(e) => set({ corner: e.target.checked })} />
            </div>
          </>
        )}
        <Field label={plot ? 'Plot area (sq ft)' : 'Saleable area (sq ft)'} required error={errors.areaSqft} hint={sidesArea ? 'Length × breadth' : undefined}>
          <Input inputMode="decimal" value={sidesArea ?? d.area} readOnly={!!sidesArea} onChange={(e) => set({ area: e.target.value })} />
        </Field>
        <Field label="Carpet area (sq ft)" hint="As per RERA" error={errors.carpetAreaSqft}>
          <Input inputMode="decimal" value={d.carpet} onChange={(e) => set({ carpet: e.target.value })} />
        </Field>
        <Field label="Rate per sq ft (₹)" required error={errors.ratePaise}>
          <MoneyInput value={d.ratePaise} invalid={!!errors.ratePaise} onChange={(v) => set({ ratePaise: v })} />
        </Field>
        <Field label="Other charges (₹)" hint="Parking, club, power backup. Not stamp duty or registry: add those on the booking under Paid for the buyer." error={errors.otherChargesPaise}>
          <MoneyInput value={d.otherPaise} onChange={(v) => set({ otherPaise: v })} />
        </Field>
        <Field label="Facing" error={errors.facing}>
          <Input value={d.facing} maxLength={30} onChange={(e) => set({ facing: e.target.value })} />
        </Field>
        <div className="flex items-end">
          <p className="w-full rounded-lg bg-slate-50 px-3 py-2.5 text-sm text-slate-600">
            List price <span className="float-right font-semibold text-slate-900 tabular-nums">{price != null ? formatINR(price) : '—'}</span>
          </p>
        </div>
        <Field label="Notes" className="sm:col-span-2">
          <Textarea rows={2} value={d.notes} maxLength={500} onChange={(e) => set({ notes: e.target.value })} />
        </Field>
        {unit && (
          <div className="sm:col-span-2">
            <Checkbox
              label="Keep for the landowners"
              description="Their share under the JV agreement. It cannot be booked or sold."
              checked={d.landowner}
              onChange={(e) => set({ landowner: e.target.checked })}
            />
            {d.landowner && (
              <Field label="Landowner note" hint="Optional. For example, the schedule in the JV agreement.">
                <Input value={d.landownerNote} maxLength={300} onChange={(e) => set({ landownerNote: e.target.value })} />
              </Field>
            )}
          </div>
        )}
        <datalist id="unit-types">
          {['1BHK', '2BHK', '3BHK', '4BHK duplex', 'Row house', 'Plot', 'Shop'].map((t) => (
            <option key={t} value={t} />
          ))}
        </datalist>
      </form>
    </Drawer>
  );
}

/** Adds a block in one go: floors × units per floor, numbered A-101, A-102 … with one type, area and rate. */
function BulkUnitsDrawer({ projectId, existing, onClose }: { projectId: string; existing: UnitRow[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [block, setBlock] = useState('');
  const [fromFloor, setFrom] = useState('1');
  const [toFloor, setTo] = useState('4');
  const [perFloor, setPer] = useState('4');
  const [unitType, setType] = useState('2BHK');
  const [area, setArea] = useState('');
  const [carpet, setCarpet] = useState('');
  const [rate, setRate] = useState<number | null>(null);
  const [floorRise, setRise] = useState<number | null>(0);
  const [other, setOther] = useState<number | null>(0);
  const [tried, setTried] = useState(false);

  const f0 = Number.parseInt(fromFloor, 10);
  const f1 = Number.parseInt(toFloor, 10);
  const n = Number.parseInt(perFloor, 10);
  const shapeOk = Number.isInteger(f0) && Number.isInteger(f1) && f0 >= 0 && f1 >= f0 && f1 - f0 < 60 && Number.isInteger(n) && n >= 1 && n <= 40;
  const b = block.trim().toUpperCase();
  const unitsBody = shapeOk
    ? Array.from({ length: f1 - f0 + 1 }, (_, i) => f0 + i).flatMap((floor) =>
        Array.from({ length: n }, (_, k) => ({
          unitNo: `${b ? `${b}-` : ''}${floor === 0 ? 'G' : floor}${String(k + 1).padStart(2, '0')}`,
          unitType: unitType.trim(),
          block: b || null,
          floor: floor === 0 ? 'G' : String(floor),
          areaSqft: areaText(area),
          carpetAreaSqft: orNull(areaText(carpet)),
          ratePaise: (rate ?? 0) + Math.max(0, floor - Math.max(f0, 1)) * (floorRise ?? 0),
          otherChargesPaise: other ?? 0,
        })),
      )
    : [];
  const parsed = unitBulkSchema.safeParse({ projectId, units: unitsBody });
  const clashes = unitsBody.filter((u) => existing.some((e) => e.unitNo.toUpperCase() === u.unitNo)).map((u) => u.unitNo);
  const errs = tried ? fieldErrors(parsed.error) : {};
  const firstUnitError = Object.entries(errs).find(([k]) => k.startsWith('units.0.'));
  const errors: Record<string, string> = {};
  if (firstUnitError) errors[firstUnitError[0].replace('units.0.', '')] = firstUnitError[1];
  if (tried && !shapeOk) errors.shape = 'Check the floors and units per floor';
  if (tried && clashes.length) errors.shape = `Already in the project: ${clashes.slice(0, 4).join(', ')}${clashes.length > 4 ? '…' : ''}`;
  const ok = parsed.success && shapeOk && clashes.length === 0;
  const save = useMutation({
    mutationFn: () => api<{ created: number }>('/api/units/bulk', { method: 'POST', body: { projectId, units: unitsBody } }),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: UNITS_KEY });
      toast.success(`${r.created} units added`);
      onClose();
    },
  });
  return (
    <Drawer
      title="Add a block of units"
      description="Numbered by floor: block A, floor 1, unit 2 becomes A-102."
      width="lg"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="bulk-units-form" loading={save.isPending}>
            {unitsBody.length ? `Add ${unitsBody.length} units` : 'Add units'}
          </Button>
        </>
      }
    >
      <form
        id="bulk-units-form"
        noValidate
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (ok) save.mutate();
        }}
      >
        <ErrorBanner error={save.error} />
        <div className="grid gap-4 sm:grid-cols-4">
          <Field label="Block" hint="Blank for none">
            <Input value={block} className="uppercase" maxLength={10} onChange={(e) => setBlock(e.target.value)} />
          </Field>
          <Field label="From floor" hint="0 for ground">
            <Input inputMode="numeric" value={fromFloor} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="To floor">
            <Input inputMode="numeric" value={toFloor} onChange={(e) => setTo(e.target.value)} />
          </Field>
          <Field label="Units per floor">
            <Input inputMode="numeric" value={perFloor} onChange={(e) => setPer(e.target.value)} />
          </Field>
        </div>
        {errors.shape && <p className="-mt-2 text-sm text-red-600">{errors.shape}</p>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Type" required error={errors.unitType}>
            <Input value={unitType} maxLength={40} onChange={(e) => setType(e.target.value)} />
          </Field>
          <Field label="Saleable area (sq ft)" required error={errors.areaSqft}>
            <Input inputMode="decimal" value={area} onChange={(e) => setArea(e.target.value)} />
          </Field>
          <Field label="Carpet area (sq ft)" error={errors.carpetAreaSqft}>
            <Input inputMode="decimal" value={carpet} onChange={(e) => setCarpet(e.target.value)} />
          </Field>
          <Field label="Base rate per sq ft (₹)" required error={errors.ratePaise}>
            <MoneyInput value={rate} invalid={!!errors.ratePaise} onChange={setRate} />
          </Field>
          <Field label="Floor rise per sq ft (₹)" hint="Added for each floor above the first">
            <MoneyInput value={floorRise} onChange={setRise} />
          </Field>
          <Field label="Other charges per unit (₹)">
            <MoneyInput value={other} onChange={setOther} />
          </Field>
        </div>
        {unitsBody.length > 0 && (
          <div>
            <p className="mb-2 text-sm font-medium text-slate-700">
              {unitsBody.length} units: {unitsBody[0]!.unitNo} to {unitsBody.at(-1)!.unitNo}
            </p>
            <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-2">
              {unitsBody.map((u) => (
                <span key={u.unitNo} className={cn('rounded-md px-2 py-0.5 text-label tabular-nums ring-1', clashes.includes(u.unitNo) ? 'bg-red-50 text-red-700 ring-red-200' : 'bg-white text-slate-700 ring-slate-200')}>
                  {u.unitNo}
                </span>
              ))}
            </div>
          </div>
        )}
      </form>
    </Drawer>
  );
}
