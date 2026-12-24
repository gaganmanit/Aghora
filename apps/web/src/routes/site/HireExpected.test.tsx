import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { todayIst } from '../../workflow';

// Pass 10, 3.2 (research S2): the supervisor gives the date a hire is expected back, on a phone.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

const today = todayIst();
const supplier = { id: newId(), name: 'Bhopal Earthmovers (fictional)' };
const plates = {
  id: newId(), projectId: PROJECT.id, projectCode: PROJECT.code, partyId: supplier.id, partyName: supplier.name,
  description: 'Shuttering plates', qty: '200.000', onHire: '2026-12-01', offHire: null, expectedOffHire: '2026-12-10', note: null, daysOnHire: 20, createdAt: '2026-12-01T05:00:00Z',
};
let posts: unknown[];
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  posts = [];
  vi.stubGlobal('innerWidth', 390);
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query === '(max-width: 767.98px)', media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  server.use(
    http.get('/api/me', () => HttpResponse.json({ ...user('supervisor'), projectIds: [PROJECT.id] })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key))),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/equipment-hires', () => HttpResponse.json([plates])),
    http.get('/api/equipment-hires/suppliers', () => HttpResponse.json([supplier])),
    http.post('/api/equipment-hires', async ({ request }) => {
      const body = await request.json();
      posts.push(body);
      if ((body as { expectedOffHire?: string }).expectedOffHire === '2020-01-01') {
        return HttpResponse.json({ code: 'HIRE_EXPECTED_BEFORE_ON', message: `The expected return date cannot be before the hire began, ${today}.` }, { status: 422 });
      }
      return HttpResponse.json({ ...plates, id: newId(), description: 'Concrete mixer', qty: '1.000', onHire: today, expectedOffHire: '2027-02-15', daysOnHire: 1 }, { status: 201 });
    }),
  );
});

it('supervisor sets the return date at 390 px', async () => {
  const { container } = renderApp('/assets/hired');
  // A hire past its return date says so on the site's list, with no rate.
  await screen.findByText('Shuttering plates');
  expect(screen.getByText(/Expected back 10 Dec 2026/)).toBeTruthy();
  expect(container.textContent).not.toMatch(/₹|Rate|Expected charge/);

  await userEvent.click(screen.getByRole('button', { name: 'Add hire' }));
  const dialog = await screen.findByRole('dialog', { name: 'Hired equipment' });
  await userEvent.selectOptions(within(dialog).getByLabelText('Supplier'), supplier.id);
  await userEvent.type(within(dialog).getByLabelText('What is hired'), 'Concrete mixer');
  const expected = within(dialog).getByLabelText('Expected back (optional)') as HTMLInputElement;
  expect(expected.min).toBe(today);
  await userEvent.clear(expected);
  await userEvent.type(expected, '2020-01-01');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save hire' }));
  // Before the hire began: said once, beside the date, and nothing is sent.
  expect(await within(dialog).findByText('Not before the hire began')).toBeTruthy();
  expect(posts).toHaveLength(0);
  expectEachMessageOnce(document.body);

  await userEvent.clear(expected);
  await userEvent.type(expected, '2027-02-15');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save hire' }));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toEqual({ projectId: PROJECT.id, partyId: supplier.id, description: 'Concrete mixer', qty: '1', onHire: today, expectedOffHire: '2027-02-15', note: null });
});
