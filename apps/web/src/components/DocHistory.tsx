import type { Action } from '@aghora/shared';
import type { LucideIcon } from 'lucide-react';
import { CircleCheck, CircleSlash, CircleX, Clock, FilePlus2, History, Send, ShieldCheck, Trash2, Undo2 } from 'lucide-react';
import { Link, useRouter } from '@tanstack/react-router';
import { useMe } from '../auth';
import { ACTION_LABEL, formatIstDateTime, type HistoryStep } from '../workflow';
import { Card } from './ui/Card';
import { cn } from './ui/cn';
import { StatusBadge } from './ui/StatusBadge';

/** Who took a step: "You", or the actor's name and role (the API names actors for office roles only). */
function actorLabel(h: HistoryStep, myId: string | undefined): string | null {
  if (h.actorId === myId) return 'You';
  if (!h.actorName) return null;
  return h.actorRole ? `${h.actorName} (${h.actorRole})` : h.actorName;
}

const STEP: Record<Action, { icon: LucideIcon; tone: string }> = {
  submit: { icon: Send, tone: 'bg-amber-50 text-amber-600 ring-amber-200' },
  verify: { icon: ShieldCheck, tone: 'bg-blue-50 text-blue-600 ring-blue-200' },
  approve: { icon: CircleCheck, tone: 'bg-emerald-50 text-emerald-600 ring-emerald-200' },
  reject: { icon: CircleX, tone: 'bg-red-50 text-red-600 ring-red-200' },
  cancel: { icon: Undo2, tone: 'bg-red-50 text-red-600 ring-red-200' },
  discard: { icon: Trash2, tone: 'bg-slate-100 text-slate-500 ring-slate-200' },
};

function Step({ icon: Icon, tone, last, children }: { icon: LucideIcon; tone: string; last: boolean; children: React.ReactNode }) {
  return (
    <li className="relative flex gap-3 pb-5 last:pb-0">
      {!last && <span aria-hidden="true" className="absolute top-8 bottom-0 left-[13px] w-px bg-slate-200" />}
      <span className={cn('relative flex size-7 shrink-0 items-center justify-center rounded-full ring-1 ring-inset', tone)}>
        <Icon className="size-3.5" aria-hidden="true" strokeWidth={2.2} />
      </span>
      <div className="min-w-0 flex-1 pt-0.5">{children}</div>
    </li>
  );
}

/**
 * Pass 11, 4.9: the audit trail's name for the record a detail page shows ("/bills/…" → purchase_bills),
 * so **All changes** can open `/audit` filtered to it. A page may also pass `audit` itself.
 */
const AUDIT_ENTITY: Array<[RegExp, string]> = [
  [/^\/vouchers\/([^/]+)$/, 'vouchers'],
  [/^\/bills\/([^/]+)$/, 'purchase_bills'],
  [/^\/debit-notes\/([^/]+)$/, 'debit_notes'],
  [/^\/invoices\/([^/]+)$/, 'sales_invoices'],
  [/^\/credit-notes\/([^/]+)$/, 'sales_credit_notes'],
  [/^\/indents\/([^/]+)$/, 'indents'],
  [/^\/purchase-orders\/([^/]+)$/, 'purchase_orders'],
  [/^\/deliveries\/([^/]+)$/, 'grns'],
  [/^\/quotations\/([^/]+)$/, 'quotations'],
  [/^\/channel-partners\/([^/]+)$/, 'channel_partners'],
  [/^\/labour\/wage-sheets\/([^/]+)$/, 'wage_sheets'],
  [/^\/quality\/([^/]+)$/, 'qa_inspections'],
  [/^\/handover\/([^/]+)$/, 'handovers'],
  [/^\/assets\/write-offs\/([^/]+)$/, 'asset_writeoffs'],
  [/^\/stock-control\/audits\/([^/]+)$/, 'stock_audits'],
  [/^\/jv\/approvals\/([^/]+)$/, 'jv_approvals'],
];
export function auditTargetFor(pathname: string): { entity: string; entityId: string } | null {
  for (const [re, entity] of AUDIT_ENTITY) {
    const m = re.exec(pathname);
    if (m) return { entity, entityId: m[m.length - 1]! };
  }
  return null;
}

