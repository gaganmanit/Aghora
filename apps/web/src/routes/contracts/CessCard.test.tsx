import { CESS_NOTE } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 9, 3.5: the 1% construction cess of each site, on the contracts summary. A status only. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const OTHER = newId();
const cess = [
  { projectId: PROJECT.id, projectCode: 'P001', projectName: 'Shivaji Nagar Villa', status: 'ca_to_confirm', reason: null, rateBps: 100, costToDatePaise: 200_000_000, estimatePaise: 2_000_000, updatedAt: null, updatedByName: null },
  { projectId: OTHER, projectCode: 'P002', projectName: 'Fictional Bungalow', status: 'exempt', reason: 'Fictional owner’s own house under ₹50 lakh', rateBps: 100, costToDatePaise: 30_000_000, estimatePaise: null, updatedAt: '2026-12-20T06:00:00.000Z', updatedByName: 'Fictional Owner' },
];

function serve(role: 'owner' | 'accountant') {
  const put: unknown[] = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(user(role))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/contractors', () => HttpResponse.json([])),
    http.get('/api/contracts/summary', () => HttpResponse.json({ workOrders: { active: 0, activeValuePaise: 0 }, retentionHeldPaise: 0, advanceOutstandingPaise: 0, contractorPayablePaise: 0, cess })),
    http.put(`/api/projects/${PROJECT.id}/cess`, async ({ request }) => {
      put.push(await request.json());
      return HttpResponse.json({ ...cess[0], status: 'applies' });
    }),
  );
  return put;
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

describe('construction cess card', () => {
  it('shows each site with its estimate, and the owner records the status', async () => {
    const put = serve('owner');
    const { container } = renderApp('/contractors');
    const card = within(await screen.findByRole('region', { name: 'Construction cess (1%)' }));
    expect(card.getByText(CESS_NOTE)).toBeTruthy();
    expect(card.getByText('P001 Shivaji Nagar Villa')).toBeTruthy();
    expect(card.getByText('₹20,000.00 on ₹20,00,000.00 cost to date')).toBeTruthy();
    expect(card.getByText('Exempt: Fictional owner’s own house under ₹50 lakh')).toBeTruthy();
    expect(card.getAllByText('CA to confirm').length).toBeGreaterThan(0);
    expectEachMessageOnce(container);

    await userEvent.click(card.getByRole('button', { name: 'Change cess status of P001' }));
    const d = within(await screen.findByRole('dialog', { name: 'Construction cess: P001 Shivaji Nagar Villa' }));
    await userEvent.selectOptions(d.getByLabelText('Status'), 'exempt');
    await userEvent.click(d.getByRole('button', { name: 'Save' }));
    expect(await d.findByText('Say why the project is exempt from the construction cess.')).toBeTruthy();
    expect(put).toHaveLength(0);
    await userEvent.selectOptions(d.getByLabelText('Status'), 'applies');
    await userEvent.click(d.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(put).toEqual([{ status: 'applies', reason: null }]));
  });

  it('the accountant reads it and cannot change it', async () => {
    serve('accountant');
    renderApp('/contractors');
    const card = within(await screen.findByRole('region', { name: 'Construction cess (1%)' }));
    expect(card.getByText('P002 Fictional Bungalow')).toBeTruthy();
    expect(card.queryByRole('button', { name: /Change cess status/ })).toBeNull();
  });
});
