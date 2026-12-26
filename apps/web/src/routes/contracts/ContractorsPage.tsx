import { can, CONTRACT_MODEL_LABEL, CONTRACTOR_MODELS, formatINR, TDS_SECTION_LABEL, TDS_SECTIONS, TRADE_LABEL, TRADES, tdsSectionForPan, tdsSectionLabel, type ContractorModel, type TdsSection, type Trade } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Handshake, Landmark, Plus, Scale, ShieldCheck, Wallet } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { PercentInput } from '../../components/PercentInput';
import { Badge, Button, Checkbox, DataTable, Drawer, Field, Input, Money, PageHeader, SearchInput, SegmentedTabs, Select, StatCard, TableToolbar, TabLinks, Textarea, toast, type Column } from '../../components/ui';
import { bpsLabel, docSettings, useSettings } from '../../masterData';
import { CessCard } from './CessCard';
import { ModelBadge, useContractors, useContractsSummary } from './parts';
import { CONTRACTORS_KEY, CONTRACTORS_PATH, contractorKey, NORMS_PATH, type ContractorByTrade, type ContractorDetail, type ContractorProfile, type ContractorRow } from './types';

/** Contractors / Material norms, for the office. */
export function ContractorTabs() {
  return (
    <TabLinks
      label="Contractors"
      links={[
        {
          to: CONTRACTORS_PATH,
          label: 'Contractors',
          icon: Handshake,
          exact: true,
        },
        { to: NORMS_PATH, label: 'Material norms', icon: Scale },
      ]}
    />
  );
}

/** Pass 12, 4.1: the trades picked from the trade list, or null when none is picked. */
export const tradeText = (c: { tradeKeys?: Trade[] }) => (c.tradeKeys?.length ? c.tradeKeys.map((t) => TRADE_LABEL[t]).join(', ') : null);