/** Steps outside the shared workflow (e.g. a purchase order's short-close). */
const EXTRA_STEP: Record<string, { icon: LucideIcon; tone: string; label: string }> = {
  short_close: { icon: CircleSlash, tone: 'bg-slate-100 text-slate-600 ring-slate-200', label: 'Short-closed' },
};

/**
 * A document's approval history as a vertical timeline, oldest first: who did what, when,
 * the status it moved to and any comment. `created` adds the draft's creation at the top.
 */
export function DocHistory({
  history,
  created,
  title = 'Approval history',
  stepLabels,
  statusOf,
  audit,
}: {
  history: HistoryStep[];
  created?: { at: string; by?: string | null };
  title?: string;
  /** Words per step for this document type (e.g. approve → "Issued"). */
  stepLabels?: Partial<Record<string, string>>;
  /** The status pill to show for a step's new status (e.g. posted → approved). */
  statusOf?: (status: string) => string;
  /** The record in the audit trail, when the page's address does not name it. */
  audit?: { entity: string; entityId: string };
}) {
  const me = useMe().data;
  // Some tests render a page without a router: then there is no link to follow.
  const router = useRouter({ warn: false }) as ReturnType<typeof useRouter> | null;
  const target = audit ?? (router ? auditTargetFor(router.state.location.pathname) : null);
  const allChanges = router && target && (me?.role === 'owner' || me?.role === 'accountant');
  return (
    <Card title={title} titleId="history-h" actions={
        allChanges ? (
          <Link to={'/audit' as never} search={target as never} className="inline-flex items-center gap-1 text-sm font-medium text-blue-700 hover:underline">
            <History className="size-4" aria-hidden="true" />
            All changes
          </Link>
        ) : (
          <History className="size-4 text-slate-400" aria-hidden="true" />
        )
      } className="print:hidden" aria-labelledby="history-h">
      {history.length === 0 && !created ? (
        <p className="text-sm text-slate-500">Not submitted yet.</p>
      ) : (
        <ol>
          {created && (
            <Step icon={FilePlus2} tone="bg-slate-100 text-slate-500 ring-slate-200" last={false}>
              <p className="text-sm font-medium text-slate-900">Created</p>
              <p className="mt-0.5 text-label text-slate-500">
                {formatIstDateTime(created.at)}
                {created.by ? ` · ${created.by}` : ''}
              </p>
            </Step>
          )}
          {history.map((h, i) => {
            const who = actorLabel(h, me?.id);
            const extra = EXTRA_STEP[h.action];
            const s = STEP[h.action] ?? extra ?? { icon: Clock, tone: 'bg-slate-100 text-slate-500 ring-slate-200' };
            const label = stepLabels?.[h.action] ?? ACTION_LABEL[h.action] ?? extra?.label ?? h.action;
            return (
              <Step key={i} icon={s.icon} tone={s.tone} last={i === history.length - 1}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium text-slate-900">{label}</span>
                  {!extra && <StatusBadge status={statusOf ? statusOf(h.toStatus) : h.toStatus} size="sm" />}
                </div>
                <p className="mt-0.5 text-label text-slate-500">
                  {formatIstDateTime(h.at)}
                  {who ? ` · ${who}` : ''}
                </p>
                {h.comment && (
                  <p className="mt-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm whitespace-pre-wrap text-slate-700">{h.comment}</p>
                )}
              </Step>
            );
          })}
          {history.length === 0 && (
            <Step icon={Clock} tone="bg-white text-slate-400 ring-slate-200 ring-dashed" last>
              <p className="text-sm text-slate-500">Not submitted yet.</p>
            </Step>
          )}
        </ol>
      )}
    </Card>
  );
}
