import { can, CASH_PAYMENT_DAY_LIMIT_PAISE, ERROR_MESSAGES, cashLimitForEntry, formatINR, SITE_CASH_KIND_LABEL, siteCashDayWarning, TRADE_LABEL, type Trade } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Calculator, CalendarDays, FolderKanban, HandCoins, HardHat, Plus, Tag, UserRound, Wallet } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Button, buttonClass, Callout, Card, DataTable, DetailList, DocPageSkeleton, Field, formatDate, Money, PageHeader, StatCard, StatusBadge, type Column } from '../../components/ui';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { useSettings } from '../../masterData';
import { PhotosCard, SiteSelect } from './parts';
import { CashCountDialog, differenceText, useCashCounts } from './CashCountDialog';
import { SiteFloatDialog } from './SiteFloatDialog';
import { rupees, SITE_CASH_PATH, siteCashDocKey, useSiteCash, type SiteCashDetail, type SiteCashEntry } from './SiteCashForm';

/** What an entry was for: the head of a spend, or the labourer given kharchi. */
const whatFor = (e: SiteCashEntry) => (e.kind === 'spend' ? (e.headName ?? 'Spend') : `Kharchi to ${e.labourName ?? 'a labourer'}`);

/**
 * Pass 8, 3.7 /site-cash: the cash at a site (Site Imprest, 1160) and what was paid from it.
 * A supervisor sees their own sites only; the office sees every site and approves from here or
 * the approvals inbox. The office tops the site up with a contra voucher that names the site (I-1),
 * and sees any 1160 cash that names no site, with a link to a correcting journal.
 */
