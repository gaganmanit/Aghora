import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 10, 1.3: the GST credit on the portal when the books start. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

describe('GST opening credit in Settings', () => {
  it('saves the month and the amounts by its own button', async () => {
    let put: unknown;
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('owner'))),
      http.get('/api/settings', () => HttpResponse.json([...SETTINGS, { key: 'gst.itc_opening', value: null }])),
      http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
      http.put('/api/settings/gst.itc_opening', async ({ request }) => {
        put = await request.json();
        return HttpResponse.json({ key: 'gst.itc_opening', value: (put as { value: unknown }).value });
      }),
    );
    const { container } = renderApp('/settings');
    const card = await screen.findByRole('region', { name: 'GST credit when the books start' });
    await userEvent.type(within(card).getByLabelText('Month'), '2026-11');
    await userEvent.type(within(card).getByLabelText('Opening CGST'), '5000');
    await userEvent.type(within(card).getByLabelText('Opening SGST'), '5000');
    await userEvent.click(within(card).getByRole('button', { name: 'Save opening credit' }));
    await waitFor(() => expect(put).toEqual({ value: { month: '2026-11', cgstPaise: 500_000, sgstPaise: 500_000, igstPaise: 0 } }));
    expect(await within(card).findByRole('status')).toBeTruthy();
    expectEachMessageOnce(container);
  });
});