/** Contractors with what is open with each: work orders, billed value, payable, retention and advance. */
export function ContractorsPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const list = useContractors();
  const summary = useContractsSummary();
  const [q, setQ] = useState('');
  const [model, setModel] = useState<'' | ContractorModel>('');
  const [trade, setTrade] = useState<'' | Trade>('');
  const [creating, setCreating] = useState(false);
  const canManage = !!me && can(me.role, 'contracts.manage');
  // Pass 12, 4.1: contractors who take a trade, with their rates (our cost beside them for owners and managers).
  const byTrade = useQuery({ queryKey: [...CONTRACTORS_KEY, 'trade', trade], queryFn: () => api<ContractorByTrade[]>(`/api/contractors?trade=${trade}`), enabled: canManage && !!trade });
  const rows = (list.data ?? []).filter((c) => (!model || c.model === model) && matches(q, c.name, c.trades, c.trade, c.gstin, tradeText(c)));
  const s = summary.data;

  const columns: Column<ContractorRow>[] = [
    {
      header: 'Contractor',
      cell: (c) => (
        <div className="min-w-48">
          <p className="font-medium text-slate-900">{c.name}</p>
          <p className="mt-0.5 truncate text-label text-slate-500">{[tradeText(c) ?? c.trades ?? c.trade, c.gstin ? `GSTIN ${c.gstin}` : 'Unregistered'].filter(Boolean).join(' · ')}</p>
        </div>
      ),
    },
    { header: 'Model', cell: (c) => <ModelBadge model={c.model} /> },
    {
      header: 'Orders',
      numeric: true,
      hideOnSmall: true,
      cell: (c) => (c.openWorkOrders ? c.openWorkOrders : <span className="text-slate-300">—</span>),
    },
    {
      header: 'Contract value',
      numeric: true,
      hideOnSmall: true,
      cell: (c) => <Money paise={c.workOrderValuePaise ?? 0} muted={!c.workOrderValuePaise} />,
    },
    {
      header: 'Billed',
      numeric: true,
      cell: (c) => <Money paise={c.billedGrossPaise ?? 0} muted={!c.billedGrossPaise} />,
    },
    {
      header: 'Payable',
      numeric: true,
      cell: (c) => (
        <span className="inline-flex flex-col items-end">
          <Money paise={c.payablePaise ?? 0} className="font-medium" muted={!c.payablePaise} />
          {!!c.retentionHeldPaise && (
            <span className="text-label whitespace-nowrap text-slate-500">
              + <Money paise={c.retentionHeldPaise} /> retention
            </span>
          )}
        </span>
      ),
    },
  ];

  const newButton = canManage && (
    <Button icon={Plus} onClick={() => setCreating(true)}>
      New contractor
    </Button>
  );

  return (
    <div>
      <PageHeader title="Contractors" description="Sub-contractors and labour contractors, their rates, orders and running balances." actions={newButton} />
      <ContractorTabs />
      <div className="mb-5 grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
        <StatCard label="Payable to contractors" icon={Wallet} tone="amber" loading={summary.isPending} value={formatINR(s?.contractorPayablePaise ?? 0)} sub="Net of retention and TDS" />
        <StatCard label="Retention held" icon={ShieldCheck} tone="violet" loading={summary.isPending} value={formatINR(s?.retentionHeldPaise ?? 0)} sub="Released after defects liability" />
        <StatCard label="Advances to recover" icon={Landmark} tone="blue" loading={summary.isPending} value={formatINR(s?.advanceOutstandingPaise ?? 0)} sub="Mobilisation advances paid" />
        <StatCard
          label="Active work orders"
          icon={Handshake}
          tone="green"
          loading={summary.isPending}
          value={s?.workOrders.active ?? 0}
          sub={s ? `${formatINR(s.workOrders.activeValuePaise)} contract value` : undefined}
          to="/work-orders"
        />
      </div>
      <CessCard rows={s?.cess} canChange={me?.role === 'owner'} />
      <ErrorBanner error={list.error} />
      {trade ? (
        <TradeContractors trade={trade} onTrade={setTrade} rows={byTrade.data} loading={byTrade.isPending} error={byTrade.error} onOpen={(id) => void navigate({ to: '/contractors/$id', params: { id } })} />
      ) : (
      <DataTable
        label="Contractors"
        columns={columns}
        rows={rows}
        rowKey={(c) => c.id}
        loading={list.isPending}
        onRowClick={(c) => void navigate({ to: '/contractors/$id', params: { id: c.id } })}
        pageSize={25}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search name, trade or GSTIN" label="Search contractors" />
            <Select aria-label="Contract model" wrapperClassName="min-w-0 flex-1 sm:w-56 sm:flex-none" value={model} onChange={(e) => setModel(e.target.value as '' | ContractorModel)}>
              <option value="">All models</option>
              {CONTRACTOR_MODELS.map((m) => (
                <option key={m} value={m}>
                  {CONTRACT_MODEL_LABEL[m]}
                </option>
              ))}
            </Select>
            {canManage && <TradeSelect value={trade} onChange={setTrade} />}
          </TableToolbar>
        }
        empty={
          q || model
            ? {
                icon: Handshake,
                title: 'No contractors match',
                description: 'Try another search or model.',
              }
            : {
                icon: Handshake,
                title: 'No contractors yet',
                description: 'Add the sub-contractors and labour contractors who work on your sites.',
                action: newButton,
              }
        }
        mobileCard={(c) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[15px] font-medium text-slate-900">{c.name}</p>
              <p className="mt-0.5 truncate text-label text-slate-500">{tradeText(c) ?? c.trades ?? c.trade ?? 'No trade set'}</p>
              <div className="mt-1.5">
                <ModelBadge model={c.model} />
              </div>
            </div>
            <div className="shrink-0 text-right">
              <Money paise={c.payablePaise ?? 0} className="text-[15px] font-semibold text-slate-900" />
              <p className="text-label text-slate-500">payable</p>
            </div>
          </div>
        )}
      />
      )}
      {creating && (
        <ContractorDrawer
          onClose={() => setCreating(false)}
          onSaved={(c) => {
            setCreating(false);
            void navigate({ to: '/contractors/$id', params: { id: c.id } });
          }}
        />
      )}
    </div>
  );
}

