import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GST_PORTAL_SEARCH_URL } from '@aghora/shared';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { expectEachMessageOnce } from '../../test-utils';
import { PartyForm } from './PartyForm';
import type { Party } from './types';

/** Pass 9, 1.8: PAN agrees with the GSTIN; a GSTIN whose check character does not fit only warns. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});
const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

const vendor = (over: Partial<Party> = {}): Party => ({
  id: 'p1', type: 'vendor', name: 'Fictional Kiln Co', gstin: '23ABCDE1234F1Z8', pan: 'ABCDE1234F', stateCode: '23', phone: null, address: null, bank: null, trade: null,
  dailyRatePaise: null, profitShareBps: null, active: true, ...over,
});

describe('GSTIN on the party form', () => {
  it('a PAN that is not the one in the GSTIN is refused', async () => {
    let posted = false;
    server.use(http.post('/api/parties', () => ((posted = true), HttpResponse.json({}, { status: 201 }))));
    const { container } = wrap(<PartyForm type="vendor" onDone={() => {}} />);
    await userEvent.type(screen.getByLabelText('Name'), 'Fictional Kiln Co');
    await userEvent.type(screen.getByLabelText('GSTIN'), '23ABCDE1234F1Z8');
    await userEvent.type(screen.getByLabelText('PAN'), 'ABCDE1234G');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('The PAN in this GSTIN is ABCDE1234F. Correct the PAN or the GSTIN.')).toBeTruthy();
    expect(posted).toBe(false);
    expectEachMessageOnce(container);
  });

  it('a check character that does not fit warns, links the portal and still saves', async () => {
    let body: Record<string, unknown> = {};
    server.use(
      http.post('/api/parties', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ ...vendor(), gstin: '23ABCDE1234F1Z5', warnings: ['GSTIN_CHECK_CHARACTER'] }, { status: 201 });
      }),
    );
    const { container } = wrap(<PartyForm type="vendor" onDone={() => {}} />);
    await userEvent.type(screen.getByLabelText('Name'), 'Fictional Kiln Co');
    await userEvent.type(screen.getByLabelText('GSTIN'), '23abcde1234f1z5');
    const warning = await screen.findByRole('status', { name: 'GSTIN check' });
    expect(warning.textContent).toContain('Check this GSTIN on the GST portal');
    expect(screen.getByRole('link', { name: 'GST portal taxpayer search' }).getAttribute('href')).toBe(GST_PORTAL_SEARCH_URL);
    expectEachMessageOnce(container);
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(body).toMatchObject({ gstin: '23ABCDE1234F1Z5', pan: 'ABCDE1234F' }));
  });

  it('records that the GSTIN was checked active on the portal', async () => {
    let checks = 0;
    server.use(
      http.post('/api/parties/p1/gstin-checked', () => {
        checks += 1;
        return HttpResponse.json({ ...vendor(), gstinCheckedOn: '2026-12-22', gstinCheckedBy: 'u1', warnings: [] });
      }),
    );
    wrap(<PartyForm type="vendor" party={vendor()} onDone={() => {}} />);
    expect(screen.getByText('Not checked on the GST portal yet')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Checked active today' }));
    await waitFor(() => expect(checks).toBe(1));
    expect(await screen.findByText('Checked active on 22 Dec 2026')).toBeTruthy();
  });
});
