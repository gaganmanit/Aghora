import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { todayIst } from '../../workflow';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const today = todayIst();
const supplier = { id: newId(), name: 'Bhopal Earthmovers' };
const jcb = {
  id: newId(), projectId: PROJECT.id, projectCode: PROJECT.code, partyId: supplier.id, partyName: supplier.name,
  description: 'JCB 3DX with operator', qty: '1.000', onHire: '2026-12-01', offHire: '2026-12-10', note: null, daysOnHire: 10, createdAt: '2026-12-01T05:00:00Z',
};
const plates = {
  id: newId(), projectId: PROJECT.id, projectCode: PROJECT.code, partyId: supplier.id, partyName: supplier.name,
  description: 'Shuttering plates', qty: '200.000', onHire: '2026-12-15', offHire: null, note: null, daysOnHire: 8, createdAt: '2026-12-15T05:00:00Z',
};
let posts: Array<{ url: string; body: unknown }>;

function as(role: 'supervisor' | 'accountant' | 'manager', rows: unknown[]) {
  server.use(
    http.get('/api/me', () => HttpResponse.json({ ...user(role), projectIds: [PROJECT.id] })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key))),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/equipment-hires', () => HttpResponse.json(rows)),
    http.get('/api/equipment-hires/suppliers', () => HttpResponse.json([supplier])),
  );
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  posts = [];
});

