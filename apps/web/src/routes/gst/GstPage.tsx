import { can, formatINR } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { BadgePercent, FileCheck2, FileText, HandCoins, Scale, ShieldAlert, Upload } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { useMe } from '../../auth';
import { bpsPct, monthLabel, useSearchParam } from '../../components/charts';
import { Button, Callout, formatRupees, Input, PageHeader, StatCard, Tabs } from '../../components/ui';
import { todayIst } from '../../workflow';
import { AdvancesTab } from './AdvancesTab';
import { CreditPanel } from './CreditPanel';
import { PayablePanel } from './PayablePanel';
import { SetOffDialog } from './SetOffDialog';
import { OutwardTab } from './OutwardTab';
import { ImportDialog, ReconTab } from './ReconTab';
import { GST_KEY, type GstMonth } from './types';

type Tab = 'recon' | 'outward' | 'advances';

/** Last month by default: the month whose returns are being prepared. */
function defaultPeriod(): string {
  const [y, m] = todayIst().split('-').map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/** M4 GST: GSTR-2B reconciliation, outward supplies (GSTR-1 style), GST on advances, month summary. */
export function GstPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const fromUrl = useSearchParam('period');
  const period = fromUrl && /^\d{4}-(0[1-9]|1[0-2])$/.test(fromUrl) ? fromUrl : defaultPeriod();
  const [tab, setTab] = useState<Tab>('recon');
  const [importing, setImporting] = useState(false);
  const [settingOff, setSettingOff] = useState(false);
  const canManage = !!me && can(me.role, 'gst.manage');
  const summary = useQuery({ queryKey: [...GST_KEY, 'summary', period], queryFn: () => api<GstMonth>(`/api/gst/summary?period=${period}`), refetchOnWindowFocus: 'always' });
  const s = summary.error ? undefined : summary.data;
  const r = s?.reconciliation;
  const setPeriod = (p: string) => void navigate({ to: '/gst', search: { period: p } as never, replace: true });

  return (
    <div>
      <PageHeader
        title="GST"
        description={`Returns workspace for ${monthLabel(period)}: purchase bills against GSTR-2B, outward supplies, and tax on advances.`}
        actions={
          <>
            <label className="flex items-center gap-2 text-sm text-slate-600">
              <span className="sr-only md:not-sr-only">Return period</span>
              <Input type="month" aria-label="Return period" value={period} max={todayIst().slice(0, 7)} onChange={(e) => e.target.value && setPeriod(e.target.value)} className="w-40" />
            </label>
            {canManage && (
              <Button icon={Upload} onClick={() => setImporting(true)}>
                Import GSTR-2B
              </Button>
            )}
          </>
        }
      />
      <div className="space-y-5">
        <ErrorBanner error={summary.error} />
        {summary.error && <Button variant="secondary" onClick={() => void summary.refetch()}>Retry GST summary</Button>}
        <div className="grid grid-cols-2 gap-3 md:gap-4 xl:grid-cols-5">
          <StatCard label="Output GST" value={s ? formatRupees(s.outputTaxPaise) : '—'} sub="On approved sales invoices and advances" icon={BadgePercent} tone="blue" loading={summary.isPending} />
          <StatCard label="Input tax credit" value={s ? formatRupees(s.inputTaxPaise) : '—'} sub="On approved purchase bills" icon={FileCheck2} tone="green" loading={summary.isPending} />
          <StatCard
            label="Net GST payable"
            value={s ? formatRupees(s.netPayablePaise) : '—'}
            sub={s && s.carryForwardPaise > 0 ? `${formatRupees(s.carryForwardPaise)} credit carried forward` : 'After set-off (Rule 88A order)'}
            icon={Scale}
            tone="violet"
            loading={summary.isPending}
          />
          <StatCard
            label="ITC at risk"
            value={r ? formatINR(r.itcAtRiskPaise) : '—'}
            sub={r ? `${r.openIssues} to review · ${r.flagged} held${r.staleCount ? ` · ${r.staleCount} to refresh` : ''}` : summary.error ? 'Summary unavailable' : 'Import GSTR-2B to check'}
            icon={ShieldAlert}
            tone={(r?.itcAtRiskPaise ?? 0) > 0 ? 'red' : 'slate'}
            loading={summary.isPending}
          />
          <StatCard
            label="2B match rate"
            value={bpsPct(r?.matchRateBps ?? null, 1)}
            sub={r?.import ? `${r.counts.matched} of ${r.total - r.counts.missing_in_books} bills matched` : summary.error ? 'Summary unavailable' : 'No GSTR-2B imported'}
            icon={FileText}
            tone="amber"
            loading={summary.isPending}
            className="col-span-2 xl:col-span-1"
          />
        </div>

        {s && (
          <div className="grid gap-5 lg:grid-cols-2">
            <PayablePanel
              s={s}
              onMarkAdvances={() => setTab('advances')}
              setOff={
                canManage ? (
                  s.gstr3bFiled ? (
                    <Button size="sm" onClick={() => setSettingOff(true)}>
                      Set off and pay
                    </Button>
                  ) : (
                    <p className="text-xs text-slate-500">Mark GSTR-3B as filed in Due dates to set off and pay.</p>
                  )
                ) : null
              }
            />
            <CreditPanel key={`${period}-${s.portalCredit?.enteredAt ?? ''}`} period={period} s={s} canManage={canManage} />
          </div>
        )}

        <Callout tone="info" title="Prepared for your CA">
          Compare posted bills with the imported statement. Your CA reviews and files returns on the GST portal.
        </Callout>

        <Tabs
          label="GST sections"
          value={tab}
          onChange={setTab}
          className="mb-0"
          tabs={[
            { id: 'recon', label: 'GSTR-2B reconciliation', icon: FileCheck2, count: r ? r.openIssues + (r.staleCount ?? 0) : undefined },
            { id: 'outward', label: 'Outward supplies (GSTR-1)', icon: FileText },
            { id: 'advances', label: 'Advances', icon: HandCoins },
          ]}
        />
        {tab === 'recon' && <ReconTab period={period} canManage={canManage} onImport={() => setImporting(true)} />}
        {tab === 'outward' && <OutwardTab period={period} />}
        {tab === 'advances' && <AdvancesTab canManage={canManage} />}
      </div>
      {settingOff && s && <SetOffDialog s={s} onClose={() => setSettingOff(false)} />}
      {importing && <ImportDialog period={period} onClose={() => setImporting(false)} />}
    </div>
  );
}
