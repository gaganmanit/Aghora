import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { compactRupees } from '../components/charts';
import { setTokens } from '../api';
import { PROJECT, SETTINGS, user } from '../test-fixtures';
import { renderApp, testQueryClient } from '../test-utils';
import { ME_KEY } from '../auth';
import { useModuleSummaries } from './modules';
import { DESIGNS, designById } from './registry';
import type { DashboardSummary, DesignState, ProcurementSummary } from './types';

const owner = user('owner');
const manager = user('manager');

const fig = (count: number, valuePaise: number) => ({ count, valuePaise });
const procurement: ProcurementSummary = {
  openPos: fig(4, 52_00_000_00),
  dueThisWeek: fig(1, 43_260_00),
  overduePos: fig(2, 1_32_940_00),
  unverifiedVendors: 1,
  pendingIndents: 3,
  stockByProject: [{ projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, valuePaise: 5_60_000_00 }],
  stockValuePaise: 5_60_000_00,
  recentGrns: [{ id: 'g1', docNo: 'GRN/26-27/00002', grnDate: '2026-12-11', vendorName: 'Bhopal Steel & Hardware', projectCode: PROJECT.code, acceptedValuePaise: 1_27_800_00, hasRejection: false }],
  dueNext15: fig(0, 0),
  pipeline: { requested: 3, approvedNotOrdered: 1, awaitingApproval: fig(2, 1_82_760_00), issued: fig(1, 43_000_00), partReceived: fig(1, 90_000_00), receivedThisFy: fig(9, 13_00_000_00) },
  poValueByMonth: [
    { month: '2026-11', valuePaise: 2_40_000_00, count: 3 },
    { month: '2026-12', valuePaise: 2_40_484_00, count: 2 },
  ],
  topVendors: { totalVendors: 4, totalValuePaise: 14_00_000_00, top: [{ vendorId: 'v1', name: 'Shree Cement Traders', valuePaise: 7_20_000_00, orders: 4, shareBps: 5000 }] },
  delivery: { deliveries: 11, onTimeBps: 6400, closedOrders: 10, inFullBps: 9000, avgDaysToDeliver: 7.8 },
  vendorExceptions: [],
  lowStock: [{ projectId: PROJECT.id, projectCode: PROJECT.code, itemId: 'i1', itemName: 'Binding wire', uom: 'kg', qty: '25', reorderLevel: '25' }],
  lowStockCount: 1,
  payablesAging: [
    { label: '0-15 days', paise: 1_98_084_00, count: 2 },
    { label: '16-30 days', paise: 0, count: 0 },
    { label: '31-45 days', paise: 0, count: 0 },
    { label: 'Over 45 days', paise: 0, count: 0 },
  ],
  billsDueNext7: fig(0, 0),
  billsOverdue: fig(3, 6_63_200_00),
};
const summary: DashboardSummary = {
  asOf: '2026-12-12',
  fy: '26-27',
  fyFrom: '2026-04-01',
  cashBankPaise: 26_78_150_00,
  receivablesPaise: 5_16_000_00,
  payablesPaise: 8_61_284_00,
  recent: [],
  openCounts: { draft: 0, submitted: 0, verified: 0 },
  open: [],
  projects: [],
  procurement,
};

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

let design: DesignState;
let puts: Array<{ url: string; body: unknown }>;
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  design = { userDesign: null, companyDefault: 'classic', effective: 'classic' };
  puts = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(owner)),
    http.get('/api/dashboard/summary', () => HttpResponse.json(summary)),
    http.get('/api/dashboard/design', () => HttpResponse.json(design)),
    http.put('/api/dashboard/design', async ({ request }) => {
      const body = (await request.json()) as { designId: string | null };
      puts.push({ url: '/api/dashboard/design', body });
      design = { ...design, userDesign: body.designId, effective: body.designId ?? design.companyDefault };
      return HttpResponse.json(design);
    }),
    http.put('/api/dashboard/design/default', async ({ request }) => {
      const body = (await request.json()) as { designId: string };
      puts.push({ url: '/api/dashboard/design/default', body });
      design = { ...design, companyDefault: body.designId, effective: design.userDesign ?? body.designId };
      return HttpResponse.json(design);
    }),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/gst/summary', () => HttpResponse.json({ reconciliation: { itcAtRiskPaise: 60_480_00, openIssues: 4 } })),
    http.get('/api/escalations/tickets', () => HttpResponse.json([{ level: 3 }, { level: 1 }])),
    http.get('/api/dms/tree', () => HttpResponse.json({ total: 5, expiringSoon: 2, expired: 1, tags: [], categories: [] })),
  );
});

