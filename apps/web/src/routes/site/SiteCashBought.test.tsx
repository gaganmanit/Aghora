import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { setTokens } from '../../api';
import { newId, PARTIES, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 12, 3.8: what a site cash spend bought, recorded at 390 px. Fictional names. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const ENTRY_ID = newId();
const PUTTY = { id: newId(), name: 'Wall putty', uom: 'kg', active: true };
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
  window.innerWidth = 390;
  server.use(
    http.get('/api/items', () => HttpResponse.json([PUTTY, { id: newId(), name: 'Old primer', uom: 'litre', active: false }])),
    http.get('/api/stock/issue-trades', () => HttpResponse.json({ trades: [{ trade: 'flooring_tiling', label: 'Flooring and tiling' }, { trade: 'painting', label: 'Painting' }], suggested: null })),
    http.get('/api/alerts/waiting-count', () => HttpResponse.json({ approvals: 0, tickets: 0, total: 0 })),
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

it('a spend says what was bought: item, quantity and trade', async () => {
  const { container } = renderApp('/site-cash/new');
  await screen.findByText('Cash at site: ₹3,300');
  expect(screen.getByText('Counted on the job by trade. Bought in cash, not in stock.')).toBeTruthy();
  await userEvent.selectOptions(screen.getByLabelText(/^What for/), HEADS[0]!.id);
  await userEvent.type(screen.getByLabelText(/^Amount/), '850');
  await userEvent.upload(screen.getByLabelText(/Take a photo/), new File(['x'], 'bill.jpg', { type: 'image/jpeg' }));
  const item = (await screen.findByLabelText(/^Item/)) as HTMLSelectElement;
  await waitFor(() => expect([...item.options].map((o) => o.textContent)).toEqual(['No item', 'Wall putty']));
  await userEvent.selectOptions(item, PUTTY.id);
  // An item needs its quantity.
  await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
  expect(screen.getByText('Enter the quantity bought')).toBeTruthy();
  expect(created).toHaveLength(0);
  await userEvent.type(screen.getByLabelText(/^Quantity \(kg\)/), '20');
  await userEvent.selectOptions(await screen.findByLabelText('For which trade?'), 'painting');
  expectEachMessageOnce(container);
  await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
  await waitFor(() => expect(created).toHaveLength(1));
  expect(created[0]).toMatchObject({ kind: 'spend', amountPaise: 85_000, itemId: PUTTY.id, itemQty: '20', trade: 'painting' });
});

it('kharchi shows nothing about what was bought', async () => {
  renderApp('/site-cash/new');
  await screen.findByText('Cash at site: ₹3,300');
  await userEvent.click(screen.getByRole('radio', { name: /Kharchi/ }));
  expect(screen.queryByText('What was bought (optional)')).toBeNull();
});
