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
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings.slice(0, 2)).toEqual(['Company name', 'Company address']);

    await userEvent.type(field, '  Plot 7, Shivaji Nagar{enter}Bhopal 462016 ');
    const section = field.closest('section')!;
    await userEvent.click(within(section).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(put).toEqual({ value: 'Plot 7, Shivaji Nagar\nBhopal 462016' }));
    expect(await within(section).findByRole('status')).toBeTruthy();
  });
});
