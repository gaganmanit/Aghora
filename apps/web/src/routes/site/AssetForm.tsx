import { capitalises, formatINR, type AssetCategory, type CustodianType } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Boxes, Info, PackagePlus, ShoppingBag } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { BackLink, Button, Callout, Card, Checkbox, cn, Field, Input, PageHeader, Select, SegmentedTabs, StickyBar, Textarea, toast } from '../../components/ui';
import { useSettings } from '../../masterData';
import { todayIst } from '../../workflow';
import type { StockBalance } from '../purchase/types';
import { assetDateError } from './assetDates';
import { ContractorSelect, PersonSelect, SiteSelect } from './parts';
import { ASSETS_PATH, listKey, qtyUnit, type AssetDetail } from './types';

export function NewAssetPage() {
  const navigate = useNavigate();
  return (
    <div>
      <PageHeader eyebrow={<BackLink to={ASSETS_PATH}>Site assets</BackLink>} title="Add an asset" description="Take a tool or machine out of site stock into the register, or enter one bought before the ERP." />
      <AssetForm onDone={(a) => void navigate({ to: '/assets/$id', params: { id: a.id } })} />
    </div>
  );
}

type Source = 'site_stock' | 'direct';

export function AssetForm({ onDone }: { onDone: (a: AssetDetail) => void }) {
  const qc = useQueryClient();
  const settings = useSettings();
  const threshold = (settings.data?.get('assets.capitalisation_threshold_paise') as number | undefined) ?? 5_000_00;
  const [source, setSource] = useState<Source>('site_stock');
  const [projectId, setProjectId] = useState('');
  const [itemId, setItemId] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState<AssetCategory>('tool');
  const [tag, setTag] = useState('');
  const [qty, setQty] = useState('1');
  const [costPaise, setCost] = useState<number | null>(null);
  const [acquiredOn, setAcquiredOn] = useState(todayIst());
  const [makeModel, setMakeModel] = useState('');
  const [serialNo, setSerialNo] = useState('');
  const [purchaseRef, setPurchaseRef] = useState('');
  const [costInBooks, setCostInBooks] = useState(false);
  const [custodianType, setCustodianType] = useState<CustodianType>('user');
  const [custodianUserId, setUser] = useState('');
  const [custodianContractorId, setContractor] = useState('');
  const [notes, setNotes] = useState('');
  const [tried, setTried] = useState(false);

  const stock = useQuery({
    queryKey: ['stock', 'balances', projectId],
    queryFn: () => api<StockBalance[]>(`/api/stock/balances?projectId=${projectId}`),
    enabled: !!projectId && source === 'site_stock',
  });
  const tools = (stock.data ?? []).filter((b) => (b.category === 'tool' || b.category === 'machinery') && Number(b.qty) > 0);
  const bal = tools.find((b) => b.itemId === itemId);
  const pieces = Number(qty);
  const unitCost = source === 'site_stock' ? (bal?.avgCostPaise ?? 0) : costPaise !== null && pieces > 0 ? costPaise / pieces : 0;
  const willCapitalise = capitalises(category, Math.round(unitCost * pieces), pieces, threshold);

  const errors = {
    acquiredOn: source === 'direct' ? assetDateError(acquiredOn) : undefined,
    projectId: !projectId ? 'Choose the site' : undefined,
    itemId: source === 'site_stock' && !itemId ? 'Choose the tool or machine in stock' : undefined,
    name: !name.trim() ? 'Name it' : undefined,
    qty: !/^\d{1,6}$/.test(qty) || pieces < 1 ? 'Whole pieces, 1 or more' : bal && pieces > Number(bal.qty) ? `Only ${qtyUnit(bal.qty, bal.uom)} in stock` : undefined,
    costPaise: source === 'direct' && costPaise === null ? 'Enter what it cost' : undefined,
    custodian: custodianType === 'user' ? (!custodianUserId ? 'Choose who holds it' : undefined) : !custodianContractorId ? 'Choose the contractor' : undefined,
    tag: tag.trim() && !/^[A-Za-z0-9][A-Za-z0-9/-]{0,29}$/.test(tag.trim()) ? 'Letters, digits, / and - only' : undefined,
  };
  const show = (k: keyof typeof errors) => (tried ? errors[k] : undefined);

  const save = useMutation({
    mutationFn: () =>
      api<AssetDetail>('/api/assets', {
        method: 'POST',
        body: {
          source,
          tag: tag.trim() || null,
          name: name.trim(),
          category,
          itemId: source === 'site_stock' ? itemId : null,
          makeModel: makeModel.trim() || null,
          serialNo: serialNo.trim() || null,
          qty: pieces,
          costPaise: source === 'direct' ? costPaise : null,
          acquiredOn: source === 'site_stock' ? todayIst() : acquiredOn,
          purchaseRef: purchaseRef.trim() || null,
          costInBooks: source === 'direct' && willCapitalise ? costInBooks : null,
          projectId,
          custodianType,
          custodianUserId: custodianType === 'user' ? custodianUserId : null,
          custodianContractorId: custodianType === 'contractor' ? custodianContractorId : null,
          notes: notes.trim() || null,
        },
      }),
    onSuccess: async (a) => {
      await Promise.all([qc.invalidateQueries({ queryKey: listKey('asset') }), qc.invalidateQueries({ queryKey: ['stock'] })]);
      toast.success(`${a.tag} added to the register`);
      onDone(a);
    },
  });

  return (
    <form
      noValidate
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (Object.values(errors).every((x) => !x)) save.mutate();
      }}
    >
      <Card title="Where it comes from">
        <SegmentedTabs
          label="Source"
          value={source}
          onChange={(s) => {
            setSource(s);
            setItemId('');
          }}
          tabs={[
            { id: 'site_stock', label: 'From site stock', icon: Boxes },
            { id: 'direct', label: 'Bought earlier / outside', icon: ShoppingBag },
          ]}
        />
        <p className="mt-3 text-label text-slate-500">
          {source === 'site_stock'
            ? 'Tools and machines received on a delivery sit in site stock until put into use here. Their average cost moves with them.'
            : 'For assets already owned before the ERP or bought without a purchase order. Nothing is posted.'}
        </p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field label="Site" error={show('projectId')}>
            <SiteSelect
              value={projectId}
              onChange={(id) => {
                setProjectId(id);
                setItemId('');
              }}
            />
          </Field>
          {source === 'site_stock' ? (
            <Field label="Tool or machine in stock" error={show('itemId')} hint={projectId && stock.data && tools.length === 0 ? 'No tools or machinery in stock at this site' : undefined}>
              <Select
                value={itemId}
                disabled={!projectId}
                onChange={(e) => {
                  const b = tools.find((t) => t.itemId === e.target.value);
                  setItemId(e.target.value);
                  if (b) {
                    if (!name.trim()) setName(b.itemName);
                    setCategory(b.category === 'machinery' ? 'machinery' : 'tool');
                  }
                }}
              >
                <option value="">{projectId ? 'Choose the item' : 'Choose the site first'}</option>
                {tools.map((b) => (
                  <option key={b.itemId} value={b.itemId}>
                    {b.itemName} · {qtyUnit(b.qty, b.uom)} in stock
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <Field label="Bought on" error={errors.acquiredOn}>
              <Input type="date" aria-invalid={!!errors.acquiredOn} value={acquiredOn} max={todayIst()} onChange={(e) => setAcquiredOn(e.target.value)} />
            </Field>
          )}
        </div>
      </Card>

      <Card title="The asset">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" error={show('name')}>
            <Input value={name} maxLength={150} placeholder="e.g. Concrete mixer 10/7" onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Kind">
            <Select value={category} disabled={source === 'site_stock' && !!itemId} onChange={(e) => setCategory(e.target.value as AssetCategory)}>
              <option value="tool">Tool</option>
              <option value="machinery">Machinery</option>
            </Select>
          </Field>
          <Field label="Tag or batch ID (optional)" error={show('tag')} hint="Painted or stamped on it. Left blank, one is given (AST/…).">
            <Input value={tag} maxLength={30} className="font-mono uppercase placeholder:font-sans placeholder:normal-case" placeholder="e.g. MIX-01" onChange={(e) => setTag(e.target.value)} />
          </Field>
          <Field label="Pieces under this tag" error={show('qty')} hint="A batch of identical tools (20 spades) can share one tag">
            <Input inputMode="numeric" className="tabular-nums" value={qty} onChange={(e) => setQty(e.target.value)} />
          </Field>
          {source === 'direct' && (
            <Field label="Total cost" error={show('costPaise')}>
              <MoneyInput value={costPaise} onChange={setCost} invalid={!!show('costPaise')} />
            </Field>
          )}
          <Field label="Make / model (optional)">
            <Input value={makeModel} maxLength={100} onChange={(e) => setMakeModel(e.target.value)} />
          </Field>
          <Field label="Serial no. (optional)">
            <Input value={serialNo} maxLength={60} onChange={(e) => setSerialNo(e.target.value)} />
          </Field>
          <Field label="Purchase bill / invoice ref (optional)">
            <Input value={purchaseRef} maxLength={60} onChange={(e) => setPurchaseRef(e.target.value)} />
          </Field>
        </div>
        {unitCost > 0 && (
          <Callout tone="info" icon={Info} className="mt-4">
            {formatINR(Math.round(unitCost))} a piece ·{' '}
            {willCapitalise ? (
              <>
                <strong>capitalised</strong> to {category === 'machinery' ? '1210 Plant & Machinery' : '1220 Tools & Equipment'}
              </>
            ) : (
              <>
                <strong>expensed</strong> to 5630 Small Tools Consumed for the site (under {formatINR(threshold)} a piece)
              </>
            )}
            {source === 'direct' && ' when written off; nothing is posted now.'}
          </Callout>
        )}
        {source === 'direct' && willCapitalise && (
          <Checkbox
            className="mt-4"
            label={<>Its cost is already in {category === 'machinery' ? '1210 Plant & Machinery' : '1220 Tools & Equipment'}</>}
            description="Bought before the ERP (opening balance) or on a bill booked to that ledger. Left unticked, the cost is taken as already expensed and a write-off posts nothing."
            checked={costInBooks}
            onChange={(e) => setCostInBooks(e.target.checked)}
          />
        )}
      </Card>

      <Card title="Who holds it">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Held by">
            <Select value={custodianType} onChange={(e) => setCustodianType(e.target.value as CustodianType)}>
              <option value="user">Our staff</option>
              <option value="contractor">A contractor</option>
            </Select>
          </Field>
          <Field label={custodianType === 'user' ? 'Person' : 'Contractor'} error={show('custodian')}>
            {custodianType === 'user' ? (
              <PersonSelect projectId={projectId} value={custodianUserId} onChange={setUser} disabled={!projectId} placeholder={projectId ? 'Choose a person' : 'Choose the site first'} />
            ) : (
              <ContractorSelect value={custodianContractorId} onChange={setContractor} placeholder="Choose the contractor" />
            )}
          </Field>
          <Field label="Notes (optional)" className="sm:col-span-2">
            <Textarea rows={2} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </div>
      </Card>

      <ErrorBanner error={save.error} />
      <StickyBar>
        <div className={cn('flex items-center justify-end gap-3')}>
          <Button type="submit" icon={PackagePlus} loading={save.isPending}>
            Add to register
          </Button>
        </div>
      </StickyBar>
    </form>
  );
}
