import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { LeadRow, RateTier } from './types';

/** Pass 11, 2.2: until the owner checks the rate card, a new quotation says its wording is a first draft. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const NOW = '2026-12-25T06:00:00.000Z';
const NOTICE = 'Specifications not yet checked by the owner. The wording on the rate card is a first draft.';
const tier = (t: RateTier['tier'], label: string, checked: boolean): RateTier => ({
  tier: t, label, tagline: null, ratePaise: 145_000, specs: [], updatedBy: null, updatedAt: NOW,
  checkedBy: checked ? newId() : null, checkedAt: checked ? NOW : null,
});
const lead: LeadRow = {
  id: newId(), leadNo: 'LD/26-27/00001', name: 'Mrs A. Sharma (fictional)', phone: '9826012345', email: null, location: 'Kolar Road', source: 'walk_in', channelPartnerId: null,
  channelPartnerName: null, path: 'turnkey', plotAreaSqft: '1500.000', plotDimensions: '30 x 50', budgetPaise: null, tierInterest: 'smart', projectId: null,
  projectCode: null, projectName: null, assignedTo: null, assignedName: null, stage: 'contacted', stageChangedAt: NOW, lostReason: null, notes: null,
  createdBy: newId(), createdAt: NOW, updatedAt: NOW, nextFollowUp: null, openFollowUps: 0, lastActivityAt: null, quoteCount: 0,
};

function serve(tiers: RateTier[]) {
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/quote-tiers', () => HttpResponse.json(tiers)),
    http.get('/api/leads', () => HttpResponse.json([lead])),
    http.get('/api/sales/people', () => HttpResponse.json([])),
    http.get('/api/channel-partners', () => HttpResponse.json([])),
  );
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

describe('the rate card notice on a new quotation', () => {
  it('a new quotation shows the notice until all three are checked', async () => {
    serve([tier('essential', 'Essential', true), tier('smart', 'Smart', false), tier('premium', 'Premium', true)]);
    const { container, unmount } = renderApp(`/quotations/new?leadId=${lead.id}`);
    expect(await screen.findByText(NOTICE)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open the rate card' }).getAttribute('href')).toBe('/rate-card');
    expectEachMessageOnce(container);
    unmount();

    server.resetHandlers();
    serve([tier('essential', 'Essential', true), tier('smart', 'Smart', true), tier('premium', 'Premium', true)]);
    renderApp(`/quotations/new?leadId=${lead.id}`);
    await screen.findByLabelText('Smart rate per sq ft');
    expect(screen.queryByText(NOTICE)).toBeNull();
  });
});
