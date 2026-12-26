import { can, VOUCHER_TYPES, type DocStatus, type VoucherType } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, BookOpen, ChevronDown, Plus, ReceiptText } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DocStatusTabs, matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import {
  Button,
  DataTable,
  Drawer,
  DropdownMenu,
  formatDate,
  Money,
  PageHeader,
  SearchInput,
  Select,
  StatusBadge,
  TableToolbar,
  type Column,
  type MenuItem,
} from '../../components/ui';
import { byId, useProjects } from '../../masterData';
import { VOUCHER_LABEL, VOUCHER_LISTS_KEY, type VoucherSummary } from './types';
import { useSiteCash } from '../site/SiteCashForm';
import { VoucherForm } from './VoucherForm';

const TYPE_ICON = { payment: ArrowUpRight, receipt: ArrowDownLeft, contra: ArrowLeftRight, journal: BookOpen } as const;
const TYPE_HINT: Record<VoucherType, string> = {
  payment: 'Money paid out',
  receipt: 'Money received',
  contra: 'Cash ↔ bank transfer',
  journal: 'Adjustment entry',
};

/** Vouchers list with status tabs, type/project filters, search and a "New voucher" menu. */
export function VouchersPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { new?: unknown; assignSiteCash?: unknown };
  const [status, setStatus] = useState<DocStatus | ''>('');
  const [type, setType] = useState<VoucherType | ''>('');
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState<VoucherType | null>(null);
  // I-1: Site cash → "Assign it to a site" opens a journal moving the unassigned 1160 cash to this site.
  const [assignTo, setAssignTo] = useState('');
  const toAssign = useSiteCash(assignTo).data;

  const canCreate = !!me && can(me.role, 'vouchers.create');

  // "New → Payment voucher" elsewhere in the app lands here with ?new=payment.
  useEffect(() => {
    const t = search.new;
    if (typeof t === 'string' && (VOUCHER_TYPES as readonly string[]).includes(t)) {
      if (canCreate) setCreating(t as VoucherType);
      if (t === 'journal' && typeof search.assignSiteCash === 'string') setAssignTo(search.assignSiteCash);
      void navigate({ to: '.', search: {} as never, replace: true });
    }
  }, [search.new, search.assignSiteCash, canCreate, navigate]);
  const siteCashToAssign =
    creating === 'journal' && assignTo && toAssign?.siteCashAccountId && toAssign.unassignedPaise && toAssign.unassignedPaise > 0
      ? { accountId: toAssign.siteCashAccountId, amountPaise: toAssign.unassignedPaise, projectId: assignTo }
      : undefined;

  const list = useQuery({ queryKey: [...VOUCHER_LISTS_KEY, {}], queryFn: () => api<VoucherSummary[]>('/api/vouchers') });
  const projects = byId(useProjects().data);

  const all = list.data ?? [];
  const filtered = all.filter(
    (v) => (!type || v.type === type) && matches(q, v.docNo, v.narration, String(v.amountPaise / 100)),
  );
  const rows = filtered.filter((v) => !status || v.status === status);
  const filtering = !!(status || type || q);
  const anyProject = all.some((v) => v.projectId);

  const open = (v: VoucherSummary) => void navigate({ to: '/vouchers/$id', params: { id: v.id } });

  const columns: Column<VoucherSummary>[] = [
    { header: 'Date', cell: (v) => <span className="whitespace-nowrap tabular-nums">{formatDate(v.date)}</span>, width: '120px' },
    {
      header: 'Number',
      cell: (v) => (
        <Link to="/vouchers/$id" params={{ id: v.id }} className="font-medium whitespace-nowrap text-slate-900 tabular-nums hover:text-blue-700 hover:underline">
          {v.docNo ?? <span className="text-slate-400 italic">Draft</span>}
        </Link>
      ),
    },
    {
      header: 'Type',
      cell: (v) => {
        const Icon = TYPE_ICON[v.type];
        return (
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-slate-600">
            <Icon className="size-3.5 text-slate-400" aria-hidden="true" />
            {VOUCHER_LABEL[v.type]}
          </span>
        );
      },
    },
    { header: 'Narration', cell: (v) => <span className="line-clamp-1 max-w-xs text-slate-900 xl:max-w-sm">{v.narration}</span> },
    ...(anyProject ? [{
      header: 'Project',
      hideOnSmall: true,
      cell: (v: VoucherSummary) => {
        const p = v.projectId ? projects.get(v.projectId) : undefined;
        return p ? (
          <span className="whitespace-nowrap" title={p.name}>
            <span className="font-medium text-slate-700">{p.code}</span>
          </span>
        ) : (
          <span className="text-slate-300">—</span>
        );
      },
    }] : []),
    { header: 'Amount', numeric: true, cell: (v) => <Money paise={v.amountPaise} className="font-medium" /> },
    { header: 'Status', cell: (v) => <StatusBadge status={v.status} /> },
  ];

  const newItems: MenuItem[] = VOUCHER_TYPES.map((t) => ({
    label: VOUCHER_LABEL[t],
    description: TYPE_HINT[t],
    icon: TYPE_ICON[t],
    onSelect: () => setCreating(t),
  }));

  return (
    <div>
      <PageHeader
        title="Vouchers"
        description="Payments, receipts, contra and journal entries."
        actions={
          canCreate && (
            <DropdownMenu
              label="New voucher type"
              width="w-60"
              items={newItems}
              trigger={(p) => (
                <Button {...p} icon={Plus} iconRight={ChevronDown}>
                  New voucher
                </Button>
              )}
            />
          )
        }
      />
      <DocStatusTabs value={status} onChange={setStatus} rows={list.data ? filtered : undefined} />
      <ErrorBanner error={list.error} />
      <DataTable
        label="Vouchers"
        columns={columns}
        rows={rows}
        rowKey={(v) => v.id}
        loading={list.isPending}
        onRowClick={open}
        pageSize={25}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search number, narration or amount" label="Search vouchers" />
            <Select aria-label="Type" wrapperClassName="flex-1 sm:w-44 sm:flex-none" value={type} onChange={(e) => setType(e.target.value as VoucherType | '')}>
              <option value="">All types</option>
              {VOUCHER_TYPES.map((t) => (
                <option key={t} value={t}>
                  {VOUCHER_LABEL[t]}
                </option>
              ))}
            </Select>
          </TableToolbar>
        }
        empty={
          filtering
            ? { icon: ReceiptText, title: 'No vouchers match', description: 'Try a different status, type or search.' }
            : {
                icon: ReceiptText,
                title: 'No vouchers yet',
                description: 'Record payments, receipts and journal entries here.',
                action: canCreate && (
                  <Button icon={Plus} onClick={() => setCreating('payment')}>
                    New payment voucher
                  </Button>
                ),
              }
        }
        mobileCard={(v) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[15px] font-medium text-slate-900">{v.narration}</p>
              <p className="mt-0.5 truncate text-label text-slate-500 tabular-nums">
                {v.docNo ?? 'Draft'} · {VOUCHER_LABEL[v.type]} · {formatDate(v.date)}
              </p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1.5">
              <Money paise={v.amountPaise} className="text-[15px] font-semibold text-slate-900" />
              <StatusBadge status={v.status} size="sm" />
            </div>
          </div>
        )}
      />
      {creating && (
        <Drawer
          title={`New ${VOUCHER_LABEL[creating].toLowerCase()} voucher`}
          description={siteCashToAssign ? 'Moves site cash not assigned to a site onto the site where it is. Change the site or the amount if needed.' : TYPE_HINT[creating]}
          width={creating === 'journal' ? '2xl' : 'lg'}
          onClose={() => {
            setCreating(null);
            setAssignTo('');
          }}
        >
          <VoucherForm
            key={`${creating}-${siteCashToAssign ? 'assign' : ''}`}
            type={creating}
            siteCashToAssign={siteCashToAssign}
            onSaved={(v) => {
              setCreating(null);
              setAssignTo('');
              void navigate({ to: '/vouchers/$id', params: { id: v.id } });
            }}
          />
        </Drawer>
      )}
    </div>
  );
}
