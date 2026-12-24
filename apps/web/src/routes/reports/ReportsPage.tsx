import { useNavigate, useSearch } from '@tanstack/react-router';
import { fyOf, fyRange } from '@aghora/shared';
import { ArrowRightLeft, BookOpen, BookText, Banknote, Building2, FileCheck2, Handshake, Landmark, MailCheck, PackageOpen, Percent, Receipt, Scale, Store, TrendingDown, TrendingUp } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Card, PageHeader, Tabs } from '../../components/ui';
import { todayIst } from '../../workflow';
import { projectLabel, useAccounts, useParties, useProjects } from '../../masterData';
import { AccountPicker, AsOfPicker, FyPicker, MonthPicker, OptionSelect, RangePicker } from './controls';
import { monthOf, rangeOf } from './params';
import { DaybookPanel, GstPanel, LedgerPanel, ProjectCostPanel, TrialBalancePanel } from './panels';
import { PartnersYearEndPanel } from './PartnersYearEnd';
import { RetentionTagPanel } from './RetentionTagPanel';
import { CashLimitsPanel, QUARTERS, TdsQuarterPanel } from './Group1Panels';
import { BalanceSheetPanel, MsmeDuesPanel, ProfitLossPanel, TdsRegisterPanel } from './statements';
import { REPORT_TABS, type ReportSearch, type ReportTab } from './types';
import { GoodsNotBilledPanel } from './GoodsNotBilled';
import { DepreciationPanel } from './Depreciation';
import { BalanceConfirmationsPanel } from './BalanceConfirmations';

const ICONS: Record<ReportTab, LucideIcon> = {
  daybook: BookOpen,
  ledger: BookText,
  cashbank: Landmark,
  trial: Scale,
  project: Building2,
  gst: Receipt,
  retention: ArrowRightLeft,
  pl: TrendingUp,
  bs: FileCheck2,
  tds: Percent,
  msme: Store,
  partners: Handshake,
  cashlimits: Banknote,
  'goods-not-billed': PackageOpen,
  depreciation: TrendingDown,
  'balance-confirmations': MailCheck,
};
const TABS = REPORT_TABS.map((t) => ({ ...t, icon: ICONS[t.id] }));

