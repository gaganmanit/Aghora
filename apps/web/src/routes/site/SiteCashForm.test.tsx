import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { onlineManager } from '@tanstack/react-query';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { setTokens } from '../../api';
import { newId, PARTIES, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 8, 3.7: a supervisor records a spend or kharchi from the site's cash on the phone. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const ENTRY_ID = newId();
const HEADS = [
  { id: newId(), code: '5100', name: 'Materials' },
  { id: newId(), code: '5400', name: 'Machinery & Tool Hire' },
  { id: newId(), code: '5500', name: 'Site Expenses' },
  { id: newId(), code: '5600', name: 'Transport & Freight' },
];
let created: Record<string, unknown>[] = [];
let uploads = 0;
let submitted = 0;
let refuseSubmit = false;

const entry = (body: Record<string, unknown>) => ({
  id: ENTRY_ID, docNo: null, projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, date: body.date, kind: body.kind,
  accountId: body.accountId ?? null, headCode: null, headName: null, labourPartyId: body.labourPartyId ?? null, labourName: PARTIES.labour.name,
  amountPaise: body.amountPaise, note: body.note ?? null, status: submitted ? 'submitted' : 'draft', journalEntryId: null, createdBy: 'me',
  createdAt: '2026-12-20T05:00:00Z', updatedAt: '2026-12-20T05:00:00Z', photoCount: uploads, attachments: [], history: [],
});

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  created = [];
  uploads = 0;
  submitted = 0;
  refuseSubmit = false;
  server.use(
    http.get('/api/me', () => HttpResponse.json({ ...user('supervisor'), projectIds: [PROJECT.id] })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get(`/api/projects/${PROJECT.id}/site-cash`, () => HttpResponse.json({ project: PROJECT, cashHeldPaise: 330_000, heads: HEADS, entries: [] })),
    http.get('/api/parties', () => HttpResponse.json([PARTIES.labour])),
    http.post('/api/site-cash', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      created.push(body);
      return HttpResponse.json(entry(body), { status: 201 });
    }),
    http.post('/api/files', () => {
      uploads++;
      return HttpResponse.json({ id: newId(), filename: 'bill.jpg', mime: 'image/jpeg', size: 10, uploadedBy: 'me', at: '2026-12-20T05:00:00Z' }, { status: 201 });
    }),
    http.post(`/api/site-cash/${ENTRY_ID}/submit`, () => {
      if (refuseSubmit) return HttpResponse.json({ code: 'PHOTO_REQUIRED', message: ERROR_MESSAGES.SITE_CASH_PHOTO }, { status: 422 });
      submitted++;
      return HttpResponse.json(entry(created[0]!));
    }),
    http.get(`/api/site-cash/${ENTRY_ID}`, () => HttpResponse.json(entry(created[0]!))),
  );
});

it('kharchi asks for the labourer, spend for the head and photo', async () => {
  const { container } = renderApp('/site-cash/new');
  expect(await screen.findByText('Cash at site: ₹3,300')).toBeTruthy();
  // A spend (the default) needs the head, the amount and a photo of the bill.
  await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
  expect(screen.getByText('Choose what it was for')).toBeTruthy();
  expect(screen.getByText('Enter the amount')).toBeTruthy();
  expect(screen.getByText('Add at least one photo.')).toBeTruthy();
  expect(screen.queryByText('Choose the labourer')).toBeNull();
  expectEachMessageOnce(container);

  // Kharchi needs the labourer and the amount, and no head or photo.
  await userEvent.click(screen.getByRole('radio', { name: 'Kharchi' }));
  expect(screen.getByText('Choose the labourer')).toBeTruthy();
  expect(screen.queryByText('Choose what it was for')).toBeNull();
  expect(screen.queryByText('Add at least one photo.')).toBeNull();
  await userEvent.selectOptions(screen.getByLabelText(/^Labourer/), PARTIES.labour.id);
  await userEvent.type(screen.getByLabelText(/^Amount/), '500');
  await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
  await waitFor(() => expect(submitted).toBe(1));
  expect(created).toEqual([expect.objectContaining({ projectId: PROJECT.id, kind: 'kharchi', labourPartyId: PARTIES.labour.id, amountPaise: 50_000 })]);
  expect(created[0]).not.toHaveProperty('accountId');
  expectEachMessageOnce(container);
});