describe('Hired equipment', () => {
  it('a supervisor adds a hire and marks it off hire, and never sees a rate', async () => {
    as('supervisor', [jcb, plates]);
    server.use(
      http.post('/api/equipment-hires', async ({ request }) => {
        posts.push({ url: 'create', body: await request.json() });
        return HttpResponse.json({ ...plates, id: newId(), description: 'Concrete mixer', qty: '1.000', onHire: today, daysOnHire: 1 }, { status: 201 });
      }),
      http.post(`/api/equipment-hires/${plates.id}/off-hire`, async ({ request }) => {
        posts.push({ url: 'off', body: await request.json() });
        return HttpResponse.json({ ...plates, offHire: today, daysOnHire: 8 });
      }),
    );
    const { container } = renderApp('/assets/hired');
    // What is still on hire comes first; the JCB went back on 10 Dec.
    await screen.findByText('Shuttering plates');
    expect(screen.queryByText('JCB 3DX with operator')).toBeNull();
    await userEvent.click(screen.getByRole('tab', { name: /^All/ }));
    const list = await screen.findByRole('table', { name: 'Hired equipment' });
    expect(within(list).getByText('JCB 3DX with operator')).toBeTruthy();
    expect(container.textContent).not.toMatch(/₹|Rate|Expected charge/);

    await userEvent.click(screen.getByRole('button', { name: 'Add hire' }));
    const dialog = await screen.findByRole('dialog', { name: 'Hired equipment' });
    await userEvent.selectOptions(within(dialog).getByLabelText('Supplier'), supplier.id);
    await userEvent.type(within(dialog).getByLabelText('What is hired'), 'Concrete mixer');
    // The office enters the rate: the site form has no rate.
    expect(within(dialog).queryByLabelText(/^Rate agreed/)).toBeNull();
    expect(within(dialog).queryByLabelText('Per')).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save hire' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.body).toEqual({ projectId: PROJECT.id, partyId: supplier.id, description: 'Concrete mixer', qty: '1', onHire: today, note: null });

    await userEvent.click(screen.getByRole('button', { name: 'Off hire: Shuttering plates' }));
    const off = await screen.findByRole('dialog', { name: 'Off hire' });
    await userEvent.click(within(off).getByRole('button', { name: 'Mark off hire' }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toEqual({ url: 'off', body: { offHire: today } });
  });

  it('the office sees days on hire and the expected charge', async () => {
    as('accountant', [{ ...jcb, ratePaise: 450_000, ratePer: 'day', chargePaise: 4_500_000 }]);
    renderApp('/assets/hired');
    await userEvent.click(await screen.findByRole('tab', { name: /^All/ }));
    const list = await screen.findByRole('table', { name: 'Hired equipment' });
    const row = within(list).getByText('JCB 3DX with operator').closest('tr')!;
    expect(row.textContent).toContain('₹4,500/day');
    expect(row.textContent).toContain('₹45,000');
    expect(row.textContent).toContain('10 days');
  });

  it('the office may leave the rate for later; a hire without one shows the rate is to be entered', async () => {
    as('accountant', [{ ...plates, ratePaise: null, ratePer: null, chargePaise: null, rateMissing: true }]);
    server.use(
      http.post('/api/equipment-hires', async ({ request }) => {
        posts.push({ url: 'create', body: await request.json() });
        return HttpResponse.json({ ...plates, id: newId() }, { status: 201 });
      }),
    );
    renderApp('/assets/hired');
    const list = await screen.findByRole('table', { name: 'Hired equipment' });
    const row = within(list).getByText('Shuttering plates').closest('tr')!;
    expect(row.textContent).toContain('Rate to enter');
    // An accountant records but does not correct hires.
    expect(within(row).queryByRole('button', { name: /Correct/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Add hire' }));
    const dialog = await screen.findByRole('dialog', { name: 'Hired equipment' });
    await userEvent.selectOptions(within(dialog).getByLabelText('Supplier'), supplier.id);
    await userEvent.type(within(dialog).getByLabelText('What is hired'), 'Tower crane');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save hire' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.body).toMatchObject({ description: 'Tower crane', ratePaise: null, ratePer: null });
  });

  it('a manager enters the rate and undoes an off-hire, giving the reason', async () => {
    const off = { ...jcb, ratePaise: null, ratePer: null, chargePaise: null, rateMissing: true, updatedAt: '2026-12-10T05:00:00.000Z' };
    as('manager', [off]);
    const patches: Array<{ body: unknown; ifMatch: string | null }> = [];
    server.use(
      http.patch(`/api/equipment-hires/${jcb.id}`, async ({ request }) => {
        patches.push({ body: await request.json(), ifMatch: request.headers.get('if-match') });
        return HttpResponse.json({ ...off, ratePaise: 450_000, ratePer: 'day', chargePaise: 4_500_000, rateMissing: false });
      }),
    );
    renderApp('/assets/hired');
    await userEvent.click(await screen.findByRole('tab', { name: /^All/ }));
    const list = await screen.findByRole('table', { name: 'Hired equipment' });
    await userEvent.click(within(list).getByRole('button', { name: 'Correct: JCB 3DX with operator' }));
    const dialog = await screen.findByRole('dialog', { name: 'Correct this hire' });
    await userEvent.type(within(dialog).getByLabelText(/^Rate agreed/), '4500');
    await userEvent.click(within(dialog).getByRole('checkbox', { name: /Still on hire/ }));
    await userEvent.type(within(dialog).getByLabelText('Why is it corrected?'), 'Rate from the quote; went back later');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save correction' }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual({
      body: { ratePaise: 450_000, ratePer: 'day', offHire: null, reason: 'Rate from the quote; went back later' },
      ifMatch: '"2026-12-10T05:00:00.000Z"',
    });
  });

  it('says once that off hire cannot be before on hire', async () => {
    as('supervisor', [plates]);
    server.use(
      http.post(`/api/equipment-hires/${plates.id}/off-hire`, () =>
        HttpResponse.json({ code: 'HIRE_OFF_BEFORE_ON', message: 'The off-hire date cannot be before the on-hire date, 2026-12-15.' }, { status: 422 }),
      ),
    );
    const { container } = renderApp('/assets/hired');
    await userEvent.click(await screen.findByRole('button', { name: 'Off hire: Shuttering plates' }));
    const off = await screen.findByRole('dialog', { name: 'Off hire' });
    await userEvent.click(within(off).getByRole('button', { name: 'Mark off hire' }));
    expect(await within(off).findByText(/cannot be before the on-hire date/)).toBeTruthy();
    expectEachMessageOnce(container);
  });
});
