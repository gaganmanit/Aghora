import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens, type SessionUser } from '../api';
import { newId, user } from '../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../test-utils';
import { screensFor } from './Search';

/** Pass 11, 4.11 (research AN2): one search box in the top bar, and a search button on the phone. */
const server = setupServer();
let me: SessionUser;
const asked: string[] = [];
const leadId = newId();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  asked.length = 0;
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/alerts/waiting-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/search', ({ request }) => {
      const q = new URL(request.url).searchParams.get('q') ?? '';
      asked.push(q);
      return HttpResponse.json({
        results: q.includes('9876') ? [{ kind: 'lead', id: leadId, title: 'Mr R. Khanna (fictional)', subtitle: 'Lead LD/0042 · new', link: `/leads/${leadId}` }] : [],
      });
    }),
  );
});

describe('search', () => {
  it("'bank' offers Bank reconciliation", async () => {
    me = user('accountant');
    const { container } = renderApp('/account');
    const box = await screen.findByRole('combobox', { name: 'Search' });
    await userEvent.type(box, 'bank');
    const list = await screen.findByRole('listbox', { name: 'Search results' });
    const screensGroup = within(list).getByRole('group', { name: 'Screens' });
    expect(within(screensGroup).getByRole('option', { name: /Bank reconciliation/ })).toBeTruthy();
    expectEachMessageOnce(container);
  });

  it('a phone number finds the lead, and the link opens it', async () => {
    me = user('manager');
    renderApp('/account');
    const box = await screen.findByRole('combobox', { name: 'Search' });
    await userEvent.type(box, '98765 43210');
    const list = await screen.findByRole('listbox', { name: 'Search results' });
    const leads = await within(list).findByRole('group', { name: 'Leads' });
    const option = within(leads).getByRole('option', { name: /Mr R. Khanna \(fictional\)/ });
    expect(option.getAttribute('href')).toBe(`/leads/${leadId}`);
    await waitFor(() => expect(asked.at(-1)).toBe('98765 43210'));
  });

  it('one letter asks nothing', async () => {
    me = user('owner');
    renderApp('/account');
    await userEvent.type(await screen.findByRole('combobox', { name: 'Search' }), 'b');
    await new Promise((r) => setTimeout(r, 400));
    expect(asked).toEqual([]);
    expect(screen.queryByRole('listbox', { name: 'Search results' })).toBeNull();
  });

  it('a supervisor is offered only his own screens', () => {
    expect(screensFor('supervisor', 'bank')).toEqual([]);
    expect(screensFor('supervisor', 'labour').map((i) => i.path)).toEqual(['/labour']);
    expect(screensFor('accountant', 'BANK').map((i) => i.label)).toEqual(['Bank reconciliation']);
  });
});