const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

/**
 * New contractor (party and contract profile together), or the profile of an existing one:
 * how they are paid, trades, default retention and the TDS section (from the PAN unless set).
 */
export function ContractorDrawer({ contractor, onClose, onSaved }: { contractor?: ContractorDetail; onClose: () => void; onSaved: (c: ContractorDetail) => void }) {
  const qc = useQueryClient();
  const settings = useSettings();
  const tdsRates = docSettings(settings.data).tdsSections;
  const p: Partial<ContractorProfile> = contractor?.profile ?? {};
  const [name, setName] = useState(contractor?.name ?? '');
  const [phone, setPhone] = useState(contractor?.phone ?? '');
  const [gstin, setGstin] = useState(contractor?.gstin ?? '');
  const [pan, setPan] = useState(contractor?.pan ?? '');
  const [address, setAddress] = useState(contractor?.address ?? '');
  const [trade, setTrade] = useState(contractor?.trade ?? '');
  const [model, setModel] = useState<ContractorModel>(p.model ?? 'sqft_rate');
  const [trades, setTrades] = useState(p.trades ?? '');
  const [tradeKeys, setTradeKeys] = useState<Trade[]>(p.tradeKeys ?? []);
  const [retention, setRetention] = useState<number | null>(p.defaultRetentionBps ?? 500);
  const [tds, setTds] = useState<TdsSection | ''>(p.tdsSection ?? '');
  const [notes, setNotes] = useState(p.notes ?? '');
  const [tried, setTried] = useState(false);
  const editing = !!contractor;
  const cleanPan = pan.trim().toUpperCase();
  const suggested = tdsSectionForPan(PAN_RE.test(cleanPan) ? cleanPan : gstin.trim().length === 15 ? gstin.trim().toUpperCase().slice(2, 12) : null);

  const err = {
    name: !editing && !name.trim() ? 'Enter the name' : undefined,
    phone: phone.trim() && !/^\+?\d{10,15}$/.test(phone.trim()) ? '10 to 15 digits' : undefined,
    gstin: gstin.trim() && !GSTIN_RE.test(gstin.trim().toUpperCase()) ? 'Not a valid GSTIN' : undefined,
    pan: cleanPan && !PAN_RE.test(cleanPan) ? 'Not a valid PAN' : undefined,
    retention: retention == null || Number.isNaN(retention) || retention > 10000 ? 'Enter a percentage' : undefined,
  };
  const invalid = Object.values(err).some(Boolean);

  const save = useMutation({
    mutationFn: () => {
      const profile = {
        model,
        trades: trades.trim() || null,
        // In the trade list's order.
        tradeKeys: TRADES.filter((t) => tradeKeys.includes(t)),
        defaultRetentionBps: retention!,
        tdsSection: tds || null,
        notes: notes.trim() || null,
      };
      if (editing) return api<ContractorDetail>(`/api/contractors/${contractor.id}/profile`, { method: 'PUT', body: profile });
      return api<ContractorDetail>('/api/contractors', {
        method: 'POST',
        body: {
          name: name.trim(),
          phone: phone.trim() || null,
          gstin: gstin.trim().toUpperCase() || null,
          pan: cleanPan || null,
          address: address.trim() || null,
          trade: trade.trim() || null,
          profile,
        },
      });
    },
    onSuccess: async (saved) => {
      qc.setQueryData(contractorKey(saved.id), saved);
      await qc.invalidateQueries({ queryKey: CONTRACTORS_KEY });
      toast.success(editing ? 'Profile saved' : `${saved.name} added`);
      onSaved(saved);
    },
  });

  return (
    <Drawer
      title={editing ? `Contract profile: ${contractor.name}` : 'New contractor'}
      description={editing ? 'How this contractor is engaged and the defaults for new work orders.' : 'The party and how they are engaged. Bank details can be added in Masters.'}
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={save.isPending}
            onClick={() => {
              setTried(true);
              if (!invalid) save.mutate();
            }}
          >
            {editing ? 'Save profile' : 'Add contractor'}
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        <ErrorBanner error={save.error} />
        {!editing && (
          <section className="space-y-4">
            <Field label="Name" required error={tried ? err.name : undefined}>
              <Input value={name} maxLength={150} placeholder="e.g. Ramesh Civil Works" onChange={(e) => setName(e.target.value)} />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Phone" error={tried ? err.phone : undefined}>
                <Input inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
              </Field>
              <Field label="Main trade" hint="Shown on the daily report">
                <Input value={trade} maxLength={80} placeholder="e.g. Civil, Plaster" onChange={(e) => setTrade(e.target.value)} />
              </Field>
              <Field label="GSTIN" hint="Leave empty if not registered: no GST on their bills" error={tried ? err.gstin : undefined}>
                <Input value={gstin} className="uppercase" maxLength={15} onChange={(e) => setGstin(e.target.value)} />
              </Field>
              <Field label="PAN" hint="Sets the TDS rate (194C)" error={tried ? err.pan : undefined}>
                <Input value={pan} className="uppercase" maxLength={10} onChange={(e) => setPan(e.target.value)} />
              </Field>
            </div>
            <Field label="Address">
              <Textarea rows={2} maxLength={500} value={address} onChange={(e) => setAddress(e.target.value)} />
            </Field>
          </section>
        )}
        <section className={editing ? 'space-y-4' : 'space-y-4 border-t border-slate-200 pt-5'}>
          <div>
            <p className="mb-1.5 text-sm font-medium text-slate-700">How they are engaged</p>
            <SegmentedTabs
              label="Contract model"
              tabs={CONTRACTOR_MODELS.map((m) => ({
                id: m,
                label: CONTRACT_MODEL_LABEL[m],
              }))}
              value={model}
              onChange={setModel}
            />
            <p className="mt-1.5 text-label text-slate-500">
              {model === 'sqft_rate'
                ? 'Paid per unit of work (sq ft, cum, rmt) from a rate card; we issue the material.'
                : model === 'labour_only'
                  ? 'Paid for labour only per unit of work; all material is ours.'
                  : 'Takes both kinds of order.'}
            </p>
          </div>
          <fieldset>
            <legend className="mb-1.5 text-sm font-medium text-slate-700">Trades they take</legend>
            <div className="grid grid-cols-2 gap-x-3 sm:grid-cols-3">
              {TRADES.map((t) => (
                <Checkbox
                  key={t}
                  label={TRADE_LABEL[t]}
                  checked={tradeKeys.includes(t)}
                  onChange={(e) => setTradeKeys((xs) => (e.target.checked ? [...xs, t] : xs.filter((x) => x !== t)))}
                />
              ))}
            </div>
            {/* Pass 12, 4.1: text typed before the trade list is shown, not converted, until the office clears it. */}
            {trades.trim() && (
              <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
                <span>Typed before: {trades.trim()}. Pick the trades above.</span>
                <Button size="sm" variant="ghost" onClick={() => setTrades('')}>
                  Clear the typed text
                </Button>
              </div>
            )}
          </fieldset>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Default retention (%)" hint="Held from each RA bill" error={tried ? err.retention : undefined}>
              <PercentInput value={retention} invalid={tried && !!err.retention} onChange={setRetention} />
            </Field>
            <Field label="TDS section" hint={tds ? tdsSectionLabel(tds) : suggested ? `From the PAN: ${tdsSectionLabel(suggested)}` : undefined}>
              <Select value={tds} onChange={(e) => setTds(e.target.value as TdsSection | '')}>
                <option value="">{suggested ? `From the PAN (${suggested})` : 'No TDS'}</option>
                {TDS_SECTIONS.filter((t) => t.startsWith('194C')).map((t) => (
                  <option key={t} value={t}>
                    {TDS_SECTION_LABEL[t]}
                    {tdsRates[t] != null ? ` · ${bpsLabel(tdsRates[t]!)}` : ''}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="Notes">
            <Textarea rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Works with own scaffolding" />
          </Field>
        </section>
      </div>
    </Drawer>
  );
}

/** Pass 12, 4.1: the trade filter, from the trade list. */
function TradeSelect({ value, onChange }: { value: '' | Trade; onChange: (t: '' | Trade) => void }) {
  return (
    <Select aria-label="Trade" wrapperClassName="min-w-0 flex-1 sm:w-56 sm:flex-none" value={value} onChange={(e) => onChange(e.target.value as '' | Trade)}>
      <option value="">Any trade</option>
      {TRADES.map((t) => (
        <option key={t} value={t}>
          {TRADE_LABEL[t]}
        </option>
      ))}
    </Select>
  );
}

/**
 * Pass 12, 4.1: contractors who take a trade, one card each, with the items of that trade on their
 * live rate cards. Owners and managers see our cost beside each rate (the server leaves it out for
 * others) and "Above our cost" when his rate is above our highest cost rate measured the same way.
 */
function TradeContractors({ trade, onTrade, rows, loading, error, onOpen }: { trade: Trade; onTrade: (t: '' | Trade) => void; rows?: ContractorByTrade[]; loading: boolean; error: unknown; onOpen: (id: string) => void }) {
  const label = TRADE_LABEL[trade];
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-3 md:p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <TradeSelect value={trade} onChange={onTrade} />
        <Button size="sm" variant="ghost" onClick={() => onTrade('')} aria-label={`Remove the ${label} filter`}>
          {label} ×
        </Button>
      </div>
      <ErrorBanner error={error} />
      {loading ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : !rows || rows.length === 0 ? (
        <p className="text-sm text-slate-600">No contractor takes {label} yet. Pick the trade on a contractor&apos;s profile, or name it on an item of their rate card.</p>
      ) : (
        <ul aria-label={`Contractors who take ${label}`} className="space-y-3">
          {rows.map((c) => (
            <li key={c.id} className="rounded-xl border border-slate-200 p-3">
              <button type="button" className="text-left font-medium text-blue-700 hover:underline" onClick={() => onOpen(c.id)}>
                {c.name}
              </button>
              {c.tradeItems.length === 0 ? (
                <p className="mt-1 text-sm text-slate-500">Takes {label}. No rate card item of this trade yet.</p>
              ) : (
                <ul className="mt-2 divide-y divide-slate-100">
                  {c.tradeItems.map((i) => (
                    <li key={i.rateItemId} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2 text-sm">
                      <span className="min-w-0 text-slate-800">{i.description}</span>
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-medium tabular-nums text-slate-900">{`${formatINR(i.ratePaise)} / ${i.uom}`}</span>
                        {i.ourCostHighPaise != null && i.ourCostLowPaise != null && (
                          <span className="text-label text-slate-500">
                            {i.ourCostLowPaise === i.ourCostHighPaise ? `Our cost ${formatINR(i.ourCostLowPaise)}` : `Our cost ${formatINR(i.ourCostLowPaise)} to ${formatINR(i.ourCostHighPaise)}`}
                          </span>
                        )}
                        {i.ourCostHighPaise === null && 'ourCostHighPaise' in i && <span className="text-label text-slate-500">No cost of ours measured this way</span>}
                        {i.aboveCost && <Badge tone="amber">Above our cost</Badge>}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
