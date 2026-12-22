import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';
import { todayIst } from '../../workflow';

const today = todayIst();
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const gupta = { id: newId(), name: 'Gupta Masonry', trade: 'Civil', trades: 'Masonry', model: 'labour_only', active: true };
const sharma = { id: newId(), name: 'Sharma Shuttering', trade: 'Carpentry', trades: 'Shuttering', model: 'labour_only', active: true };
const woItemId = newId();
const context = {
  projectId: PROJECT.id,
  date: today,
  existing: null,
  direct: [{ trade: 'Helper', headcount: 4 }],
  received: [],
  issued: [],
  issuedByContractor: [],
  openHindrances: [],
  woItems: [
    { id: woItemId, description: 'Brickwork 230 mm', uom: 'cum', normId: null, workOrderId: newId(), woNo: 'WO/26-27/00004', woTitle: 'Brickwork', contractorId: gupta.id, contractorName: gupta.name },
  ],
  previous: {
    date: '2026-12-21',
    crews: [
      { contractorId: gupta.id, trade: 'Mason', headcount: 6 },
      { contractorId: gupta.id, trade: 'Helper', headcount: 8 },
      { contractorId: sharma.id, trade: 'Carpenter', headcount: 3 },
    ],
    machinery: 'Mixer 1, vibrator 2',
    workLines: [
      { woItemId, description: 'Brickwork 230 mm, first floor' },
      { woItemId: null, description: 'Shuttering for lintel' },
    ],
  },
};

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json({ ...user('supervisor'), projectIds: [PROJECT.id] })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key))),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get(`/api/projects/${PROJECT.id}/dpr-context/:date`, () => HttpResponse.json(context)),
    http.get('/api/contractors', () => HttpResponse.json([gupta, sharma])),
    http.get('/api/norms', () => HttpResponse.json([])),
  );
});

describe('Start from the last report', () => {
  it('copies crews and work, not photos or quantities', async () => {
    renderApp(`/dpr/new?projectId=${PROJECT.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Start from 21 Dec report' }));

    const trades = screen.getAllByLabelText('Trade') as HTMLInputElement[];
    expect(trades.map((t) => t.value)).toEqual(['Mason', 'Helper', 'Carpenter']);
    expect((screen.getAllByLabelText(/^Crew \d headcount number$/) as HTMLInputElement[]).map((i) => i.value)).toEqual(['6', '8', '3']);
    expect((screen.getAllByLabelText('What was done') as HTMLInputElement[]).map((i) => i.value)).toEqual(['Brickwork 230 mm, first floor', 'Shuttering for lintel']);
    expect((screen.getAllByLabelText('Quantity') as HTMLInputElement[]).map((i) => i.value)).toEqual(['', '']);
    // The work-order line brings its contractor and unit back.
    expect((screen.getAllByLabelText('Work-order line (optional)') as HTMLSelectElement[]).map((s) => s.value)).toEqual([woItemId, '']);
    expect((screen.getAllByLabelText('Unit') as HTMLInputElement[])[0]!.value).toBe('cum');
    expect((screen.getByLabelText('Machinery and tools') as HTMLTextAreaElement).value).toBe('Mixer 1, vibrator 2');
    // Weather, blockers and photos are never copied.
    expect(screen.getByRole('radio', { name: /Clear/ }).getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByLabelText('What happened')).toBeNull();
    expect(screen.queryAllByRole('img', { name: /^Photo \d/ })).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /Start from/ })).toBeNull();

    // The photo is still needed to submit.
    await userEvent.type(screen.getAllByLabelText('Quantity')[0]!, '4.5');
    await userEvent.click(screen.getByRole('button', { name: /^Submit/ }));
    expect(await screen.findByText(/Take a photo before submitting/)).toBeTruthy();
  });

  it('button hidden once the report has content', async () => {
    renderApp(`/dpr/new?projectId=${PROJECT.id}`);
    expect(await screen.findByRole('button', { name: 'Start from 21 Dec report' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Add a blocker' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Start from/ })).toBeNull());
  });
});
