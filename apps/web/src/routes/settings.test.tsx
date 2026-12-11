import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../api';
import { SETTINGS } from '../test-fixtures';
import { renderWithQuery } from '../test-utils';
import { SettingsPage } from './settings';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

describe('Settings: company address', () => {
  it('edits the company address (several lines) with the other company fields and saves it', async () => {
    const seeded = SETTINGS.map((s) => (s.key === 'company.address' ? { ...s, value: '' } : s));
    let put: unknown;
    server.use(
      http.get('/api/settings', () => HttpResponse.json(seeded)),
      http.put('/api/settings/company.address', async ({ request }) => {
        put = await request.json();
        return HttpResponse.json({ key: 'company.address', value: (put as { value: string }).value });
      }),
    );
    renderWithQuery(<SettingsPage />);
    const field = await screen.findByLabelText('Company address');
    expect(field.tagName).toBe('TEXTAREA');
    // It sits in the Company card with the other company fields.
    const company = screen.getByRole('region', { name: 'Company' });
    expect(within(company).getByLabelText('Company name')).toBeTruthy();
    expect(within(company).getByLabelText('Company address')).toBe(field);
    expect(screen.getAllByRole('heading', { level: 2 })[0]!.textContent).toBe('Company');

    await userEvent.type(field, '  Plot 7, Shivaji Nagar{enter}Bhopal 462016 ');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(put).toEqual({ value: 'Plot 7, Shivaji Nagar\nBhopal 462016' }));
    expect((await screen.findByRole('status')).textContent).toContain('Saved');
  });
});
