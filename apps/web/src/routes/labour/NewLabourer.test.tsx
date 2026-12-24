import { ERROR_MESSAGES } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { todayIst } from '../../workflow';

// Pass 9, 4.1 (research L1, U3): the supervisor adds a new labourer from the attendance screen;
// the office sets his rate.
const today = todayIst();
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function asUser(role: Parameters<typeof user>[0], labour: unknown[] = []) {
  const me = user(role);
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key))),
    http.get('/api/projects/:project/tasks', () => HttpResponse.json([])),
    http.get('/api/projects/:project/attendance/:date/day', () => HttpResponse.json({ day: null })),
    http.get('/api/parties', () => HttpResponse.json(labour)),
    http.get(`/api/projects/${PROJECT.id}/attendance`, () => HttpResponse.json({ projectId: PROJECT.id, from: today, to: today, labourers: [] })),
  );
  return me;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

describe('New labourer', () => {
  it('empty state offers New labourer to the supervisor', async () => {
    asUser('supervisor');
    const posts: unknown[] = [];
    const ramesh = { id: newId(), type: 'labour', name: 'Ramesh (fictional)', phone: null, skill: 'skilled', active: true };
    server.use(
      http.post(`/api/projects/${PROJECT.id}/labourers`, async ({ request }) => {
        posts.push(await request.json());
        server.use(http.get('/api/parties', () => HttpResponse.json([{ ...ramesh, dailyRatePaise: null, trade: null }])));
        return HttpResponse.json(ramesh, { status: 201 });
      }),
    );
    const { container } = renderApp('/labour');
    expect(await screen.findByText('No labourers on the list yet.')).toBeTruthy();
    expect(screen.queryByText(/Masters/)).toBeNull();
    await userEvent.click(screen.getAllByRole('button', { name: 'New labourer' })[0]!);
    await userEvent.type(screen.getByLabelText(/Name/), 'Ramesh (fictional)');
    await userEvent.selectOptions(screen.getByLabelText(/Skill/), 'skilled');
    expect(screen.getByRole('dialog', { name: 'New labourer' }).textContent).toContain('The office sets the daily rate');
    await userEvent.click(screen.getByRole('button', { name: 'Add labourer' }));
    await waitFor(() => expect(posts).toEqual([{ name: 'Ramesh (fictional)', skill: 'skilled', requestId: expect.stringMatching(/^[0-9a-f-]{36}$/), expectedOperatorId: expect.any(String) }]));
    expect(await screen.findByRole('button', { name: 'Ramesh (fictional) present' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('₹');
    expectEachMessageOnce(container);
  });

  // Review I-4: a retry keeps the request id; the same name is a question, then "Add anyway".
  it('a retry keeps the request id, and the same name asks first', async () => {
    asUser('supervisor');
    const posts: Array<Record<string, unknown>> = [];
    const ramesh = { id: newId(), type: 'labour', name: 'Mahesh (fictional)', phone: null, skill: 'skilled', active: true };
    server.use(
      http.post(`/api/projects/${PROJECT.id}/labourers`, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        posts.push(body);
        if (posts.length === 1) return HttpResponse.error();
        if (!body.confirmDuplicate) return HttpResponse.json({ code: 'LABOURER_POSSIBLE_DUPLICATE', message: ERROR_MESSAGES.LABOURER_POSSIBLE_DUPLICATE('Mahesh (fictional)') }, { status: 409 });
        return HttpResponse.json(ramesh, { status: 201 });
      }),
    );
    const { container } = renderApp('/labour');
    await userEvent.click((await screen.findAllByRole('button', { name: 'New labourer' }))[0]!);
    await userEvent.type(screen.getByLabelText(/Name/), 'Mahesh (fictional)');
    await userEvent.selectOptions(screen.getByLabelText(/Skill/), 'skilled');
    await userEvent.click(screen.getByRole('button', { name: 'Add labourer' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    await userEvent.click(screen.getByRole('button', { name: 'Add labourer' }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]!.requestId).toBe(posts[0]!.requestId);
    expect(await screen.findByText(/already on the labour list/)).toBeTruthy();
    expectEachMessageOnce(container);
    await userEvent.click(screen.getByRole('button', { name: 'Add anyway' }));
    await waitFor(() => expect(posts).toHaveLength(3));
    expect(posts[2]).toMatchObject({ confirmDuplicate: true });
    // Re-review I-4: the same form keeps its id after the 409, so a second tap cannot save twice.
    expect(posts[2]!.requestId).toBe(posts[1]!.requestId);
  });

  it('the office sees new labourers and sets the rate', async () => {
    asUser('accountant');
    const ramesh = { id: newId(), name: 'Ramesh (fictional)', phone: null, skill: 'skilled', createdAt: '2027-01-04T20:00:00Z' };
    const puts: unknown[] = [];
    server.use(
      http.get('/api/labourers/rate-to-set', () => HttpResponse.json([ramesh])),
      http.put(`/api/labourers/${ramesh.id}/rate`, async ({ request }) => {
        puts.push(await request.json());
        server.use(http.get('/api/labourers/rate-to-set', () => HttpResponse.json([])));
        return HttpResponse.json({ ...ramesh, dailyRatePaise: 80000 });
      }),
    );
    const { container } = renderApp('/labour');
    expect(await screen.findByText('New on site, rate to set')).toBeTruthy();
    // Added at 01:30 on 5 Jan in India: the day shown is India's.
    expect(screen.getByText(/added 5 Jan 2027/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Set rate for Ramesh (fictional)' }));
    await userEvent.type(screen.getByLabelText(/Daily rate/), '800');
    await userEvent.click(screen.getByRole('button', { name: 'Save rate' }));
    await waitFor(() => expect(puts).toEqual([{ dailyRatePaise: 80000 }]));
    await waitFor(() => expect(screen.queryByText('New on site, rate to set')).toBeNull());
    expectEachMessageOnce(container);
  });

  it('a supervisor never asks for rates to set', async () => {
    asUser('supervisor');
    let asked = false;
    server.use(http.get('/api/labourers/rate-to-set', () => { asked = true; return HttpResponse.json([]); }));
    renderApp('/labour');
    await screen.findByText('No labourers on the list yet.');
    expect(asked).toBe(false);
  });

  it('a wage sheet waiting for a rate shows the labourers to set, once', async () => {
    asUser('accountant');
    const ramesh = { id: newId(), name: 'Ramesh (fictional)', phone: null, skill: 'skilled', createdAt: `${today}T05:00:00.000Z` };
    server.use(
      http.get('/api/wage-sheets', () => HttpResponse.json([])),
      http.get('/api/labourers/rate-to-set', () => HttpResponse.json([ramesh])),
      http.post('/api/wage-sheets', () => HttpResponse.json({ code: 'LABOUR_RATE_MISSING', message: ERROR_MESSAGES.LABOUR_RATE_MISSING(1) }, { status: 422 })),
    );
    const { container } = renderApp('/labour/wage-sheets');
    await userEvent.click(await screen.findByRole('button', { name: /New wage sheet/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Create wage sheet' }));
    const waiting = await screen.findByRole('region', { name: 'Rates to set before this wage sheet' });
    expect(within(waiting).getByText(ERROR_MESSAGES.LABOUR_RATE_MISSING(1))).toBeTruthy();
    expect(within(waiting).getByRole('button', { name: 'Set rate for Ramesh (fictional)' })).toBeTruthy();
    expectEachMessageOnce(container);
  });
});

