import { can, coverEndsOn, WARRANTY_CATEGORIES, WARRANTY_CATEGORY_LABEL, type WarrantyCategory } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { AttachmentList, FileCapture } from '../../components/Attachments';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Callout, Checkbox, DataTable, Dialog, Field, formatDate, Input, PageHeader, SearchInput, Select, StatusBadge, TableToolbar, Tabs, Textarea, toast, type Column } from '../../components/ui';
import type { Party } from '../masters/types';
import { todayIst } from '../../workflow';
import { SiteSelect, useSites } from '../site/parts';
import { HandoverTabs, QualityFigures } from './parts';
import { daysWord, listKey, type WarrantyDetail, type WarrantyList, type WarrantyRow } from './types';

type View = 'active' | 'expiring' | 'expired' | 'all';

/** Warranty register: lifts, pumps, waterproofing and the like, with alerts before they run out. */
export function WarrantiesPage() {
  const me = useMe().data;
  const [view, setView] = useState<View>('active');
  const [projectId, setProjectId] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | 'new' | null>(null);
  const list = useQuery({ queryKey: listKey('warranty', { view }), queryFn: () => api<WarrantyList>(`/api/warranties?view=${view}`) });
  const expiring = useQuery({ queryKey: listKey('warranty', { view: 'expiring' }), queryFn: () => api<WarrantyList>('/api/warranties?view=expiring') });
  const sites = useSites().data ?? [];
  const canManage = !!me && can(me.role, 'warranty.manage');
  const rows = (list.data?.rows ?? []).filter((w) => (!projectId || w.projectId === projectId) && matches(q, w.item, w.vendorName, w.unit, w.reference, w.projectCode, WARRANTY_CATEGORY_LABEL[w.category]));
  const tabs = [
    { id: 'active' as View, label: 'In cover' },
    { id: 'expiring' as View, label: 'Ending soon', count: expiring.data?.rows.length },
    { id: 'expired' as View, label: 'Expired' },
    { id: 'all' as View, label: 'All' },
  ];
  const columns: Column<WarrantyRow>[] = [
    {
      header: 'Item',
      cell: (w) => (
        <span className="block min-w-0">
          <span className="block font-medium text-slate-900">{w.item}</span>
          <span className="block truncate text-label text-slate-500">
            {WARRANTY_CATEGORY_LABEL[w.category]}
            {w.reference ? ` · ${w.reference}` : ''}
          </span>
        </span>
      ),
    },
    { header: 'Where', cell: (w) => <span className="text-slate-700">{w.unit ? `${w.projectCode} · ${w.unit}` : `${w.projectCode} (whole project)`}</span> },
    {
      header: 'Supplier',
      hideOnSmall: true,
      cell: (w) => (
        <span className="block min-w-0">
          <span className="block text-slate-700">{w.vendorName}</span>
          {w.contact && <span className="block truncate text-label text-slate-500">{w.contact}</span>}
        </span>
      ),
    },
    { header: 'From', hideOnSmall: true, cell: (w) => <span className="whitespace-nowrap tabular-nums">{formatDate(w.startDate)}</span> },
    {
      header: 'Until',
      cell: (w) => (
        <span className="block whitespace-nowrap">
          <span className="block tabular-nums">{formatDate(w.endsOn)}</span>
          <span className={w.state === 'expiring' ? 'block text-label font-medium text-amber-800' : 'block text-label text-slate-500'}>{daysWord(w.daysLeft)}</span>
        </span>
      ),
    },
    { header: 'Status', cell: (w) => <StatusBadge status={w.state} /> },
  ];
  const newButton = canManage && (
    <Button icon={Plus} onClick={() => setOpen('new')}>
      Add warranty
    </Button>
  );
  const soon = expiring.data?.rows ?? [];
  return (
    <div>
      <PageHeader title="Handover & DLP" description="Warranties on equipment and works handed to buyers. Claim before they run out." actions={newButton} tabs={<HandoverTabs />} />
      <QualityFigures focus="handover" />
      {soon.length > 0 && view !== 'expiring' && (
        <Callout tone="warning" className="mb-5" title={`${soon.length} ${soon.length === 1 ? 'warranty ends' : 'warranties end'} within ${expiring.data!.alertDays} days`} action={<Button size="sm" variant="secondary" onClick={() => setView('expiring')}>Show</Button>}>
          {soon
            .slice(0, 3)
            .map((w) => `${w.item} (${w.projectCode}${w.unit ? ` ${w.unit}` : ''}) on ${formatDate(w.endsOn)}`)
            .join('; ')}
          {soon.length > 3 ? '…' : ''}
        </Callout>
      )}
      <Tabs label="Cover" tabs={tabs} value={view} onChange={setView} className="mb-4" />
      <ErrorBanner error={list.error} />
      <DataTable
        label="Warranties"
        columns={columns}
        rows={rows}
        rowKey={(w) => w.id}
        loading={list.isPending}
        onRowClick={(w) => setOpen(w.id)}
        pageSize={25}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search item, supplier, unit or card no." label="Search warranties" />
            {sites.length > 1 && (
              <Select aria-label="Site" value={projectId} onChange={(e) => setProjectId(e.target.value)} wrapperClassName="sm:w-52">
                <option value="">All sites</option>
                {sites.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} · {p.name}
                  </option>
                ))}
              </Select>
            )}
          </TableToolbar>
        }
        empty={q || projectId || view !== 'active' ? { icon: ShieldCheck, title: 'Nothing here', description: 'Try another tab or search.' } : { icon: ShieldCheck, title: 'No warranties on the register', description: 'Add the lift, pumps, waterproofing and fittings warranties as their cards come in.', action: newButton }}
        mobileCard={(w) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[15px] font-medium text-slate-900">{w.item}</p>
              <p className="mt-0.5 truncate text-label text-slate-500">
                {w.projectCode}
                {w.unit ? ` ${w.unit}` : ''} · {w.vendorName} · to {formatDate(w.endsOn)}
              </p>
            </div>
            <StatusBadge status={w.state} size="sm" />
          </div>
        )}
      />
      {open && <WarrantyDialog id={open === 'new' ? null : open} canManage={canManage} onClose={() => setOpen(null)} />}
    </div>
  );
}

