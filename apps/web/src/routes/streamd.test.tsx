import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../api';
import { PROJECT, SETTINGS, user } from '../test-fixtures';
import { renderApp } from '../test-utils';
import { moduleTiles } from '../dashboards/modules';
import { splitLink, timeAgo } from './alerts/notifications';
import {
  ANALYTICS,
  BANK_ACCOUNTS,
  BANK_LINES,
  BOOK_LINES,
  BRS,
  DMS_DOCS,
  DMS_TREE,
  ESC_RULES,
  ESC_SOURCES,
  ESC_TICKETS,
  GST_HOLDS,
  GST_RECON,
  GST_SUMMARY,
  NOTIFICATIONS,
} from './streamd.fixtures';

const owner = user('owner');
const accountant = user('accountant');
const supervisor = user('supervisor');

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

let posts: Array<{ url: string; body: unknown }>;
const record = (path: string, reply: object = { ok: true }) =>
  http.post(path, async ({ request }) => {
    const text = await request.text();
    posts.push({ url: new URL(request.url).pathname, body: text ? JSON.parse(text) : null });
    return HttpResponse.json(reply as Record<string, unknown>);
  });

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  posts = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(owner)),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: NOTIFICATIONS.unreadCount })),
    http.get('/api/notifications', () => HttpResponse.json(NOTIFICATIONS)),
  );
});

describe('Notification bell and centre', () => {
  it('shows the unread count, lists the latest, marks all read and opens the exact record', async () => {
    const linked = { ...DMS_DOCS[0]!, id: NOTIFICATIONS.items[0]!.entityId, title: "Workmen's compensation policy" };
    server.use(
      record('/api/notifications/read-all'), record('/api/notifications/:id/read'),
      http.get('/api/dms/tree', () => HttpResponse.json(DMS_TREE)),
      http.get('/api/dms/documents', () => HttpResponse.json(DMS_DOCS)),
      http.get('/api/dms/documents/' + linked.id, () => HttpResponse.json({ ...linked, versions: [] })),
    );
    renderApp('/settings');
    const bell = await screen.findByRole('button', { name: `Notifications, ${NOTIFICATIONS.unreadCount} unread` });
    await userEvent.click(bell);
    const panel = await screen.findByRole('dialog', { name: 'Notifications' });
    const first = NOTIFICATIONS.items[0]!;
    expect(await within(panel).findByText(first.title)).toBeTruthy();
    expect(within(panel).getByRole('link', { name: 'See all notifications' }).getAttribute('href')).toBe('/notifications');

    await userEvent.click(within(panel).getByRole('button', { name: 'Mark all read' }));
    await waitFor(() => expect(posts.map((p) => p.url)).toContain('/api/notifications/read-all'));

    // Opening one marks it read and goes to the record it is about.
    await userEvent.click(within(panel).getByText(first.title));
    await waitFor(() => expect(posts.map((p) => p.url)).toContain(`/api/notifications/${first.id}/read`));
    expect(first.link).toMatch(/^\/documents\?doc=/);
    expect(await screen.findByRole('dialog', { name: linked.title })).toBeTruthy();
  });

  it('has a full page with All and Unread, open to every role', async () => {
    server.use(http.get('/api/me', () => HttpResponse.json(supervisor)));
    renderApp('/notifications');
    expect(await screen.findByRole('heading', { name: 'Notifications' })).toBeTruthy();
    const list = await screen.findByRole('region', { name: 'Notification list' });
    expect(await within(list).findAllByRole('listitem')).toHaveLength(NOTIFICATIONS.items.length);
    expect(screen.getByRole('tab', { name: /Unread/ }).textContent).toContain(String(NOTIFICATIONS.unreadCount));
  });

  it('splits deep links for the router and words the time', () => {
    expect(splitLink('/gst?period=2026-11')).toEqual({ to: '/gst', search: { period: '2026-11' } });
    const now = Date.parse('2026-12-12T10:00:00Z');
    expect(timeAgo('2026-12-12T09:55:00Z', now)).toBe('5 min ago');
    expect(timeAgo('2026-12-12T07:00:00Z', now)).toBe('3 h ago');
    expect(timeAgo('2026-12-11T09:00:00Z', now)).toBe('Yesterday');
  });
});

