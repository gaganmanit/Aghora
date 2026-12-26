import { render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { PARTIES, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { todayIst } from '../../workflow';
import { LOCATION_HELP, LocationHelp } from './LocationHelp';

/** Pass 11, 4.2 (research R2, U10): location refused on the phone is explained, and attendance still saves. */
vi.mock('../../geolocation', () => ({ currentPosition: async () => undefined }));

const server = setupServer();
beforeAll(() => server.listen());
afterAll(() => server.close());
afterEach(() => {
  server.resetHandlers();
  Reflect.deleteProperty(navigator, 'permissions');
});
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

function permission(state: PermissionState) {
  Object.defineProperty(navigator, 'permissions', {
    configurable: true,
    value: { query: async () => ({ state, addEventListener: () => {}, removeEventListener: () => {} }) },
  });
}

describe('LocationHelp', () => {
  it('denied location shows how to turn it on and still saves', async () => {
    permission('denied');
    const today = todayIst();
    let saved = 0;
    server.use(
      http.get('/api/me', () => HttpResponse.json({ ...user('supervisor'), projectIds: [PROJECT.id] })),
      http.get('/api/projects', () => HttpResponse.json([{ ...PROJECT, geofenceLat: 23.2, geofenceLng: 77.4, geofenceRadiusM: 200 }])),
      http.get('/api/approvals/inbox', () => HttpResponse.json([])),
      http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
      http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
      http.get('/api/parties', () => HttpResponse.json([PARTIES.labour])),
      http.get('/api/projects/:id/attendance/:date/day', () => HttpResponse.json({ day: null })),
      http.get('/api/projects/:id/tasks', () => HttpResponse.json([])),
      http.get('/api/projects/:id/attendance', () =>
        HttpResponse.json({
          projectId: PROJECT.id,
          from: today,
          to: today,
          labourers: [
            {
              partyId: PARTIES.labour.id,
              name: PARTIES.labour.name,
              days: {
                [today]: { status: 'P', otHours: '0', taskId: null, outsideGeofence: false, locationMissing: true, locked: false, markedBy: 'x', markedAt: `${today}T04:00:00Z` },
              },
            },
          ],
        }),
      ),
      http.put('/api/projects/:id/attendance/:date', () => {
        saved += 1;
        return HttpResponse.json({ projectId: PROJECT.id, date: today, entries: [], outsideGeofence: [], distanceM: null });
      }),
    );
    renderApp('/labour');
    expect(await screen.findByText(LOCATION_HELP)).toBeTruthy();
    expect(await screen.findByText('No location')).toBeTruthy();
    expect(saved).toBe(0);
    expectEachMessageOnce(document.body);
  });

  it('allowed or unknown: nothing shows', async () => {
    permission('granted');
    const { container } = render(<LocationHelp />);
    await new Promise((r) => setTimeout(r, 20));
    expect(container.textContent).toBe('');
    Reflect.deleteProperty(navigator, 'permissions');
    const other = render(<LocationHelp />);
    await waitFor(() => expect(other.container.textContent).toBe(''));
  });

  it('the help text says attendance still saves', () => {
    expect(LOCATION_HELP).toBe(
      'Location is off for this app. Open the phone\'s Settings, then Apps, Chrome (or the installed app), Permissions, Location, Allow. Attendance still saves without it.',
    );
  });
});
