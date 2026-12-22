import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const SUMMARY = {
  inspections: { periodDays: 90, signedOff: 0, passed: 0, passRatePct: null, openFails: 0, awaitingSignoff: 0 },
  snags: { open: 0, critical: 0, overdue: 0 },
  fixesAwaitingCheck: 0,
  handovers: { awaitingIssue: 0, issued: 0, unitsInDlp: 0 },
  dlpTickets: { open: 0, overdue: 0, awaitingCheck: 0 },
  warranties: { expiring: 0, alertDays: 30 },
};

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/qa-inspections', () => HttpResponse.json([])),
    http.get('/api/quality/summary', () => HttpResponse.json(SUMMARY)),
    http.get('/api/quality/milestones', () => HttpResponse.json([{ milestone: 'Roof slab', blocked: false }])),
  );
});

describe('Stages that need a pass', () => {
  it('lets a manager tick a stage and saves the whole list', async () => {
    let stages: Array<{ key: string; name: string }> = [];
    const sent: unknown[] = [];
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('manager'))),
      http.get(`/api/projects/${PROJECT.id}/quality-billing-stages`, () => HttpResponse.json({ stages })),
      http.put(`/api/projects/${PROJECT.id}/quality-billing-stages`, async ({ request }) => {
        const body = (await request.json()) as { names: string[] };
        sent.push(body);
        stages = body.names.map((name) => ({ key: name.toLowerCase(), name }));
        return HttpResponse.json({ stages });
      }),
    );
    renderApp('/quality');
    const card = await screen.findByRole('region', { name: 'Stages that need a pass' });
    expect(await within(card).findByText('No stage needs a pass yet. Billing works as before.')).toBeTruthy();
    await userEvent.type(within(card).getByLabelText('Stage name'), 'Plinth beam');
    await userEvent.click(within(card).getByRole('button', { name: 'Add stage' }));
    await waitFor(() => expect(sent).toEqual([{ names: ['Plinth beam'] }]));
    expect(await within(card).findByText('Plinth beam')).toBeTruthy();
    await userEvent.type(within(card).getByLabelText('Stage name'), 'Roof slab');
    await userEvent.click(within(card).getByRole('button', { name: 'Add stage' }));
    await waitFor(() => expect(sent.at(-1)).toEqual({ names: ['Plinth beam', 'Roof slab'] }));
    await userEvent.click(await within(card).findByRole('button', { name: 'Remove Plinth beam' }));
    await waitFor(() => expect(sent.at(-1)).toEqual({ names: ['Roof slab'] }));
  });

  it('shows the list to a supervisor without changing it', async () => {
    server.use(
      http.get('/api/me', () => HttpResponse.json({ ...user('supervisor'), projectIds: [PROJECT.id] })),
      http.get(`/api/projects/${PROJECT.id}/quality-billing-stages`, () => HttpResponse.json({ stages: [{ key: 'roof slab', name: 'Roof slab' }] })),
    );
    renderApp('/quality');
    const card = await screen.findByRole('region', { name: 'Stages that need a pass' });
    expect(await within(card).findByText('Roof slab')).toBeTruthy();
    expect(within(card).queryByLabelText('Stage name')).toBeNull();
    expect(within(card).queryByRole('button', { name: /Remove/ })).toBeNull();
  });

  it('says a failed save once', async () => {
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('owner'))),
      http.get(`/api/projects/${PROJECT.id}/quality-billing-stages`, () => HttpResponse.json({ stages: [] })),
      http.put(`/api/projects/${PROJECT.id}/quality-billing-stages`, () => HttpResponse.json({ code: 'FORBIDDEN', message: 'You do not have permission to do this' }, { status: 403 })),
    );
    const { container } = renderApp('/quality');
    const card = await screen.findByRole('region', { name: 'Stages that need a pass' });
    await userEvent.type(within(card).getByLabelText('Stage name'), 'Plinth beam');
    await userEvent.click(within(card).getByRole('button', { name: 'Add stage' }));
    expect(await within(card).findByText('You do not have permission to do this')).toBeTruthy();
    expectEachMessageOnce(container);
  });
});
