import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp, renderWithQuery } from '../../test-utils';
import { Pass11Group4Settings } from './Pass11Group4Settings';
import type { BackupStatusBody } from './BackupStatus';

/** Pass 11, 4.8 (research D3): the owner sees whether the data is backed up, in Settings. */
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

const body = (over: Partial<BackupStatusBody>): BackupStatusBody => ({
  state: 'ok', label: 'Backed up and copied off the server', finishedAt: '2026-12-24T20:31:00.000Z', sizeBytes: 512_000, offsite: 'copied', step: null, ageHours: 10, restoreDrillOn: null, ...over,
});

function handlers(role: 'owner' | 'manager', status: BackupStatusBody, seen: { status: number; drill?: unknown }) {
  server.use(
    http.get('/api/me', () => HttpResponse.json(user(role))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/admin/backup-status', () => {
      seen.status += 1;
      return HttpResponse.json(status);
    }),
    http.put('/api/settings/backup.restore_drill_on', async ({ request }) => {
      seen.drill = await request.json();
      return HttpResponse.json({ key: 'backup.restore_drill_on', value: (seen.drill as { value: unknown }).value });
    }),
  );
}

describe('Backup status in Settings', () => {
  it.each([
    ['failed', 'Failed', 'Last backup failed while copying the database'],
    ['local_only', 'On this server only', 'On this server only: the copy off the server was not made'],
    ['stale', 'Old', 'No backup for 40 hours'],
    ['not_reported', 'Not reported', 'Not reported: no backup has said how it went yet'],
    ['ok', 'Good', 'Backed up and copied off the server'],
  ] as const)('%s reads plainly, once', async (state, word, label) => {
    handlers('owner', body({ state, label }), { status: 0 });
    renderApp('/settings');
    const card = within(await screen.findByRole('region', { name: 'Backup' }));
    expect(await card.findByText(word)).toBeTruthy();
    expect(card.getByText(label)).toBeTruthy();
    expectEachMessageOnce(document.body);
  });

  it('the owner records the restore drill day', async () => {
    const seen: { status: number; drill?: unknown } = { status: 0 };
    handlers('owner', body({}), seen);
    renderApp('/settings');
    const card = within(await screen.findByRole('region', { name: 'Backup' }));
    const input = await card.findByLabelText('Last restore drill');
    await userEvent.type(input, '2026-12-20');
    await userEvent.click(card.getByRole('button', { name: 'Save drill date' }));
    await waitFor(() => expect(seen.drill).toEqual({ value: '2026-12-20' }));
    expect(screen.getByRole('region', { name: 'Your own copy' })).toBeTruthy();
  });

  it('a manager sees no backup card and never asks for it', async () => {
    const seen = { status: 0 };
    handlers('manager', body({}), seen);
    const { container } = renderWithQuery(<Pass11Group4Settings />);
    await new Promise((r) => setTimeout(r, 50));
    expect(container.textContent).toBe('');
    expect(seen.status).toBe(0);
  });
});
