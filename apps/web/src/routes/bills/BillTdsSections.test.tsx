import { TDS_2025_NOTE } from '@aghora/shared';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, PARTIES, PROJECT, SETTINGS } from '../../test-fixtures';
import { renderWithQuery } from '../../test-utils';
import { BillForm } from './BillForm';

const ALL_SECTIONS = { '194C-IND': 100, '194C-OTH': 200, '194J-PROF': 1000, '194J-TECH': 200, '194I-PM': 200, '194I-LB': 1000 };
const settings = SETTINGS.map((s) => (s.key === 'tds.sections' ? { ...s, value: ALL_SECTIONS } : s));

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/purchase-orders', () => HttpResponse.json([])),
    http.get('/api/purchase-bills/open-grns', () => HttpResponse.json([])),
    http.get('/api/settings', () => HttpResponse.json(settings)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(settings.find((s) => s.key === params.key))),
  );
});

describe('TDS sections on a bill', () => {
  it('names each section in words and asks the CA to confirm the 194J and 194I rates', async () => {
    renderWithQuery(<BillForm onSaved={() => {}} />);
    const select = (await screen.findByLabelText('TDS section')) as HTMLSelectElement;
    await screen.findByRole('option', { name: /194J professional fees 10%/ });
    expect(screen.getByRole('option', { name: /194I machinery or equipment hire 2%/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: /194I land or building rent 10%/ })).toBeTruthy();
    expect(screen.queryByText('CA to confirm rate')).toBeNull();
    expect(screen.queryByText(TDS_2025_NOTE)).toBeNull();

    await userEvent.selectOptions(select, '194J-PROF');
    expect(screen.getByText('CA to confirm rate')).toBeTruthy();

    await userEvent.selectOptions(select, '194C-OTH');
    expect(screen.queryByText('CA to confirm rate')).toBeNull();
    // Pass 8 ruling: every TDS section shown carries the 2025 Act note.
    expect(screen.getByText(TDS_2025_NOTE)).toBeTruthy();
  });
});
