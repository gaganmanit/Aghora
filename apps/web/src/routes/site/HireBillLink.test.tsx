import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 8, 3.3: the office links a hire bill to the hire and sees it against the expected charge. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const supplier = { id: newId(), name: 'Bhopal Earthmovers' };
const billId = newId();
const jcb = {
  id: newId(), projectId: PROJECT.id, projectCode: PROJECT.code, partyId: supplier.id, partyName: supplier.name,
  description: 'JCB 3DX with operator', qty: '1.000', ratePaise: 450_000, ratePer: 'day', onHire: '2026-12-01', offHire: '2026-12-09', note: null, daysOnHire: 9,
  chargePaise: 4_050_000, rateMissing: false, bills: [] as unknown[], billedPaise: 0, differencePaise: -4_050_000, createdAt: '2026-12-01T05:00:00Z',
};
let posts: unknown[];

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  posts = [];
  let row = jcb;
  server.use(
    http.get('/api/me', () => HttpResponse.json({ ...user('accountant'), projectIds: [] })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key))),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/equipment-hires', () => HttpResponse.json([row])),
    http.get('/api/equipment-hires/suppliers', () => HttpResponse.json([supplier])),
    http.get('/api/purchase-bills', () =>
      HttpResponse.json([
        { id: billId, partyId: supplier.id, partyName: supplier.name, billNo: 'JCB-77', billDate: '2026-12-10', projectId: PROJECT.id, taxablePaise: 5_400_000, status: 'posted' },
        { id: newId(), partyId: newId(), partyName: 'Someone else', billNo: 'X-1', billDate: '2026-12-10', projectId: PROJECT.id, taxablePaise: 100_000, status: 'posted' },
      ]),
    ),
    http.post(`/api/equipment-hires/${jcb.id}/bills`, async ({ request }) => {
      const body = (await request.json()) as { amountPaise: number };
      posts.push(body);
      row = { ...jcb, bills: [{ id: newId(), purchaseBillId: billId, billNo: 'JCB-77', billDate: '2026-12-10', amountPaise: body.amountPaise }], billedPaise: body.amountPaise, differencePaise: body.amountPaise - jcb.chargePaise };
      return HttpResponse.json({ id: newId(), hireId: jcb.id, purchaseBillId: billId, amountPaise: body.amountPaise }, { status: 201 });
    }),
  );
});

it('links a bill of the same supplier and site, and shows billed against expected', async () => {
  const { container } = renderApp('/assets/hired');
  await userEvent.click(await screen.findByRole('tab', { name: 'All' }));
  await userEvent.click((await screen.findAllByRole('button', { name: 'Link bill: JCB 3DX with operator' }))[0]!);
  const dialog = await screen.findByRole('dialog', { name: 'Link a hire bill' });
  const picker = within(dialog).getByLabelText('Bill') as HTMLSelectElement;
  await waitFor(() => expect([...picker.options].map((o) => o.textContent)).toEqual(['Choose the bill', 'JCB-77 · 10 Dec 2026 · ₹54,000']));
  await userEvent.selectOptions(picker, billId);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Link bill' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Link a hire bill' })).toBeNull());
  expect(posts).toEqual([{ purchaseBillId: billId, amountPaise: 5_400_000 }]);
  expect((await screen.findAllByText('Billed ₹54,000 of ₹40,500 expected (₹13,500 more)')).length).toBeGreaterThan(0);
  expectEachMessageOnce(container);
});
