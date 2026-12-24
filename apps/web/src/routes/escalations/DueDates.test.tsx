import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens, type SessionUser } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

// Pass 8, 4.6 and 4.5: the escalations page lists return and deposit due dates with their filing
// record, and drawings the site has not seen after a day.
const server = setupServer();
let me: SessionUser, posted: unknown[], due: unknown[];
const docId = newId();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.useRealTimers();
});
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  posted = [];
  due = [
    { kind: 'tds_deposit', period: '2026-11', dueOn: '2026-12-07', filed: { filedOn: '2026-12-05', reference: 'CIN0012345', filedByName: 'accountant user' } },
    { kind: 'gstr1', period: '2026-11', dueOn: '2026-12-11', filed: null },
    { kind: 'gstr3b', period: '2026-11', dueOn: '2026-12-20', filed: null },
  ];
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/escalations/rules', () => HttpResponse.json([])),
    http.get('/api/escalations/sources', () => HttpResponse.json([])),
    http.get('/api/escalations/tickets', () => HttpResponse.json([])),
    http.get('/api/alerts/summary-text', () => HttpResponse.json({ text: 'Nothing pending' })),
    http.get('/api/compliance/due', () => HttpResponse.json(due)),
    http.get('/api/compliance/own-dates', () => HttpResponse.json([])),
    http.get('/api/dms/not-seen', () =>
      HttpResponse.json([{ documentId: docId, title: 'Ground floor plan', projectId: PROJECT.id, projectCode: 'P-01', version: 3, versionAt: '2026-12-21T04:00:00.000Z', notSeen: ['Mohan'] }]),
    ),
    http.post('/api/compliance/filings', async ({ request }) => {
      const body = (await request.json()) as { kind: string; period: string; filedOn: string; reference: string };
      posted.push(body);
      due = due.map((d) => ((d as { kind: string }).kind === body.kind ? { ...(d as object), filed: { filedOn: body.filedOn, reference: body.reference, filedByName: me.name } } : d));
      return HttpResponse.json({ ...body, filedBy: me.id }, { status: 201 });
    }),
  );
});

it('GSTR-3B is never shown filed without a filing record, and the accountant records one', async () => {
  me = user('accountant');
  renderApp('/escalations');
  const card = within(await screen.findByRole('region', { name: 'Due dates' }));
  expect(card.getByText('GST filing monthly or quarterly as set in Settings. CA to confirm.')).toBeTruthy();
  const tds = within(await card.findByRole('listitem', { name: 'TDS deposit for Nov 2026' }));
  expect(tds.getByText('CA to confirm: Income-tax Act 2025 section 393 mapping')).toBeTruthy();
  expect(tds.getByText(/Deposited 5 Dec 2026, challan CIN0012345/)).toBeTruthy();
  const gstr3b = within(card.getByRole('listitem', { name: 'GSTR-3B for Nov 2026' }));
  expect(gstr3b.queryByText(/Filed/)).toBeNull();
  expect(gstr3b.getByText(/date passed, check the portal/i)).toBeTruthy();
  await userEvent.click(gstr3b.getByRole('button', { name: 'Mark GSTR-3B for Nov 2026 filed' }));
  const dialog = within(await screen.findByRole('dialog'));
  await userEvent.type(dialog.getByLabelText(/Filed on/), '2026-12-19');
  await userEvent.type(dialog.getByLabelText(/^ARN/), 'AA2312260012345');
  await userEvent.click(dialog.getByRole('button', { name: 'Save filing' }));
  expect(posted).toEqual([{ kind: 'gstr3b', period: '2026-11', filedOn: '2026-12-19', reference: 'AA2312260012345' }]);
  expect(await within(card.getByRole('listitem', { name: 'GSTR-3B for Nov 2026' })).findByText(/Filed 19 Dec 2026, ARN AA2312260012345/)).toBeTruthy();
  expectEachMessageOnce(document.body);
});

it('a manager reads the dates but cannot mark them filed', async () => {
  me = user('manager');
  renderApp('/escalations');
  const card = within(await screen.findByRole('region', { name: 'Due dates' }));
  await card.findByRole('listitem', { name: 'GSTR-1 for Nov 2026' });
  expect(card.queryByRole('button', { name: /^Mark / })).toBeNull();
});