describe('GST: GSTR-2B reconciliation', () => {
  beforeEach(() => {
    server.use(
      http.get('/api/me', () => HttpResponse.json(accountant)),
      http.get('/api/gst/summary', () => HttpResponse.json(GST_SUMMARY)),
      http.get('/api/gst/reconciliation', () => HttpResponse.json(GST_RECON)),
      http.get('/api/gst/holds', () => HttpResponse.json(GST_HOLDS)),
      record('/api/gst/reconciliation/:id/resolve'),
      record('/api/gst/reconcile', GST_RECON.summary),
    );
  });

  it('lists every open difference with its ITC at risk, and filters by kind', async () => {
    renderApp('/gst?period=2026-11');
    expect(await screen.findByText('Prepared for your CA')).toBeTruthy();
    const open = GST_RECON.items.filter((i) => i.status !== 'matched');
    for (const i of open) expect(await screen.findByText(i.invoiceNo)).toBeTruthy();
    // The matched bill is only under Matched.
    const matched = GST_RECON.items.find((i) => i.status === 'matched')!;
    expect(screen.queryByText(matched.invoiceNo)).toBeNull();
    await userEvent.click(screen.getByRole('tab', { name: /^Matched/ }));
    expect(await screen.findByText(matched.invoiceNo)).toBeTruthy();
  });

  it('flags a mismatch only with a reason, and sends it to the server', async () => {
    renderApp('/gst?period=2026-11');
    const item = GST_RECON.items.find((i) => i.status === 'amount_mismatch')!;
    const row = (await screen.findByText(item.invoiceNo)).closest('tr')!;
    await userEvent.click(within(row).getByRole('button', { name: 'Flag' }));
    const dialog = await screen.findByRole('dialog', { name: 'Flag and hold GST' });
    const submit = within(dialog).getByRole('button', { name: 'Flag and hold GST' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    await userEvent.type(within(dialog).getByRole('textbox'), 'Supplier to amend value in GSTR-1');
    await userEvent.click(submit);
    await waitFor(() => expect(posts).toContainEqual({ url: `/api/gst/reconciliation/${item.id}/resolve`, body: { resolution: 'flagged', note: 'Supplier to amend value in GSTR-1' } }));
  });

  it('requires a note before accepting a reconciliation difference, as the API requires', async () => {
    renderApp('/gst?period=2026-11');
    const item = GST_RECON.items.find((i) => i.status === 'amount_mismatch')!;
    const row = (await screen.findByText(item.invoiceNo)).closest('tr')!;
    await userEvent.click(within(row).getByRole('button', { name: 'Accept' }));
    const dialog = await screen.findByRole('dialog', { name: 'Accept this difference' });
    const submit = within(dialog).getByRole('button', { name: 'Accept this difference' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(within(dialog).getByText('Required')).toBeTruthy();
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Note' }), '   ');
    expect(submit.disabled).toBe(true);
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Note' }), 'Supplier correction verified');
    await userEvent.click(submit);
    await waitFor(() => expect(posts).toContainEqual({ url: `/api/gst/reconciliation/${item.id}/resolve`, body: { resolution: 'accepted', note: 'Supplier correction verified' } }));
  });
});

describe('Bank reconciliation', () => {
  beforeEach(() => {
    server.use(
      http.get('/api/me', () => HttpResponse.json(accountant)),
      http.get('/api/bank/accounts', () => HttpResponse.json(BANK_ACCOUNTS)),
      http.get('/api/bank/lines', () => HttpResponse.json(BANK_LINES)),
      http.get('/api/bank/reconciliation', () => HttpResponse.json(BRS)),
      http.get('/api/bank/statements', () => HttpResponse.json([])),
      http.get('/api/bank/book-lines', () => HttpResponse.json(BOOK_LINES)),
      record('/api/bank/auto-match', { matched: 0, ambiguous: 0, remaining: 2 }),
      record('/api/bank/lines/:id/match'),
    );
  });

  it('shows lines to reconcile and runs auto-match on the chosen account', async () => {
    renderApp('/bank-reco');
    const unmatched = BANK_LINES.filter((l) => l.status === 'unmatched');
    for (const l of unmatched) expect(await screen.findByText(l.description)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Auto-match' }));
    await waitFor(() => expect(posts).toContainEqual({ url: '/api/bank/auto-match', body: { accountId: BANK_ACCOUNTS[0]!.id, dateWindowDays: 7, expectedOperatorId: accountant.id } }));
  });

  it('matches a line by hand to a book entry of the same amount', async () => {
    const line = { ...BANK_LINES[0]!, amountPaise: BOOK_LINES[0]!.amountPaise };
    server.use(http.get('/api/bank/lines', () => HttpResponse.json([line])));
    renderApp('/bank-reco');
    const row = (await screen.findByText(line.description)).closest('tr')!;
    await userEvent.click(within(row).getByRole('button', { name: 'Match' }));
    const dialog = await screen.findByRole('dialog', { name: 'Match with a book entry' });
    expect(await within(dialog).findByText(BOOK_LINES[0]!.narration)).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: /^Match/ }));
    await waitFor(() => expect(posts).toContainEqual({ url: `/api/bank/lines/${line.id}/match`, body: { journalLineId: BOOK_LINES[0]!.journalLineId, expected: { operatorId: accountant.id, accountId: BANK_ACCOUNTS[0]!.id, status: line.status, voucherId: line.voucherId, journalLineId: line.journalLineId } } }));
  });

  it('prints the reconciliation statement: books, unpresented cheques, bank charges not booked', async () => {
    renderApp('/bank-reco');
    await userEvent.click(await screen.findByRole('tab', { name: /Reconciliation statement/ }));
    expect(await screen.findByText('Balance as per bank (worked out)')).toBeTruthy();
    expect(await screen.findByText(new RegExp(BRS.unpresentedPayments.items[0]!.narration))).toBeTruthy();
  });
});

describe('Escalations', () => {
  beforeEach(() => {
    server.use(
      http.get('/api/escalations/rules', () => HttpResponse.json(ESC_RULES)),
      http.get('/api/escalations/sources', () => HttpResponse.json(ESC_SOURCES)),
      http.get('/api/escalations/tickets', () => HttpResponse.json(ESC_TICKETS)),
      record('/api/escalations/evaluate', { rules: 4, opened: 0, escalated: 0, resolved: 0, alerts: 0 }),
    );
  });

  it('lists open escalations by level and runs the check on request', async () => {
    renderApp('/escalations');
    const first = ESC_TICKETS[0] as { title: string };
    expect(await screen.findByText(first.title)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Run check now' }));
    await waitFor(() => expect(posts.map((p) => p.url)).toContain('/api/escalations/evaluate'));
  });

  it('shows the rules with their three levels', async () => {
    renderApp('/escalations');
    await userEvent.click(await screen.findByRole('tab', { name: /Rules/ }));
    for (const r of ESC_RULES as Array<{ name: string }>) expect(await screen.findByText(r.name)).toBeTruthy();
  });
});

describe('Analytics', () => {
  beforeEach(() => {
    server.use(http.get('/api/analytics', () => HttpResponse.json(ANALYTICS)));
  });

  it('shows money in and out, the forecast and budget against actual; modules not built yet are left out', async () => {
    server.use(http.get('/api/:module/summary', () => new HttpResponse(null, { status: 404 })));
    renderApp('/analytics');
    expect(await screen.findByText('Money in and out by month')).toBeTruthy();
    expect(screen.getByText('Budget against actual')).toBeTruthy();
    for (const b of ANALYTICS.budgets) expect((await screen.findAllByText(new RegExp(b.projectName))).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.queryByText('Other modules')).toBeNull());
  });

  it("shows a module's tile once its summary endpoint answers", async () => {
    server.use(
      http.get('/api/dpr/summary', () => HttpResponse.json({ activeProjects: 3, submittedToday: 2, missingToday: 1, awaitingReview: 1, openBlockers: 2, hoursLostOpen: 5, variances7Days: 0 })),
      http.get('/api/:module/summary', () => new HttpResponse(null, { status: 403 })),
    );
    renderApp('/analytics');
    expect(await screen.findByText('Other modules')).toBeTruthy();
    expect(screen.getByText(/Current company figures.*project and date filters do not apply/i)).toBeTruthy();
    expect(await screen.findByText('Daily progress')).toBeTruthy();
    expect(screen.getByText('2 of 3 sites')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Stores: open' })).toBeNull();
  });

  it('reads the module summaries by their real field names, and leaves out one of another shape', () => {
    const tiles = moduleTiles({
      contracts: { workOrders: { active: 2, activeValuePaise: 15_22_10_000, awaitingApproval: 1 }, raBills: { pending: 1, pendingTotalPaise: 2_94_500, approvedFyNetPaise: 0 }, retentionHeldPaise: 18_08_748, measurements: { awaitingVerification: 3 } },
      quality: { inspections: { passRatePct: 83.3, openFails: 2, awaitingSignoff: 0 }, snags: { open: 4, overdue: 1 }, dlpTickets: { open: 1, overdue: 0 }, warranties: { expiring: 1, alertDays: 60 } },
      sales: { leadsByStage: { new: 2 } } as never,
    });
    expect(tiles.map((t) => t.title)).toEqual(['Contracts', 'Quality']);
    expect(tiles[0]!.figures).toEqual([
      { label: 'Active work orders', value: '2 · ₹15 L' },
      { label: 'RA bills pending', value: '1 · ₹3 K', tone: 'amber' },
      { label: 'Retention held', value: '₹18 K' },
      { label: 'Measurements to verify', value: '3', tone: 'amber' },
    ]);
    expect(tiles[1]!.figures[0]).toEqual({ label: 'Inspection pass rate', value: '83.3%' });
    expect(tiles[1]!.figures[1]).toEqual({ label: 'Failed, not cleared', value: '2', tone: 'red' });
  });
});

describe('Documents', () => {
  it('lists documents with expiry warnings, for every role', async () => {
    server.use(
      http.get('/api/me', () => HttpResponse.json(supervisor)),
      http.get('/api/dms/tree', () => HttpResponse.json(DMS_TREE)),
      http.get('/api/dms/documents', () => HttpResponse.json(DMS_DOCS)),
    );
    renderApp('/documents');
    for (const d of DMS_DOCS) expect((await screen.findAllByText(d.title)).length).toBeGreaterThan(0);
  });
});