function WarrantyDialog({ id, canManage, onClose }: { id: string | null; canManage: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const detail = useQuery({ queryKey: ['doc', 'warranty', id], queryFn: () => api<WarrantyDetail>(`/api/warranties/${id}`), enabled: !!id });
  const vendors = useQuery({ queryKey: ['parties', 'all'], queryFn: () => api<Party[]>('/api/parties'), enabled: canManage });
  if (id && !detail.data) {
    return (
      <Dialog title="Warranty" icon={ShieldCheck} onClose={onClose}>
        {detail.error ? <ErrorBanner error={detail.error} /> : <p className="text-sm text-slate-500">Loading…</p>}
      </Dialog>
    );
  }
  return <WarrantyForm key={id ?? 'new'} w={detail.data ?? null} vendors={(vendors.data ?? []).filter((p) => p.type === 'vendor')} canManage={canManage} onClose={onClose} onSaved={() => void qc.invalidateQueries({ queryKey: ['docs', 'warranty'] })} />;
}

function WarrantyForm({ w, vendors, canManage, onClose, onSaved }: { w: WarrantyDetail | null; vendors: Array<{ id: string; name: string }>; canManage: boolean; onClose: () => void; onSaved: () => void }) {
  const qc = useQueryClient();
  const [projectId, setProjectId] = useState(w?.projectId ?? '');
  const [unit, setUnit] = useState(w?.unit ?? '');
  const [item, setItem] = useState(w?.item ?? '');
  const [category, setCategory] = useState<WarrantyCategory>(w?.category ?? 'pump');
  const [vendorId, setVendorId] = useState(w?.vendorId ?? '');
  const [vendorName, setVendorName] = useState(w?.vendorId ? '' : (w?.vendorName ?? ''));
  const [contact, setContact] = useState(w?.contact ?? '');
  const [startDate, setStartDate] = useState(w?.startDate ?? todayIst());
  const [months, setMonths] = useState(String(w?.periodMonths ?? 12));
  const [reference, setReference] = useState(w?.reference ?? '');
  const [notes, setNotes] = useState(w?.notes ?? '');
  const [active, setActive] = useState(w?.active ?? true);
  const [tried, setTried] = useState(false);
  const m = Number(months);
  const monthsOk = /^\d{1,3}$/.test(months) && m >= 1 && m <= 360;
  const ok = projectId && item.trim() && (vendorId || vendorName.trim()) && monthsOk && startDate;
  const readOnly = !canManage;
  const fields = { unit: unit.trim() || null, item: item.trim(), category, vendorId: vendorId || null, vendorName: vendorId ? null : vendorName.trim() || null, contact: contact.trim() || null, startDate, periodMonths: m, reference: reference.trim() || null, notes: notes.trim() || null };
  const save = useMutation({
    mutationFn: () => (w ? api<WarrantyDetail>(`/api/warranties/${w.id}`, { method: 'PATCH', body: { ...fields, active } }) : api<WarrantyDetail>('/api/warranties', { method: 'POST', body: { projectId, ...fields } })),
    onSuccess: () => {
      onSaved();
      toast.success(w ? 'Warranty saved' : 'Warranty added');
      onClose();
    },
  });
  return (
    <Dialog
      title={w ? w.item : 'Add a warranty'}
      description={w ? `${w.projectCode}${w.unit ? ` ${w.unit}` : ''} · ${w.state === 'expiring' ? `ends ${daysWord(w.daysLeft)}` : w.state === 'expired' ? 'expired' : `until ${formatDate(w.endsOn)}`}` : 'From the warranty card or the supplier’s invoice.'}
      icon={ShieldCheck}
      size="lg"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          {!readOnly && (
            <Button
              loading={save.isPending}
              onClick={() => {
                setTried(true);
                if (ok) save.mutate();
              }}
            >
              {w ? 'Save' : 'Add warranty'}
            </Button>
          )}
        </>
      }
    >
      <fieldset disabled={readOnly} className="grid gap-4 md:grid-cols-2">
        <Field label="Item" className="md:col-span-2" error={tried && !item.trim() ? 'What is covered?' : undefined}>
          <Input value={item} maxLength={150} placeholder="e.g. Borewell submersible pump 1.5 HP" onChange={(e) => setItem(e.target.value)} />
        </Field>
        {!w && (
          <Field label="Site" error={tried && !projectId ? 'Choose the site' : undefined}>
            <SiteSelect value={projectId} onChange={setProjectId} />
          </Field>
        )}
        <Field label="Unit (optional)" hint="Blank when it covers the whole project">
          <Input value={unit} maxLength={60} placeholder="e.g. Flat 302" onChange={(e) => setUnit(e.target.value)} />
        </Field>
        <Field label="Kind">
          <Select value={category} onChange={(e) => setCategory(e.target.value as WarrantyCategory)}>
            {WARRANTY_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {WARRANTY_CATEGORY_LABEL[c]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Supplier" error={tried && !vendorId && !vendorName.trim() ? 'Choose or type the supplier' : undefined}>
          <Select value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
            <option value="">Not one of our vendors</option>
            {vendors.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </Select>
        </Field>
        {!vendorId && (
          <Field label="Supplier name" hint="As printed on the card">
            <Input value={vendorName} maxLength={150} onChange={(e) => setVendorName(e.target.value)} />
          </Field>
        )}
        <Field label="Service contact (optional)">
          <Input value={contact} maxLength={150} placeholder="Phone or email for claims" onChange={(e) => setContact(e.target.value)} />
        </Field>
        <Field label="Card or invoice no. (optional)">
          <Input value={reference} maxLength={100} onChange={(e) => setReference(e.target.value)} />
        </Field>
        <Field label="Starts on">
          <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </Field>
        <Field label="Period (months)" hint={monthsOk && startDate ? `Covered until ${formatDate(coverEndsOn(startDate, m))}` : undefined} error={tried && !monthsOk ? '1 to 360 months' : undefined}>
          <Input inputMode="numeric" value={months} onChange={(e) => setMonths(e.target.value)} />
        </Field>
        <Field label="Notes (optional)" className="md:col-span-2">
          <Textarea rows={2} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        {w && <Checkbox label="On the register (untick when replaced or no longer relevant)" checked={active} onChange={(e) => setActive(e.target.checked)} />}
      </fieldset>
      {w && (
        <div className="mt-5 space-y-3 border-t border-slate-200 pt-4">
          <p className="text-sm font-medium text-slate-700">Warranty card and papers</p>
          <AttachmentList files={w.attachments} empty="No card attached." />
          {canManage && w.active && <FileCapture docType="warranty" docId={w.id} inputId={`w-${w.id}`} onUploaded={() => void qc.invalidateQueries({ queryKey: ['doc', 'warranty', w.id] })} />}
        </div>
      )}
      <div className="mt-4">
        <ErrorBanner error={save.error} />
      </div>
    </Dialog>
  );
}