it('the owner corrects a wrong challan, or removes a filing marked by mistake (M-14)', async () => {
  const patched: unknown[] = [];
  const removed: unknown[] = [];
  server.use(
    http.patch('/api/compliance/filings/:kind/:period', async ({ request, params }) => {
      const body = (await request.json()) as { filedOn: string; reference: string; reason: string };
      patched.push({ ...params, ...body });
      due = due.map((d) => ((d as { kind: string }).kind === params.kind ? { ...(d as object), filed: { filedOn: body.filedOn, reference: body.reference, filedByName: me.name } } : d));
      return HttpResponse.json({ kind: params.kind, period: params.period, ...body });
    }),
    http.post('/api/compliance/filings/:kind/:period/remove', async ({ request, params }) => {
      removed.push({ ...params, ...((await request.json()) as object) });
      due = due.map((d) => ((d as { kind: string }).kind === params.kind ? { ...(d as object), filed: null } : d));
      return HttpResponse.json({ ok: true });
    }),
  );
  me = user('owner');
  renderApp('/escalations');
  const card = within(await screen.findByRole('region', { name: 'Due dates' }));
  const tds = within(await card.findByRole('listitem', { name: 'TDS deposit for Nov 2026' }));
  await userEvent.click(await tds.findByRole('button', { name: 'Correct TDS deposit for Nov 2026' }));
  let dialog = within(await screen.findByRole('dialog'));
  const ref = dialog.getByLabelText(/^Challan/) as HTMLInputElement;
  expect(ref.value).toBe('CIN0012345');
  await userEvent.clear(ref);
  await userEvent.type(ref, 'CIN0012399');
  expect((dialog.getByRole('button', { name: 'Save correction' }) as HTMLButtonElement).disabled).toBe(true);
  await userEvent.type(dialog.getByLabelText(/Reason/), 'Typo in the challan');
  await userEvent.click(dialog.getByRole('button', { name: 'Save correction' }));
  expect(patched).toEqual([{ kind: 'tds_deposit', period: '2026-11', filedOn: '2026-12-05', reference: 'CIN0012399', reason: 'Typo in the challan' }]);
  expect(await within(card.getByRole('listitem', { name: 'TDS deposit for Nov 2026' })).findByText(/challan CIN0012399/)).toBeTruthy();

  await userEvent.click(within(card.getByRole('listitem', { name: 'TDS deposit for Nov 2026' })).getByRole('button', { name: 'Correct TDS deposit for Nov 2026' }));
  dialog = within(await screen.findByRole('dialog'));
  await userEvent.type(dialog.getByLabelText(/Reason/), 'Marked for the wrong month');
  await userEvent.click(dialog.getByRole('button', { name: 'Remove filing' }));
  expect(removed).toEqual([{ kind: 'tds_deposit', period: '2026-11', reason: 'Marked for the wrong month' }]);
  expect(await within(card.getByRole('listitem', { name: 'TDS deposit for Nov 2026' })).findByRole('button', { name: 'Mark TDS deposit for Nov 2026 deposited' })).toBeTruthy();
});

it('the accountant cannot correct a filing, and is told only the owner can', async () => {
  me = user('accountant');
  renderApp('/escalations');
  const card = within(await screen.findByRole('region', { name: 'Due dates' }));
  await card.findByRole('listitem', { name: 'TDS deposit for Nov 2026' });
  expect(card.queryByRole('button', { name: /^Correct / })).toBeNull();
  await userEvent.click(card.getByRole('button', { name: 'Mark GSTR-1 for Nov 2026 filed' }));
  expect(await screen.findByText(/Only the owner can correct it later/)).toBeTruthy();
});

it('drawings not seen on site after a day are listed for the office', async () => {
  me = user('owner');
  renderApp('/escalations');
  const list = within(await screen.findByRole('region', { name: 'Drawings not seen on site' }));
  expect(await list.findByText('Ground floor plan')).toBeTruthy();
  expect(list.getByText(/Version 3 · P-01 · not seen by Mohan/)).toBeTruthy();
});
