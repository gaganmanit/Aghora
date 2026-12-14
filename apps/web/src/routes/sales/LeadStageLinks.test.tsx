import { LEAD_STAGE_LABEL, LEAD_STAGES, OPEN_LEAD_STAGES } from '@aghora/shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ME_KEY } from '../../auth';
import { LEADS_KEY } from './types';
import { makeRouter } from '../../router';
import { newId, SETTINGS, user } from '../../test-fixtures';
import { renderApp, testQueryClient } from '../../test-utils';

const server = setupServer();
const leads = LEAD_STAGES.map((stage, i) => ({
  id: newId(), name: 'House ' + LEAD_STAGE_LABEL[stage], leadNo: 'LD-' + i, phone: '980000001' + i,
  stage, path: 'turnkey', source: 'walk_in', nextFollowUp: null, budgetPaise: null,
}));

beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('manager'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/projects', () => HttpResponse.json([])),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/leads', () => HttpResponse.json(leads)),
    http.get('/api/sales/summary', () => HttpResponse.json({
      leads: { open: OPEN_LEAD_STAGES.length, byStage: { new: 1, site_visit: 1, won: 1, lost: 1 } },
      followUps: { overdue: 0, dueToday: 0 },
      quotes: { sentOpen: 3, sentOpenValuePaise: 15000000, awaitingApproval: 2 },
      conversionBps: 5000,
    })),
  );
});

function stageSelected() {
  return within(screen.getByRole('tablist', { name: 'Stage' })).getByRole('tab', { selected: true }).getAttribute('data-tab');
}

function openLeads() {
  const qc = testQueryClient();
  const history = createMemoryHistory({ initialEntries: ['/leads?tab=quoted'] });
  const router = makeRouter(qc, history);
  render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
  return {
    qc,
    go: (search: Record<string, unknown>) => act(async () => { await router.navigate({ to: '.', search: search as never }); }),
    back: () => act(async () => { history.back(); }),
  };
}

it('opens the requested stage, applies every stage link and separates all leads from open leads', async () => {
  const nav = openLeads();
  await screen.findByRole('link', { name: 'House Quoted' });
  expect(stageSelected()).toBe('quoted');
  const rows = () => within(screen.getByRole('table', { name: 'Leads' })).getAllByRole('link').map(link => link.textContent);
  for (const stage of LEAD_STAGES) {
    await nav.go({ tab: stage });
    expect(stageSelected()).toBe(stage);
    expect(rows()).toEqual(['House ' + LEAD_STAGE_LABEL[stage]]);
  }
  await nav.go({ tab: 'all' });
  expect(rows()).toHaveLength(leads.length);
  await nav.go({ tab: 'open' });
  expect(rows()).toHaveLength(OPEN_LEAD_STAGES.length);
  for (const tab of ['invalid', ['quoted'], undefined]) {
    await nav.go({ tab: 'won' });
    await nav.go({ tab });
    expect(stageSelected()).toBe('open');
    expect(rows()).not.toContain('House Won');
  }
});

it('handles Back and query changes without discarding the search, interest, view or an unrelated manual selection', async () => {
  const u = userEvent.setup();
  const nav = openLeads();
  await screen.findByRole('link', { name: 'House Quoted' });
  await nav.go({ tab: 'won' });
  await u.click(screen.getByRole('tab', { name: /^Lost/ }));
  await u.type(screen.getByRole('searchbox', { name: 'Search leads' }), 'House');
  await u.selectOptions(screen.getByLabelText('Interest'), 'turnkey');
  await nav.go({ tab: 'won', detail: 'extra' });
  expect(stageSelected()).toBe('lost');
  await nav.back();
  expect(stageSelected()).toBe('lost');
  await u.click(screen.getByRole('tab', { name: 'Pipeline' }));
  await nav.back();
  expect(screen.getByRole('tab', { name: 'Pipeline', selected: true })).toBeTruthy();
  await u.click(screen.getByRole('tab', { name: 'List' }));
  await waitFor(() => expect(stageSelected()).toBe('quoted'));
  expect(screen.getByLabelText('Search leads')).toHaveProperty('value', 'House');
  expect(screen.getByLabelText('Interest')).toHaveProperty('value', 'turnkey');
});

it('identifies the Smart estimate alongside both quotation counts', async () => {
  renderApp('/leads');
  const card = await screen.findByRole('link', { name: /Quotes with clients.*Smart estimate/ });
  expect(card.textContent).toContain('₹1.5 L');
  expect(card.textContent).toContain('3 open · 2 awaiting approval');
});

it('hides the whole contact register after a denied refresh even if the next read fails offline', async () => {
  const { qc } = openLeads();
  await screen.findByRole('link', { name: 'House Quoted' });
  let status = 403;
  server.use(http.get('/api/leads', () => new HttpResponse(null, { status })));
  await act(async () => { await qc.invalidateQueries({ queryKey: LEADS_KEY }); });
  await waitFor(() => expect(screen.queryByText('House Quoted')).toBeNull());
  expect(qc.getQueryData(LEADS_KEY)).toBeUndefined();
  status = 503;
  await act(async () => { await qc.invalidateQueries({ queryKey: LEADS_KEY }); });
  expect(screen.queryByText('House Quoted')).toBeNull();
  expect(screen.queryByRole('button', { name: 'New lead' })).toBeNull();
});

it('hides the list immediately on losing office access', async () => {
  const { qc } = openLeads();
  await screen.findByRole('link', { name: 'House Quoted' });
  await act(async () => { qc.setQueryData(ME_KEY, { ...qc.getQueryData<object>(ME_KEY), role: 'supervisor' }); });
  await waitFor(() => expect(screen.queryByText('House Quoted')).toBeNull());
  expect(qc.getQueryData(LEADS_KEY)).toBeUndefined();
});
