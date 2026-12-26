import { DOC_TYPES, formatINR, type DocType } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowUpRight, CircleCheckBig, Paperclip } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { AttachmentList } from '../../components/Attachments';
import { DocIcon } from '../../components/DocIcon';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, buttonClass, Card, EmptyState, formatDate, formatRupees, PageHeader, Skeleton, StatusBadge, Tabs } from '../../components/ui';
import { inboxAmountPaise, inboxQuery, WorkflowActions, type InboxItem } from '../../components/WorkflowActions';
import { byId, projectLabel, useProjects } from '../../masterData';
import { DOC_API_PATH, DOC_DETAIL_ROUTE, DOC_LABEL, showsAmount, type Attachment } from '../../workflow';

/** The document's attachments, loaded from its detail endpoint when the row is expanded. */
function DocFiles({ item }: { item: InboxItem }) {
  const doc = useQuery({
    queryKey: ['doc', item.docType, item.id],
    queryFn: () => api<{ attachments: Attachment[] }>(`${DOC_API_PATH[item.docType]}/${item.id}`),
  });
  if (doc.error) return <ErrorBanner error={doc.error} />;
  if (!doc.data) return <p className="text-sm text-slate-500">Loading files…</p>;
  return <AttachmentList files={doc.data.attachments} />;
}

function InboxRow({ item, project }: { item: InboxItem; project: string }) {
  const [showFiles, setShowFiles] = useState(false);
  const label = item.pendingChange ? `${DOC_LABEL[item.docType]} change` : DOC_LABEL[item.docType];
  // A change to an issued order is read on the order, with its before and after, then decided there.
  const reviewOnly = item.pendingChange || item.docType === 'rectification' || item.docType === 'work_order' || item.docType === 'jv_approval';
  return (
    <li className="px-4 py-4 md:px-5" aria-label={`${label} ${item.narration}`}>
      <div className="flex gap-3 md:gap-4">
        <DocIcon type={item.docType} className="hidden sm:flex" />
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-[15px] font-medium whitespace-pre-wrap text-slate-900">{item.narration}</p>
              <p className="mt-0.5 text-label text-slate-500">
                {label} · {formatDate(item.date)}
                {project && ` · ${project}`}
              </p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1.5">
              {showsAmount(item.docType, item.amountPaise) && <p className="text-base font-semibold text-slate-900 tabular-nums">{formatINR(item.amountPaise)}</p>}
              {item.pendingChange ? <Badge tone="amber">Change waiting</Badge> : <StatusBadge status={item.status} size="sm" />}
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
            <div className="flex flex-wrap items-center gap-1">
              <Link
                to={DOC_DETAIL_ROUTE[item.docType]}
                params={{ id: item.id }}
                className={buttonClass({ variant: 'ghost', size: 'sm', className: '-ml-2.5 text-blue-700 hover:text-blue-800' })}
              >
                {item.pendingChange ? 'Review change' : item.docType === 'rectification' ? 'Review repair' : item.docType === 'work_order' ? 'Review work order' : item.docType === 'jv_approval' ? 'Review JV approval' : 'Open ' + sentenceLower(label)}
                <ArrowUpRight className="size-3.5" aria-hidden="true" />
              </Link>
              <button
                type="button"
                className={buttonClass({ variant: 'ghost', size: 'sm' })}
                aria-expanded={showFiles}
                onClick={() => setShowFiles((s) => !s)}
              >
                <Paperclip className="size-3.5" aria-hidden="true" />
                {showFiles ? 'Hide files' : 'Show files'}
              </button>
            </div>
            {/* These decisions require reviewed evidence or scope and a version absent from the inbox. */}
            {!reviewOnly && <WorkflowActions docType={item.docType} doc={item} only={['verify', 'approve', 'reject']} awaitingMe />}
          </div>
          {showFiles && (
            <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3">
              <DocFiles item={item} />
            </div>
          )}
        </div>
      </div>
    </li>
  );
}


