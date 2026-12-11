import { useNavigate, useSearch } from '@tanstack/react-router';
import { Tabs } from '../../components/Tabs';
import { projectLabel, useAccounts, useParties, useProjects } from '../../masterData';
import { AccountPicker, MonthPicker, OptionSelect, RangePicker } from './controls';
import { monthOf, rangeOf } from './params';
import { DaybookPanel, GstPanel, LedgerPanel, ProjectCostPanel, TrialBalancePanel } from './panels';
import { REPORT_TABS, type ReportSearch, type ReportTab } from './types';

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
    set({ tab: next, accountId: undefined });

  const ledgerAccounts = (accounts.data ?? []).filter((a) => !a.isGroup && a.active && (tab !== 'cashbank' || a.isCashBank));
  const dated = tab === 'daybook' || tab === 'ledger' || tab === 'cashbank' || tab === 'trial' || tab === 'project';

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Reports</h1>
      <Tabs tabs={REPORT_TABS} value={tab} onChange={switchTab} label="Reports" />

      <div className="space-y-3">
        {dated && <RangePicker value={range} onChange={(r) => set(r)} />}
        {tab === 'gst' && <MonthPicker value={monthOf(search)} onChange={(month) => set({ month })} />}
        {(tab === 'ledger' || tab === 'cashbank') && (
          <>
            <AccountPicker accounts={ledgerAccounts} value={search.accountId ?? ''} onChange={(accountId) => set({ accountId })} />
            <div className="grid gap-3 sm:max-w-2xl sm:grid-cols-2">
              <OptionSelect
                label="Party (optional)"
                any="All parties"
                value={search.partyId ?? ''}
                onChange={(partyId) => set({ partyId })}
                options={(parties.data ?? []).map((p) => ({
                  id: p.id,
                  label: p.name,
                }))}
              />
              <OptionSelect
                label="Project (optional)"
                any="All projects"
                value={search.projectId ?? ''}
                onChange={(projectId) => set({ projectId })}
                options={(projects.data ?? []).map((p) => ({
                  id: p.id,
                  label: projectLabel(p),
                }))}
              />
            </div>
          </>
        )}
        {tab === 'project' && (
          <div className="sm:max-w-md">
            <OptionSelect
              label="Project (optional)"
              any="All projects"
              value={search.projectId ?? ''}
              onChange={(projectId) => set({ projectId })}
              options={(projects.data ?? []).map((p) => ({
                id: p.id,
                label: projectLabel(p),
              }))}
            />
          </div>
        )}
      </div>

      {tab === 'daybook' && <DaybookPanel range={range} />}
      {(tab === 'ledger' || tab === 'cashbank') && (
        <LedgerPanel key={tab} range={range} accountId={search.accountId ?? ''} partyId={search.partyId ?? ''} projectId={search.projectId ?? ''} />
      )}
      {tab === 'trial' && <TrialBalancePanel range={range} />}
      {tab === 'project' && <ProjectCostPanel range={range} projectId={search.projectId ?? ''} />}
      {tab === 'gst' && <GstPanel month={monthOf(search)} />}
    </div>
  );
}