export function SiteCashPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const [projectId, setProjectId] = useState('');
  const site = useSiteCash(projectId);
  const mayRecord = !!me && can(me.role, 'site_cash.record');
  // Pass 10, 3.5: count the cash in the box against the books.
  const [counting, setCounting] = useState(false);
  // Pass 11, 3.7: the office gives the site its cash from here.
  const [floating, setFloating] = useState(false);
  const mayGiveFloat = !!me && can(me.role, 'vouchers.create');
  const counts = useCashCounts(projectId);
  const lastCount = counts.data?.rows[0];
  const columns: Column<SiteCashEntry>[] = [
    { header: 'Date', width: '104px', cell: (e) => <span className="whitespace-nowrap tabular-nums">{formatDate(e.date)}</span> },
    {
      header: 'Paid for',
      cell: (e) => (
        <div className="min-w-0">
          <p className="font-medium text-slate-900">{whatFor(e)}</p>
          {e.paidFrom === 'own_upi' && <p className="mt-0.5 text-label font-medium text-blue-800">{`Paid from own UPI${e.upiRef ? ` · UTR ${e.upiRef}` : ''}`}</p>}
          {e.note && <p className="mt-0.5 truncate text-label text-slate-500">{e.note}</p>}
        </div>
      ),
    },
    { header: 'Amount', numeric: true, cell: (e) => <Money paise={e.amountPaise} className="font-medium" /> },
    { header: 'Status', cell: (e) => <StatusBadge status={e.status} size="sm" /> },
  ];
  return (
    <div>
      <PageHeader
        title="Site cash"
        description="Cash paid out at site: spends with a photo of the bill, and kharchi to labourers. A manager checks each one and the accountant approves it."
        actions={
          <div className="flex flex-wrap gap-2">
            {/* Pass 13, 1.2: spends paid from a supervisor's own UPI, and what is owed back. */}
            <Link to={'/site-cash/own-spends' as never} className={buttonClass({ variant: 'secondary' })}>
              <HandCoins className="size-4" aria-hidden="true" />
              {me?.role === 'supervisor' ? 'Paid from my UPI' : 'Own UPI spends'}
            </Link>
            {mayRecord && (
              <Link to="/site-cash/new" search={projectId ? { projectId } : {}} className={buttonClass()}>
                <Plus className="size-4" aria-hidden="true" />
                Pay from site cash
              </Link>
            )}
          </div>
        }
      />
      <div className="mb-4 max-w-sm">
        <Field label="Site">
          <SiteSelect value={projectId} onChange={setProjectId} />
        </Field>
      </div>
      {projectId && (
        <>
          <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <StatCard label="Cash at site" icon={Wallet} tone="green" loading={site.isPending} value={site.data ? rupees(site.data.cashHeldPaise) : '—'} sub="Approved entries only" />
            <StatCard
              label="Last count"
              icon={Calculator}
              tone={lastCount && lastCount.differencePaise !== 0 ? 'amber' : 'blue'}
              loading={counts.isPending}
              value={lastCount ? rupees(lastCount.countedPaise) : 'Not counted'}
              sub={lastCount ? `${formatDate(lastCount.countedOn)} · ${differenceText(lastCount.differencePaise)}` : 'Count the cash in the box each month'}
            />
          </div>
          {/* Pass 11, 3.7: a site with no cash yet, or short once the entries waiting are approved. */}
          {site.data && site.data.floatGiven === false && (
            <Callout tone="info" className="mb-4">
              {ERROR_MESSAGES.SITE_NO_FLOAT}
            </Callout>
          )}
          {!!site.data?.cashShortPaise && (
            <Callout tone="warning" role="status" className="mb-4">
              {ERROR_MESSAGES.SITE_CASH_SHORT(rupees(site.data.cashShortPaise))}
            </Callout>
          )}
          {site.data && (mayRecord || mayGiveFloat) && (
            <div className="mb-4 flex flex-col gap-2 sm:flex-row">
              {mayRecord && (
                <Button variant="secondary" icon={Calculator} onClick={() => setCounting(true)}>
                  Count cash
                </Button>
              )}
              {mayGiveFloat && (
                <Button variant="secondary" icon={Wallet} onClick={() => setFloating(true)}>
                  Give site float
                </Button>
              )}
            </div>
          )}
          {floating && site.data && <SiteFloatDialog project={site.data.project} cashShortPaise={site.data.cashShortPaise ?? 0} onClose={() => setFloating(false)} />}
          {counting && site.data && <CashCountDialog projectId={projectId} bookPaise={site.data.cashHeldPaise} onClose={() => setCounting(false)} />}
          {!!site.data?.unassignedPaise && site.data.siteCashAccountId && (
            <p className="mb-4 flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900">
              <span className="font-medium tabular-nums">{`Site cash not assigned to a site: ${rupees(site.data.unassignedPaise)}`}</span>
              <span className="text-amber-800">It was given before each top-up had to name a site, so no site shows it.</span>
              {me && can(me.role, 'vouchers.create') && (
                <Link to={'/vouchers' as never} search={{ new: 'journal', assignSiteCash: projectId } as never} className="font-medium text-blue-700 underline underline-offset-2">
                  Assign it to a site
                </Link>
              )}
            </p>
          )}
          <ErrorBanner error={site.error} />
          <DataTable
            label="Site cash entries"
            columns={columns}
            rows={site.data?.entries ?? []}
            rowKey={(e) => e.id}
            loading={site.isPending}
            onRowClick={(e) => void navigate({ to: '/site-cash/$id', params: { id: e.id } })}
            pageSize={25}
            empty="Nothing paid from site cash yet."
            mobileCard={(e) => (
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-[15px] font-medium text-slate-900">{whatFor(e)}</p>
                  <p className="mt-0.5 truncate text-label text-slate-500">
                    {formatDate(e.date)}
                    {e.note ? ` · ${e.note}` : ''}
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1.5">
                  <Money paise={e.amountPaise} className="font-medium" />
                  <StatusBadge status={e.status} size="sm" />
                </div>
              </div>
            )}
          />
        </>
      )}
    </div>
  );
}

const STEPS = { submit: 'Sent for checking', verify: 'Checked', approve: 'Approved and posted', reject: 'Sent back', cancel: 'Cancelled and reversed', discard: 'Discarded' };

/** /site-cash/$id: one entry with its photo, history and the next approval step. */
export function SiteCashDetailPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: siteCashDocKey(id), queryFn: () => api<SiteCashDetail>(`/api/site-cash/${id}`) });
  const me = useMe().data;
  if (q.error) return <DocLoadError error={q.error} backTo={SITE_CASH_PATH} backLabel="Site cash" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <SiteCashView e={q.data} />;
}