/** "Purchase bill" → "purchase bill", but acronyms stay ("JV approval", "RA bill"). */
const sentenceLower = (label: string) => label.replace(/^[A-Z][a-z]/, (m) => m.toLowerCase());

const TYPE_TAB: Record<DocType, string> = {
  voucher: 'Vouchers',
  purchase_bill: 'Bills',
  sales_invoice: 'Invoices',
  wage_sheet: 'Wage sheets',
  indent: 'Indents',
  purchase_order: 'Purchase orders',
  grn: 'Deliveries',
  vendor_verification: 'Vendor visits',
  work_order: 'Work orders',
  measurement: 'Measurements',
  ra_bill: 'RA bills',
  dpr: 'Daily reports',
  attendance_day: 'Attendance',
  stock_audit: 'Stock audits',
  stock_transfer: 'Transfers',
  wastage: 'Wastage',
  asset_verification: 'Asset check-ins',
  asset_writeoff: 'Write-offs',
  qa_inspection: 'Inspections',
  snag: 'Snags',
  rectification: 'Fixes',
  handover: 'Handovers',
  dlp_ticket: 'Defect tickets',
  warranty: 'Warranties',
  quotation: 'Quotations',
  jv_approval: 'JV approvals',
  channel_partner: 'Channel partners',
  debit_note: 'Debit notes',
  sales_credit_note: 'Credit notes',
  wo_variation: 'Work order variations',
  site_cash: 'Site cash',
  lead: 'Leads',
  opening_balance: 'Opening balances',
  job_measurement: 'Client measurements',
  hire_meter_log: 'Hire readings',
};

/** Documents of every type waiting for the signed-in user's verify or approve step, oldest first. */
export function ApprovalsPage() {
  const inbox = useQuery(inboxQuery);
  const projects = byId(useProjects().data);
  const projectName = (id: string | null) => (id && projects.get(id) ? projectLabel(projects.get(id)!) : '');
  const [type, setType] = useState<DocType | ''>('');
  const items = inbox.data ?? [];
  const shown = items.filter((i) => !type || i.docType === type);
  const total = inboxAmountPaise(items);

  const tabs = [
    { id: '' as const, label: 'All', count: items.length },
    ...DOC_TYPES.filter((t) => items.some((i) => i.docType === t)).map((t) => ({ id: t, label: TYPE_TAB[t], count: items.filter((i) => i.docType === t).length })),
  ];

  return (
    <div>
      <PageHeader
        title="Approvals"
        description={
          inbox.data && items.length > 0
            ? `${items.length} document${items.length === 1 ? '' : 's'} worth ${formatRupees(total)} waiting for you, oldest first.`
            : 'Documents waiting for your verification or approval.'
        }
      />
      <ErrorBanner error={inbox.error} />
      {inbox.isPending ? (
        <Card flush>
          <ul className="divide-y divide-slate-100">
            {[0, 1, 2].map((i) => (
              <li key={i} className="flex gap-4 px-5 py-5">
                <Skeleton className="size-9 rounded-lg" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-4 w-1/3" />
                  <Skeleton className="h-3 w-1/4" />
                </div>
                <Skeleton className="h-5 w-24" />
              </li>
            ))}
          </ul>
        </Card>
      ) : items.length === 0 ? (
        <EmptyState bordered icon={CircleCheckBig} title="You're all caught up" description="Nothing is waiting for you." />
      ) : (
        <>
          {tabs.length > 2 && <Tabs label="Document type" tabs={tabs as never} value={type} onChange={setType} className="mb-4" />}
          <Card flush>
            <ul className="divide-y divide-slate-100">
              {shown.map((item) => (
                <InboxRow key={`${item.docType}:${item.id}`} item={item} project={projectName(item.projectId)} />
              ))}
            </ul>
          </Card>
        </>
      )}
    </div>
  );
}