/** Reports: the active tab and every filter live in the URL's search params. */
export function ReportsPage() {
  const search = useSearch({ strict: false }) as ReportSearch;
  const navigate = useNavigate();
  const tab: ReportTab = search.tab ?? 'daybook';
  const range = rangeOf(search);
  const accounts = useAccounts();
  const parties = useParties();
  const projects = useProjects();

  const set = (patch: ReportSearch) =>
    void navigate({
      to: '/reports',
      search: ((prev: ReportSearch) => ({ ...prev, ...patch })) as never,
      replace: true,
    });
  const switchTab = (next: ReportTab) =>
    // The account choice is per tab: a cash/bank account is not offered on the general ledger and vice versa.
    // Pass 10, 1.9: the small supplier dues' "As on 31 March" switch is not a date for the other tabs.
    set({ tab: next, accountId: undefined, ...(search.asOf === 'year-end' ? { asOf: undefined } : {}) });

  const ledgerAccounts = (accounts.data ?? []).filter((a) => !a.isGroup && a.active && (tab !== 'cashbank' || a.isCashBank));
  const dated = tab === 'daybook' || tab === 'ledger' || tab === 'cashbank' || tab === 'trial' || tab === 'project' || tab === 'pl';
  const asOf = search.asOf && search.asOf !== 'year-end' ? search.asOf : todayIst();
  const fy = search.fy ?? fyOf(todayIst());
  // Pass 10, 1.8: confirmations are asked as on 31 March of the year.
  const yearEnd = search.asOf && search.asOf !== 'year-end' ? search.asOf : fyRange(fyOf(todayIst())).to;

  const projectOptions = (projects.data ?? []).map((p) => ({ id: p.id, label: projectLabel(p) }));

  return (
    <div>
      <PageHeader title="Reports" description="Books of account, balances, project costing and GST for any period." />
      <Tabs tabs={TABS} value={tab} onChange={switchTab} label="Reports" />

      {tab !== 'retention' && tab !== 'msme' && <Card flush className="mb-5" bodyClassName="flex flex-wrap items-end gap-3 p-4">
        {dated && <RangePicker value={range} onChange={(r) => set(r)} />}
        {(tab === 'gst' || tab === 'cashlimits') && <MonthPicker value={monthOf(search)} onChange={(month) => set({ month })} />}
        {(tab === 'bs' || tab === 'goods-not-billed') && <AsOfPicker value={asOf} onChange={(d) => set({ asOf: d })} />}
        {tab === 'balance-confirmations' && <AsOfPicker value={yearEnd} onChange={(d) => set({ asOf: d })} />}
        {(tab === 'tds' || tab === 'partners' || tab === 'depreciation') && <FyPicker value={fy} onChange={(v) => set({ fy: v })} />}
        {tab === 'tds' && (
          <OptionSelect label="Quarter" any="Whole year" value={search.quarter ?? ''} onChange={(q) => set({ quarter: q || undefined })} options={[...QUARTERS]} />
        )}
        {(tab === 'ledger' || tab === 'cashbank') && (
          <>
            <div className="hidden basis-full md:block" aria-hidden="true" />
            <AccountPicker accounts={ledgerAccounts} value={search.accountId ?? ''} onChange={(accountId) => set({ accountId })} />
            <OptionSelect
              label="Party (optional)"
              any="All parties"
              value={search.partyId ?? ''}
              onChange={(partyId) => set({ partyId })}
              options={(parties.data ?? []).map((p) => ({ id: p.id, label: p.name }))}
            />
            <OptionSelect
              label="Project (optional)"
              any="All projects"
              value={search.projectId ?? ''}
              onChange={(projectId) => set({ projectId })}
              options={projectOptions}
            />
          </>
        )}
        {(tab === 'project' || tab === 'goods-not-billed') && (
          <OptionSelect label="Project (optional)" any="All projects" value={search.projectId ?? ''} onChange={(projectId) => set({ projectId })} options={projectOptions} />
        )}
      </Card>}

      {tab === 'daybook' && <DaybookPanel range={range} />}
      {(tab === 'ledger' || tab === 'cashbank') && (
        <LedgerPanel key={tab} range={range} accountId={search.accountId ?? ''} partyId={search.partyId ?? ''} projectId={search.projectId ?? ''} />
      )}
      {tab === 'trial' && <TrialBalancePanel range={range} />}
      {tab === 'project' && <ProjectCostPanel range={range} projectId={search.projectId ?? ''} />}
      {tab === 'gst' && <GstPanel month={monthOf(search)} />}
      {tab === 'retention' && <RetentionTagPanel />}
      {tab === 'pl' && <ProfitLossPanel range={range} />}
      {tab === 'bs' && <BalanceSheetPanel asOf={asOf} />}
      {tab === 'tds' && (search.quarter ? <TdsQuarterPanel fy={fy} quarter={search.quarter} /> : <TdsRegisterPanel fy={fy} />)}
      {tab === 'cashlimits' && <CashLimitsPanel month={monthOf(search)} />}
      {tab === 'msme' && <MsmeDuesPanel yearEnd={search.asOf === 'year-end'} onYearEnd={(on) => set({ asOf: on ? 'year-end' : undefined })} />}
      {tab === 'partners' && <PartnersYearEndPanel fy={fy} />}
      {tab === 'depreciation' && <DepreciationPanel fy={fy} />}
      {tab === 'balance-confirmations' && <BalanceConfirmationsPanel asOf={yearEnd} />}
      {tab === 'goods-not-billed' && <GoodsNotBilledPanel asOf={asOf} projectId={search.projectId ?? ''} />}
    </div>
  );
}