function SiteCashView({ e }: { e: SiteCashDetail }) {
  const me = useMe().data!;
  const navigate = useNavigate();
  const inputId = `sc-file-${e.id}`;
  const draft = e.status === 'draft';
  const mine = e.createdBy === me.id;
  // Pass 9, 3.8: Group 1's cash limit on a single spend, for the office that approves it.
  const office = me.role !== 'supervisor';
  const limit = useSettings(office).data?.get('cash.payment_day_limit_paise');
  const limitPaise = typeof limit === 'number' ? limit : CASH_PAYMENT_DAY_LIMIT_PAISE;
  const live = office && e.status !== 'cancelled';
  // Review M-5: and the day's total, for kharchi to one labourer or spends to one head at the site.
  const cashWarning =
    (live && e.kind === 'spend' ? cashLimitForEntry(e.amountPaise, limitPaise) : null) ??
    (live && e.cashDay ? siteCashDayWarning(e, e.cashDay, limitPaise, formatDate) : null);
  const { buttons, feedback } = useWorkflowActions({
    docType: 'site_cash',
    doc: e,
    submitRevision: e.updatedAt,
    labels: { submit: 'Send for approval', verify: 'Checked', approve: 'Approve and post' },
    dialogs: {
      cancel: { title: 'Cancel this entry?', description: 'The posting is reversed: the cash is back at the site and the head or the advance is undone.', label: 'Reason', confirm: 'Cancel entry', comment: true },
    },
    onDone: (a) => {
      if (a === 'discard') void navigate({ to: SITE_CASH_PATH });
    },
  });
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={SITE_CASH_PATH}>Site cash</BackLink>}
        title={`${rupees(e.amountPaise)} · ${whatFor(e)}`}
        badge={<StatusBadge status={e.status} />}
        meta={
          <>
            <span className="font-medium text-slate-700">{e.docNo ?? 'Numbered on approval'}</span>
            <span aria-hidden="true">·</span>
            <span>{SITE_CASH_KIND_LABEL[e.kind]}</span>
            <span aria-hidden="true">·</span>
            <span>{e.projectCode}</span>
          </>
        }
        actions={buttons}
      />
      {feedback && <div className="-mt-2 mb-5">{feedback}</div>}
      {cashWarning && (
        <section role="status" aria-label="Cash limit" className="mb-5">
          <Callout tone="warning" title={`Cash above ${rupees(limitPaise)}`}>
            <p>{cashWarning}</p>
          </Callout>
        </section>
      )}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <Card flush>
          <DetailList
            items={[
              {
                label: 'Amount',
                icon: Wallet,
                value: formatINR(e.amountPaise),
                // M-8: the posting is for the office; the site reads where the money came from.
                sub: me.role === 'supervisor' ? 'From the site’s cash' : e.kind === 'spend' ? `Dr ${e.headCode ?? ''} ${e.headName ?? ''}, Cr 1160 Site Imprest` : 'Dr 1150 Labour Advances, Cr 1160 Site Imprest',
              },
              e.kind === 'spend' ? { label: 'Paid for', icon: Tag, value: e.headName } : { label: 'Labourer', icon: HardHat, value: e.labourName, sub: 'Set off in their next wage payment' },
              { label: 'Site', icon: FolderKanban, value: `${e.projectCode} ${e.projectName}` },
              { label: 'Date', icon: CalendarDays, value: formatDate(e.date) },
              e.createdByName && { label: 'Recorded by', icon: UserRound, value: `${e.createdByName}${e.createdByRole ? ` (${e.createdByRole})` : ''}` },
              e.note && { label: 'Note', value: <span className="font-normal whitespace-pre-wrap text-slate-700">{e.note}</span>, wide: true },
              // Pass 12, 3.8: what the spend bought, against the job.
              e.itemId && {
                label: 'Bought',
                value: `${Number(e.itemQty ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${e.itemUom ?? ''} ${e.itemName ?? ''}`.trim(),
                sub: `${e.trade ? `For ${TRADE_LABEL[e.trade as Trade]}. ` : ''}Bought in cash, not in stock.`,
              },
              !e.itemId && e.trade && { label: 'For which trade?', value: TRADE_LABEL[e.trade as Trade] },
            ]}
          />
        </Card>
        <div className="min-w-0 space-y-5">
          <PhotosCard
            docType="site_cash"
            docId={e.id}
            files={e.attachments}
            canAdd={draft && mine}
            inputId={inputId}
            queryKey={siteCashDocKey(e.id)}
            empty={e.kind === 'spend' ? 'No photo yet. One is needed before it goes for approval.' : 'No photo (not needed for kharchi).'}
          />
          <DocHistory title="History" history={e.history} created={{ at: e.createdAt, by: e.createdByName }} stepLabels={STEPS} />
        </div>
      </div>
    </div>
  );
}
