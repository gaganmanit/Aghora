import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { PROJECT, SETTINGS, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';

/** Pass 11, 4.6 (research D1): the rules list says where an alert goes when its role has nobody. */
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

const rule = {
  id: crypto.randomUUID(), name: 'Approvals waiting', source: 'approval_pending', condition: null,
  level1Hours: 24, level2Hours: 48, level3Hours: 72, level1Role: 'manager', level2Role: 'accountant', level3Role: 'owner',
  active: true, openTickets: 0, unfilledRoles: ['manager'],
};

describe('rules with no active role', () => {
  it('a level whose role has nobody says it goes to the owner', async () => {
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('owner'))),
      http.get('/api/projects', () => HttpResponse.json([PROJECT])),
      http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
      http.get('/api/escalations/rules', () => HttpResponse.json([rule])),
      http.get('/api/escalations/sources', () => HttpResponse.json([])),
      http.get('/api/escalations/tickets', () => HttpResponse.json([])),
      http.get('/api/compliance/due', () => HttpResponse.json([])),
      http.get('/api/compliance/own-dates', () => HttpResponse.json([])),
      http.get('/api/dms/not-seen', () => HttpResponse.json([])),
    );
    renderApp('/escalations');
    await userEvent.click(await screen.findByRole('tab', { name: /Rules/ }));
    expect((await screen.findAllByText('No active manager: goes to the owner')).length).toBeGreaterThan(0);
    expect(screen.queryByText('No active accountant: goes to the owner')).toBeNull();
  });
});