it('a spend uploads its photo, then goes for approval; a refusal is said once and the retry does not save twice', async () => {
  refuseSubmit = true;
  const { container } = renderApp('/site-cash/new');
  await screen.findByText('Cash at site: ₹3,300');
  await userEvent.selectOptions(screen.getByLabelText(/^What for/), HEADS[2]!.id);
  await userEvent.type(screen.getByLabelText(/^Amount/), '1200');
  await userEvent.type(screen.getByLabelText(/^Note/), 'Diesel for the mixer');
  await userEvent.upload(screen.getByLabelText(/Take a photo/), new File(['x'], 'bill.jpg', { type: 'image/jpeg' }));
  await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
  expect(await screen.findByText(ERROR_MESSAGES.SITE_CASH_PHOTO)).toBeTruthy();
  expect(created).toEqual([expect.objectContaining({ kind: 'spend', accountId: HEADS[2]!.id, amountPaise: 120_000, note: 'Diesel for the mixer' })]);
  expect(uploads).toBe(1);
  expectEachMessageOnce(container);
  // Retry: the saved draft is sent, not saved again, and its photo is not uploaded twice.
  refuseSubmit = false;
  await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
  await waitFor(() => expect(submitted).toBe(1));
  expect(created).toHaveLength(1);
  expect(uploads).toBe(1);
});

it('the accountant approves a checked entry and the page shows its number', async () => {
  let approved = false;
  const body = { date: '2026-12-20', kind: 'kharchi', labourPartyId: PARTIES.labour.id, amountPaise: 50_000 };
  const shown = () => ({ ...entry(body), status: approved ? 'posted' : 'verified', docNo: approved ? 'SC/26-27/00001' : null, createdBy: newId(), createdByName: 'Suresh', createdByRole: 'supervisor' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json({ key: params.key, value: null })),
    http.get(`/api/site-cash/${ENTRY_ID}`, () => HttpResponse.json(shown())),
    http.post(`/api/site-cash/${ENTRY_ID}/approve`, () => {
      approved = true;
      return HttpResponse.json(shown());
    }),
  );
  const { container } = renderApp(`/site-cash/${ENTRY_ID}`);
  await userEvent.click(await screen.findByRole('button', { name: 'Approve and post' }));
  const confirm = screen.queryByRole('dialog');
  if (confirm) await userEvent.click(within(confirm).getByRole('button', { name: 'Approve and post' }));
  expect(await screen.findByText('SC/26-27/00001')).toBeTruthy();
  expectEachMessageOnce(container);
});

it('own UPI asks for the reference and a screenshot, and sends both', async () => {
  server.use(
    http.get(`/api/projects/${PROJECT.id}/site-cash`, () =>
      HttpResponse.json({ project: PROJECT, cashHeldPaise: 330_000, heads: HEADS, entries: [], ownUpiAllowed: true }),
    ),
  );
  const { container } = renderApp('/site-cash/new');
  await screen.findByText('Cash at site: ₹3,300');
  await userEvent.click(screen.getByRole('radio', { name: 'My own UPI' }));
  await userEvent.selectOptions(screen.getByLabelText(/^What for/), HEADS[2]!.id);
  await userEvent.type(screen.getByLabelText(/^Amount/), '1200');
  await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
  expect(screen.getByText(ERROR_MESSAGES.UPI_REF_REQUIRED)).toBeTruthy();
  expect(screen.getByText('Screenshot of the UPI payment')).toBeTruthy();
  expect(screen.getByText('Add at least one photo.')).toBeTruthy();
  expect(created).toHaveLength(0);
  expectEachMessageOnce(container);

  await userEvent.type(screen.getByLabelText(/^UPI reference/), '412345678901');
  await userEvent.upload(screen.getByLabelText(/Take a photo/), new File(['x'], 'upi.jpg', { type: 'image/jpeg' }));
  await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
  await waitFor(() => expect(submitted).toBe(1));
  expect(created).toEqual([expect.objectContaining({ kind: 'spend', paidFrom: 'own_upi', upiRef: '412345678901', amountPaise: 120_000 })]);
  expect(uploads).toBe(1);
});

// Pass 13, 1.1, found by the browser check: when the phone says it is offline the save must still run,
// so it reaches the outbox, instead of waiting paused with the button spinning.
it('with the phone offline the spend goes to the outbox, not a paused save', async () => {
  const { expectEachMessageOnceOnPage, useFakeOutbox } = await import('../../test-utils');
  const store = await useFakeOutbox();
  window.innerWidth = 390;
  server.use(http.post('/api/site-cash', () => HttpResponse.error()));
  const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  renderApp('/site-cash/new');
  await screen.findByText('Cash at site: ₹3,300');
  await userEvent.selectOptions(screen.getByLabelText(/^What for/), HEADS[2]!.id);
  await userEvent.type(screen.getByLabelText(/^Amount/), '320');
  await userEvent.upload(screen.getByLabelText(/Take a photo/), new File(['x'], 'bill.jpg', { type: 'image/jpeg' }));
  onlineManager.setOnline(false);
  try {
    await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
    expect(await screen.findByText(ERROR_MESSAGES.OUTBOX_SAVED)).toBeTruthy();
    const [kept] = await store.all();
    expect(kept).toMatchObject({ kind: 'site_cash', createPath: '/api/site-cash' });
    expectEachMessageOnceOnPage();
  } finally {
    onlineManager.setOnline(true);
    onLine.mockRestore();
  }
});