describe('Dashboard design registry', () => {
  it('keeps Classic as design 0 and every id unique, with research for each new design', () => {
    expect(DESIGNS[0]).toMatchObject({ id: 'classic', pass: 0 });
    expect(new Set(DESIGNS.map((d) => d.id)).size).toBe(DESIGNS.length);
    for (const d of DESIGNS.slice(1)) expect(d.sources).toMatch(/^docs\/research\/dashboards\/pass-\d\d\.md$/);
    expect(designById('no-such-design').id).toBe('classic');
  });
});

describe('Dashboard page', () => {
  it('shows a waiting PO change as "Change waiting", and adds only what the change adds to the approvals total', async () => {
    const base = { projectId: PROJECT.id, createdBy: manager.id, createdAt: '2026-12-11T05:00:00.000Z', date: '2026-12-11' };
    const bill = { ...base, docType: 'purchase_bill', id: 'b1', status: 'verified', amountPaise: 11_800_00, narration: 'Shree Traders cement bill' };
    // The order was ₹44,808 and was approved before; the change adds ₹9,000 (new total ₹53,808).
    const change = { ...base, docType: 'purchase_order', id: 'p1', status: 'posted', amountPaise: 53_808_00, changePaise: 9_000_00, pendingChange: true, narration: 'Change to PO/26-27/00001 (Shree Cement): Slab grew' };
    // A change that lowers an order adds nothing.
    const lower = { ...change, id: 'p2', amountPaise: 30_000_00, changePaise: -14_808_00, narration: 'Change to PO/26-27/00002 (Shree Cement): Fewer bags' };
    server.use(http.get('/api/approvals/inbox', () => HttpResponse.json([bill, change, lower])));
    renderApp('/');
    expect(await screen.findByText('₹20,800 waiting for you')).toBeTruthy();
    const row = (await screen.findByText(/Slab grew/)).closest('a')!;
    expect(within(row).getByText('Change waiting')).toBeTruthy();
    expect(within(row).queryByText('Approved')).toBeNull();
    expect(within(row).getByText(/Purchase order change/)).toBeTruthy();
  });

  it('Procurement control adds only a PO change\'s difference to "Waiting for your approval"', async () => {
    design = { userDesign: 'procurement-control', companyDefault: 'classic', effective: 'procurement-control' };
    const base = { projectId: PROJECT.id, createdBy: manager.id, createdAt: '2026-12-11T05:00:00.000Z', date: '2026-12-11' };
    const change = { ...base, docType: 'purchase_order', id: 'p1', status: 'posted', amountPaise: 53_808_00, changePaise: 9_000_00, pendingChange: true, narration: 'Change to PO/26-27/00001 (Shree Cement): Slab grew' };
    server.use(http.get('/api/approvals/inbox', () => HttpResponse.json([change])));
    renderApp('/');
    const card = await screen.findByRole('region', { name: 'Needs your approval' });
    expect(await within(card).findByText('Change waiting')).toBeTruthy();
    expect(await screen.findByText('₹9,000')).toBeTruthy();
  });

  it('shows Classic when that is the effective design', async () => {
    renderApp('/');
    expect(await screen.findByText(/Cash & bank|Cash and bank/)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Attention required' })).toBeNull();
  });

  it('shows Procurement control with the attention list, most urgent first, linking to filtered lists', async () => {
    design = { userDesign: 'procurement-control', companyDefault: 'classic', effective: 'procurement-control' };
    renderApp('/');
    const attention = await screen.findByRole('region', { name: 'Attention required' });
    const labels = (await within(attention).findAllByRole('link')).map((a) => a.textContent ?? '');
    // Red lines (overdue, escalated to level 3) come before amber and blue ones.
    expect(labels[0]).toMatch(/Deliveries overdue/);
    expect(labels.findIndex((l) => /Escalated to level 3/.test(l))).toBeLessThan(labels.findIndex((l) => /Indents to approve/.test(l)));
    expect(within(attention).getByRole('link', { name: /Deliveries overdue/ }).getAttribute('href')).toBe('/purchase-orders?tab=overdue');
    expect(within(attention).getByRole('link', { name: /ITC at risk in GSTR-2B/ }).getAttribute('href')).toBe('/gst');
    expect(within(attention).getByRole('link', { name: /ITC at risk in GSTR-2B/ }).textContent).toMatch(/₹60,480 of ITC.*4$/);
    expect(within(attention).getByRole('link', { name: /Documents expired/ })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Vendor performance' }).textContent).toContain('Shree Cement Traders');
  });

  it("adds the other modules' late items to the attention list and shows their tiles", async () => {
    design = { userDesign: 'procurement-control', companyDefault: 'classic', effective: 'procurement-control' };
    server.use(
      http.get('/api/quality/summary', () =>
        HttpResponse.json({ inspections: { passRatePct: 80, openFails: 2, awaitingSignoff: 1 }, snags: { open: 4, overdue: 1 }, dlpTickets: { open: 1, overdue: 0 }, warranties: { expiring: 1, alertDays: 60 } }),
      ),
      http.get('/api/sales/summary', () =>
        HttpResponse.json({
          leads: { open: 8 },
          followUps: { overdue: 3, dueToday: 1 },
          quotes: { sentOpen: 2, sentOpenValuePaise: 79_56_15_000, awaitingApproval: 1 },
          conversionBps: 8000,
          bookings: { thisMonth: 2, thisMonthValuePaise: 85_75_50_000, expiredHolds: 0 },
          receivables: { totalPaise: 0, d90_plus: 0 },
        }),
      ),
      http.get('/api/contracts/summary', () =>
        HttpResponse.json({ workOrders: { active: 2, activeValuePaise: 1, awaitingApproval: 0 }, raBills: { pending: 1, pendingTotalPaise: 2_94_500, approvedFyNetPaise: 0 }, retentionHeldPaise: 0, measurements: { awaitingVerification: 0 } }),
      ),
      ...['dpr', 'inventory', 'jv'].map((m) => http.get(`/api/${m}/summary`, () => new HttpResponse(null, { status: 403 }))),
    );
    renderApp('/');
    const attention = await screen.findByRole('region', { name: 'Attention required' });
    const fails = await within(attention).findByRole('link', { name: /Failed inspections not cleared/ });
    expect(fails.getAttribute('href')).toBe('/quality');
    expect(within(attention).getByRole('link', { name: /Lead follow-ups overdue/ }).getAttribute('href')).toBe('/leads/follow-ups');
    expect(within(attention).getByRole('link', { name: /Snags overdue/ })).toBeTruthy();
    // The owner sees RA bills waiting in "Waiting for your approval", not as a line of their own.
    expect(within(attention).queryByRole('link', { name: /RA bills awaiting approval/ })).toBeNull();
    const tiles = await screen.findByRole('region', { name: 'Across the business' });
    expect(within(tiles).getByText('Quality')).toBeTruthy();
    expect(within(tiles).getByText('Sales')).toBeTruthy();
    expect(within(tiles).getByText('Contracts')).toBeTruthy();
    expect(within(tiles).queryByText('JV land')).toBeNull();
  });

  it('previews another design from ?design= and saves it only on "Use this design"', async () => {
    renderApp('/?design=procurement-control');
    const bar = await screen.findByRole('region', { name: 'Design preview' });
    expect(bar.textContent).toContain('Previewing Procurement control');
    expect(puts).toHaveLength(0);
    await userEvent.click(within(bar).getByRole('button', { name: 'Use this design' }));
    await waitFor(() => expect(puts).toEqual([{ url: '/api/dashboard/design', body: { designId: 'procurement-control' } }]));
  });
});

describe('Dashboard design in Settings', () => {
  it('lists every design with a preview image, and lets the owner use one and set the company default', async () => {
    renderApp('/settings');
    const classic = await screen.findByRole('listitem', { name: 'Classic design' });
    const pc = screen.getByRole('listitem', { name: 'Procurement control design' });
    expect(await within(classic).findByText('Company default')).toBeTruthy();
    expect(within(pc).getByText('Pass 1')).toBeTruthy();
    expect(within(pc).getByRole('img', { name: /Procurement control dashboard/ }).getAttribute('src')).toBe(designById('procurement-control').thumbnail);
    expect(within(pc).getByRole('link', { name: 'Preview' }).getAttribute('href')).toBe('/?design=procurement-control');

    await userEvent.click(await within(pc).findByRole('button', { name: 'Use this design' }));
    await waitFor(() => expect((within(pc).getByRole('button', { name: 'In use' }) as HTMLButtonElement).disabled).toBe(true));
    await userEvent.click(within(pc).getByRole('button', { name: 'Make company default' }));
    await waitFor(() => expect(within(pc).getByText('Company default')).toBeTruthy());
    expect(puts).toEqual([
      { url: '/api/dashboard/design', body: { designId: 'procurement-control' } },
      { url: '/api/dashboard/design/default', body: { designId: 'procurement-control' } },
    ]);
  });

  it('gives a manager the picker in My account without the company default', async () => {
    server.use(http.get('/api/me', () => HttpResponse.json(manager)));
    renderApp('/account');
    const pc = await screen.findByRole('listitem', { name: 'Procurement control design' });
    expect(await within(pc).findByRole('button', { name: 'Use this design' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Make company default' })).toBeNull();
  });
});


it.each([true, false])('labels outstanding procurement value honestly when remaining amounts are available %s', async available => {
  design = { userDesign: 'procurement-control', companyDefault: 'classic', effective: 'procurement-control' };
  const p = { ...procurement, openPos: { ...procurement.openPos, ...(available ? { remainingPaise: 1000000 } : {}) }, overduePos: { ...procurement.overduePos, ...(available ? { remainingPaise: 123400 } : {}) } };
  server.use(http.get('/api/dashboard/summary', () => HttpResponse.json({ ...summary, procurement: p })));
  renderApp('/');
  const attention = await screen.findByRole('region', { name: 'Attention required' });
  expect(await within(attention).findByRole('link', { name: /Approved indents with quantity to order/ })).toBeTruthy();
  expect(within(attention).getByRole('link', { name: /Deliveries overdue/ }).textContent).toContain(available ? '₹1,234 remaining' : 'original order value');
  expect(screen.getByText(available ? `${compactRupees(1000000)} still to receive` : `${compactRupees(procurement.openPos.valuePaise)} original order value`)).toBeTruthy();
  expect(screen.getByRole('link', { name: /Approved, quantity to order/ })).toBeTruthy();
});

it('keeps analytics module totals separate across account and access changes, including warm caches', async () => {
  const qc = testQueryClient();
  qc.setQueryData(ME_KEY, owner);
  let reads = 0;
  server.use(
    http.get('/api/dpr/summary', () => HttpResponse.json({ activeProjects: ++reads })),
    http.get('/api/:module/summary', () => new HttpResponse(null, { status: 403 })),
  );
  const view = renderHook(() => useModuleSummaries(), {
    wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
  });
  try {
    await waitFor(() => expect(view.result.current.data.dpr?.activeProjects).toBe(1));
    const second = user('owner');
    await act(async () => { qc.setQueryData(ME_KEY, second); });
    await waitFor(() => expect(view.result.current.data.dpr?.activeProjects).toBe(2));
    await act(async () => { qc.setQueryData(ME_KEY, { ...second, role: 'supervisor', projectIds: [PROJECT.id] }); });
    await waitFor(() => expect(view.result.current.data).toEqual({}));
    expect(reads).toBe(2);
    await act(async () => { qc.setQueryData(ME_KEY, { ...second, active: false }); });
    await waitFor(() => expect(view.result.current.data).toEqual({}));
    expect(reads).toBe(2);
  } finally { view.unmount(); qc.clear(); }
});

describe('Supervisor sites', () => {
  it('a supervisor with no assigned project sees no site, even when a project list is at hand', async () => {
    const attendance: string[] = [];
    design = { userDesign: null, companyDefault: 'project-performance', effective: 'project-performance' };
    server.use(
      http.get('/api/me', () => HttpResponse.json({ ...user('supervisor'), projectIds: [] })),
      http.get('/api/parties', () => HttpResponse.json([])),
      http.get('/api/projects/:id/attendance', ({ request }) => {
        attendance.push(request.url);
        return HttpResponse.json({ labourers: [] });
      }),
    );
    renderApp('/');
    expect(await screen.findByText('No sites assigned')).toBeTruthy();
    expect(screen.queryByText(PROJECT.name)).toBeNull();
    expect(attendance).toEqual([]);
  });
});

describe('Design 7', () => {
  it('design 7 is listed and renders', async () => {
    expect(designById('site-day')).toMatchObject({ id: 'site-day', name: 'Site day', pass: 7, sources: 'docs/research/dashboards/pass-07.md' });
    expect(DESIGNS.map((d) => d.pass)).toEqual([0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12]);
    renderApp('/settings');
    const card = await screen.findByRole('listitem', { name: 'Site day design' });
    expect(within(card).getByText('Pass 7')).toBeTruthy();
    expect(within(card).getByRole('link', { name: 'Preview' }).getAttribute('href')).toBe('/?design=site-day');
    for (const d of DESIGNS) expect(screen.getByRole('listitem', { name: `${d.name} design` })).toBeTruthy();
  });

  it('renders Site day as the chosen design', async () => {
    design = { userDesign: 'site-day', companyDefault: 'classic', effective: 'site-day' };
    server.use(
      http.get('/api/dashboard/site-day', () =>
        HttpResponse.json({ date: '2026-12-22', isToday: true, activeProjects: 0, reported: 0, peopleRecorded: 0, openBlockers: 0, hoursLostOpen: 0, awaitingReview: 0, sites: [], blockers: [], materialChecks: [], review: [] }),
      ),
    );
    renderApp('/');
    expect(await screen.findByRole('heading', { name: 'Site day' })).toBeTruthy();
    expect(await screen.findByText('No active sites.')).toBeTruthy();
  });
});

describe('Design 8', () => {
  it('design 8 is listed and renders', async () => {
    expect(designById('month-close')).toMatchObject({ id: 'month-close', name: 'Month close', pass: 8, sources: 'docs/research/dashboards/pass-08.md', thumbnail: '/dashboard-designs/month-close.svg' });
    renderApp('/settings');
    const card = await screen.findByRole('listitem', { name: 'Month close design' });
    expect(within(card).getByText('Pass 8')).toBeTruthy();
    expect(within(card).getByRole('link', { name: 'Preview' }).getAttribute('href')).toBe('/?design=month-close');
    // Every earlier design stays selectable.
    for (const d of DESIGNS) expect(screen.getByRole('listitem', { name: `${d.name} design` })).toBeTruthy();
    expect(DESIGNS.length).toBeGreaterThanOrEqual(8);
  });

  it('renders Month close as the chosen design', async () => {
    design = { userDesign: 'month-close', companyDefault: 'classic', effective: 'month-close' };
    server.use(
      http.get('/api/dashboard/month-close', () =>
        HttpResponse.json({ month: '2026-11', today: '2026-12-23', hasPostings: false, locked: null, canLock: true, checks: [], checksClear: 0, checksTotal: 0, openDocuments: { count: 0, rows: [] }, bank: [], taxDates: [], msme: null, otherUnlocked: [] }),
      ),
    );
    renderApp('/');
    expect(await screen.findByRole('heading', { name: 'Month close' })).toBeTruthy();
    expect(await screen.findByText('Nothing to close yet.')).toBeTruthy();
  });
});

describe('Design 9', () => {
  it('design 9 is listed and renders', async () => {
    expect(designById('collections')).toMatchObject({ id: 'collections', name: 'Collections', pass: 9, sources: 'docs/research/dashboards/pass-09.md', thumbnail: '/dashboard-designs/collections.svg' });
    expect(designById('collections').roles).toEqual(['owner', 'manager', 'accountant']);
    renderApp('/settings');
    const card = await screen.findByRole('listitem', { name: 'Collections design' });
    expect(within(card).getByText('Pass 9')).toBeTruthy();
    expect(within(card).getByRole('link', { name: 'Preview' }).getAttribute('href')).toBe('/?design=collections');
    // Every earlier design and Classic stay selectable.
    for (const d of DESIGNS) expect(screen.getByRole('listitem', { name: `${d.name} design` })).toBeTruthy();
    expect(DESIGNS.length).toBeGreaterThanOrEqual(9);
  });

  it('renders Collections as the chosen design', async () => {
    design = { userDesign: 'collections', companyDefault: 'classic', effective: 'collections' };
    server.use(
      http.get('/api/dashboard/collections', () =>
        HttpResponse.json({ asOf: '2026-12-22', projectId: null, hasBookings: false, canDemand: true, totals: { overduePaise: 0, overdueBuyers: 0, dueIn30Paise: 0, collectedThisMonthPaise: 0, collectedTdsThisMonthPaise: 0, readyCount: 0, unpostedCount: 0 }, overdue: [], dueSoon: [], monthDues: null, collected: [], ready: [], unposted: [], projects: [], aging: { d0_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0, totalPaise: 0, unappliedPaise: 0, advancePaise: 0 } }),
      ),
    );
    renderApp('/');
    expect(await screen.findByRole('heading', { name: 'Collections' })).toBeTruthy();
    expect(await screen.findByText('No bookings yet')).toBeTruthy();
  });
});

describe('Design 10', () => {
  it('design 10 is listed and renders', async () => {
    expect(designById('handover-readiness')).toMatchObject({ id: 'handover-readiness', name: 'Handover readiness', pass: 10, sources: 'docs/research/dashboards/pass-10.md', thumbnail: '/dashboard-designs/handover-readiness.svg' });
    expect(designById('handover-readiness').roles).toEqual(['owner', 'manager', 'accountant']);
    renderApp('/settings');
    const card = await screen.findByRole('listitem', { name: 'Handover readiness design' });
    expect(within(card).getByText('Pass 10')).toBeTruthy();
    expect(within(card).getByRole('link', { name: 'Preview' }).getAttribute('href')).toBe('/?design=handover-readiness');
    // Every earlier design and Classic stay selectable.
    for (const d of DESIGNS) expect(screen.getByRole('listitem', { name: `${d.name} design` })).toBeTruthy();
    expect(DESIGNS).toHaveLength(12);
  });

  it('renders Handover readiness as the chosen design', async () => {
    design = { userDesign: 'handover-readiness', companyDefault: 'classic', effective: 'handover-readiness' };
    server.use(
      http.get('/api/dashboard/handover-readiness', () =>
        HttpResponse.json({ asOf: '2026-12-24', projectId: null, canAct: true, hasBookings: false, projects: [], doFirst: [], afterHandover: [], datesAhead: [] }),
      ),
    );
    renderApp('/');
    expect(await screen.findByRole('heading', { name: 'Handover readiness' })).toBeTruthy();
    expect(await screen.findByText('No house to hand over yet.')).toBeTruthy();
  });
});

describe('Design 11', () => {
  it('design 11 is listed and renders', async () => {
    expect(designById('getting-started')).toMatchObject({ id: 'getting-started', name: 'Getting started', pass: 11, sources: 'docs/research/dashboards/pass-11.md', thumbnail: '/dashboard-designs/getting-started.svg' });
    expect(designById('getting-started').roles).toEqual(['owner', 'manager', 'accountant', 'supervisor']);
    renderApp('/settings');
    const card = await screen.findByRole('listitem', { name: 'Getting started design' });
    expect(within(card).getByText('Pass 11')).toBeTruthy();
    expect(within(card).getByRole('link', { name: 'Preview' }).getAttribute('href')).toBe('/?design=getting-started');
    // Every earlier design and Classic stay selectable.
    for (const d of DESIGNS) expect(screen.getByRole('listitem', { name: `${d.name} design` })).toBeTruthy();
    await userEvent.click(await within(card).findByRole('button', { name: 'Use this design' }));
    await waitFor(() => expect(puts).toContainEqual({ url: '/api/dashboard/design', body: { designId: 'getting-started' } }));
  });

  it('renders Getting started as the chosen design', async () => {
    design = { userDesign: 'getting-started', companyDefault: 'classic', effective: 'getting-started', setupRunning: true };
    server.use(
      http.get('/api/dashboard/getting-started', () =>
        HttpResponse.json({
          view: 'office', today: '2026-12-25', done: 0, total: 17, allDone: false, canMarkNotNeeded: true, limits: ['Done means the record exists, not that it is right.'],
          next: { id: 'firm', n: 1, title: 'Name, address, GSTIN', who: 'Owner', link: '/settings#company', action: 'Open Settings', askOwner: false, stateText: 'To do: address and GSTIN' },
          groups: [{ id: 'firm', title: 'Firm', done: 0, total: 1, steps: [{ id: 'firm', n: 1, group: 'firm', title: 'Name, address, GSTIN', who: 'Owner', state: 'todo', stateText: 'To do: address and GSTIN', optional: false, link: '/settings#company', action: 'Open Settings', askOwner: false, notNeeded: null, optionalKeys: [], caNote: null }] }],
        }),
      ),
    );
    renderApp('/');
    expect(await screen.findByRole('heading', { name: 'Getting started' })).toBeTruthy();
    expect(await screen.findByText('0 of 17 done')).toBeTruthy();
  });
});

describe('Design 12', () => {
  it('design 12 is listed and renders', async () => {
    expect(designById('works-jobs')).toMatchObject({ id: 'works-jobs', name: 'Works jobs', pass: 12, sources: 'docs/research/dashboards/pass-12.md', thumbnail: '/dashboard-designs/works-jobs.svg' });
    expect(designById('works-jobs').roles).toEqual(['owner', 'manager', 'accountant', 'supervisor']);
    renderApp('/settings');
    const card = await screen.findByRole('listitem', { name: 'Works jobs design' });
    expect(within(card).getByText('Pass 12')).toBeTruthy();
    expect(within(card).getByRole('link', { name: 'Preview' }).getAttribute('href')).toBe('/?design=works-jobs');
    await userEvent.click(await within(card).findByRole('button', { name: 'Use this design' }));
    await waitFor(() => expect(puts).toContainEqual({ url: '/api/dashboard/design', body: { designId: 'works-jobs' } }));
    cleanup();
    design = { userDesign: 'works-jobs', companyDefault: 'classic', effective: 'works-jobs' };
    server.use(
      http.get('/api/dashboard/works-jobs', () =>
        HttpResponse.json({
          view: 'office', date: '2026-12-25', title: 'Works jobs', jobs: [], waitingQuotations: 0, waitingText: null, limits: [],
          counters: { running: { count: 0 }, toBill: { paise: 0, jobs: 0, leftOut: 0, leftOutText: null }, toCollect: { paise: 0, jobs: 0, leftOut: 0, leftOutText: null }, toPayLabour: { paise: 0, jobs: 0, leftOut: 0, leftOutText: null } },
          empty: { text: 'No trade works jobs yet', link: '/quotations' },
        }),
      ),
    );
    renderApp('/');
    expect(await screen.findByRole('heading', { name: 'Works jobs' })).toBeTruthy();
    expect(await screen.findByText('No trade works jobs yet')).toBeTruthy();
  });

  it('every earlier design is still selectable and a chosen design is restored', async () => {
    expect(DESIGNS.map((d) => d.id)).toEqual([
      'classic', 'procurement-control', 'project-performance', 'sales-follow-up', 'site-quality-handover', 'supplier-review',
      'site-day', 'month-close', 'collections', 'handover-readiness', 'getting-started', 'works-jobs',
    ]);
    // A user who chose Handover readiness is not moved by design 12.
    design = { userDesign: 'handover-readiness', companyDefault: 'classic', effective: 'handover-readiness' };
    server.use(
      http.get('/api/dashboard/handover-readiness', () =>
        HttpResponse.json({ asOf: '2026-12-25', projectId: null, canAct: true, hasBookings: false, projects: [], doFirst: [], afterHandover: [], datesAhead: [] }),
      ),
    );
    renderApp('/settings');
    for (const d of DESIGNS) {
      const card = await screen.findByRole('listitem', { name: `${d.name} design` });
      if (d.id === 'handover-readiness') expect(await within(card).findByRole('button', { name: 'In use' })).toBeTruthy();
      else expect(await within(card).findByRole('button', { name: 'Use this design' })).toBeTruthy();
    }
    cleanup();
    renderApp('/');
    expect(await screen.findByRole('heading', { name: 'Handover readiness' })).toBeTruthy();
  });
});
