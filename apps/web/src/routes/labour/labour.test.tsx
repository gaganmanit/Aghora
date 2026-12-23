import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { focusManager } from '@tanstack/react-query';
import { CONFLICT_MESSAGES } from '@aghora/shared';
import { setTokens } from '../../api';
import { newId, PARTIES, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { formatDate } from '../../components/ui';
import { todayIst } from '../../workflow';
import { renderApp } from '../../test-utils';
import type { WageSheetDetail } from './types';

const today = todayIst();
const ramesh = { ...PARTIES.labour, trade: 'Mason', dailyRatePaise: 80000 };
const suresh = { ...PARTIES.labour, id: newId(), name: 'Suresh', trade: 'Helper', dailyRatePaise: 60000 };
const mahesh = { ...PARTIES.labour, id: newId(), name: 'Mahesh', trade: 'Carpenter', dailyRatePaise: 70000 };

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function asUser(role: Parameters<typeof user>[0]) {
  const me = user(role);
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key))),
  );
  return me;
}

const slab = {
  id: newId(),
  projectId: PROJECT.id,
  code: 'A-SLAB2',
  name: 'Block A slab shuttering',
  active: true,
  createdAt: '2026-12-01T05:00:00Z',
  labourDays: '12.5',
  lastWorked: today,
};
const plaster = {
  id: newId(),
  projectId: PROJECT.id,
  code: null,
  name: 'Internal plaster',
  active: true,
  createdAt: '2026-12-01T05:00:00Z',
  labourDays: '0.0',
  lastWorked: null,
};

/** Ramesh and Suresh are free; Mahesh's attendance today is already on a wage sheet. */
function labourHandlers(puts: unknown[], tasks: unknown[] = []) {
  server.use(
    http.get(`/api/projects/${PROJECT.id}/tasks`, () => HttpResponse.json(tasks)),
    http.get(`/api/projects/${PROJECT.id}/attendance/:date/day`, () => HttpResponse.json({ day: null })),
    http.get('/api/parties', () => HttpResponse.json([ramesh, suresh, mahesh])),
    http.get(`/api/projects/${PROJECT.id}/attendance`, () =>
      HttpResponse.json({
        projectId: PROJECT.id,
        from: today,
        to: today,
        labourers: [
          { partyId: mahesh.id, name: mahesh.name, days: { [today]: { status: 'P', otHours: '0.0', outsideGeofence: false, locked: true } } },
        ],
      }),
    ),
    http.put(`/api/projects/${PROJECT.id}/attendance/${today}`, async ({ request }) => {
      puts.push(await request.json());
      return HttpResponse.json({ projectId: PROJECT.id, date: today, entries: [], outsideGeofence: [], distanceM: null });
    }),
  );
}

beforeEach(() => {
  server.use(
    http.get('/api/projects/:project/tasks', () => HttpResponse.json([])),
    http.get('/api/projects/:project/attendance/:date/day', () => HttpResponse.json({ day: null })),
  );
  localStorage.clear();
  sessionStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

describe('Attendance', () => {
  it('keeps the day, site and marks fixed until a slow save has finished', async () => {
    asUser('supervisor');
    labourHandlers([], [slab]);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.put(`/api/projects/${PROJECT.id}/attendance/${today}`, async () => {
        await gate;
        return HttpResponse.json({ projectId: PROJECT.id, date: today, entries: [], outsideGeofence: [], distanceM: null });
      }),
    );
    renderApp('/labour');
    await userEvent.click(await screen.findByRole('button', { name: 'Ramesh present' }));
    await userEvent.click(screen.getByRole('button', { name: /Save attendance/ }));
    try {
      await screen.findByRole('button', { name: 'Saving…' });
      expect((screen.getByRole('combobox', { name: 'Project' }) as HTMLSelectElement).disabled).toBe(true);
      expect((screen.getByLabelText('Date') as HTMLInputElement).disabled).toBe(true);
      for (const name of ['Previous day', 'Next day', 'Mark all present', 'Ramesh absent', 'Ramesh more overtime', 'Ramesh less overtime']) {
        expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
      }
      expect((screen.getByRole('combobox', { name: 'Ramesh task' }) as HTMLSelectElement).disabled).toBe(true);
      expect((screen.getByRole('combobox', { name: 'Book everyone marked to a task' }) as HTMLSelectElement).disabled).toBe(true);
      await userEvent.click(screen.getByRole('button', { name: 'Ramesh absent' }));
      expect(screen.getByRole('button', { name: 'Ramesh present' }).getAttribute('aria-pressed')).toBe('true');
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
      try {
        await userEvent.click(screen.getByRole('link', { name: 'Tasks' }));
        expect(confirm).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'Saving…' })).toBeTruthy();
      } finally {
        confirm.mockRestore();
      }
    } finally {
      release();
    }
    await waitFor(() => expect((screen.getByRole('button', { name: 'Ramesh present' }) as HTMLButtonElement).disabled).toBe(false));
  });

  it('keeps unsaved attendance when navigation is cancelled and lets the supervisor discard it', async () => {
    asUser('supervisor');
    labourHandlers([]);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      renderApp('/labour');
      await userEvent.click(await screen.findByRole('button', { name: 'Ramesh present' }));
      await userEvent.click(screen.getByRole('link', { name: 'Tasks' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Ramesh present' }).getAttribute('aria-pressed')).toBe('true'));
      expect(screen.getByRole('button', { name: 'Save attendance (1)' })).toBeTruthy();

      confirm.mockReturnValue(true);
      await userEvent.click(screen.getByRole('link', { name: 'Tasks' }));
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Ramesh present' })).toBeNull());
      await userEvent.click(await screen.findByRole('link', { name: 'Attendance' }));
      expect((await screen.findByRole('button', { name: 'Ramesh present' })).getAttribute('aria-pressed')).toBe('false');
    } finally {
      confirm.mockRestore();
    }
  });

  it('Mark all present sets every free row to P and Save sends them, leaving the locked row out', async () => {
    asUser('supervisor');
    const puts: unknown[] = [];
    labourHandlers(puts);
    renderApp('/labour');

    await userEvent.click(await screen.findByRole('button', { name: 'Mark all present' }));
    expect(screen.getByRole('button', { name: 'Ramesh present' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Suresh present' }).getAttribute('aria-pressed')).toBe('true');

    await userEvent.click(screen.getByRole('button', { name: /Save attendance/ }));
    await waitFor(() => expect(puts).toHaveLength(1));
    const body = puts[0] as { entries: { partyId: string; status: string; otHours: string }[] };
    expect(body.entries.sort((a, b) => a.partyId.localeCompare(b.partyId))).toEqual(
      [
        { partyId: ramesh.id, status: 'P', otHours: '0.0', taskId: null, expected: null },
        { partyId: suresh.id, status: 'P', otHours: '0.0', taskId: null, expected: null },
      ].sort((a, b) => a.partyId.localeCompare(b.partyId)),
    );
    expect(await screen.findByText(`Attendance saved for ${formatDate(today)}.`)).toBeTruthy();
  });

  it('disables a row held by a wage sheet', async () => {
    asUser('supervisor');
    labourHandlers([]);
    renderApp('/labour');
    await screen.findByText('Mahesh');
    for (const w of ['present', 'half day', 'absent']) {
      await waitFor(() => expect((screen.getByRole('button', { name: `Mahesh ${w}` }) as HTMLButtonElement).disabled).toBe(true));
    }
    expect(screen.getByText(/On wage sheet/)).toBeTruthy();
  });

  it('steps overtime in half hours and zeroes it for an absent day', async () => {
    asUser('supervisor');
    const puts: unknown[] = [];
    labourHandlers(puts);
    renderApp('/labour');
    await userEvent.click(await screen.findByRole('button', { name: 'Ramesh present' }));
    await userEvent.click(screen.getByRole('button', { name: 'Ramesh more overtime' }));
    await userEvent.click(screen.getByRole('button', { name: 'Ramesh more overtime' }));
    await userEvent.click(screen.getByRole('button', { name: 'Ramesh more overtime' }));
    expect(screen.getByLabelText('Ramesh overtime hours').textContent).toBe('OT 1.5 h');
    await userEvent.click(screen.getByRole('button', { name: 'Suresh present' }));
    await userEvent.click(screen.getByRole('button', { name: 'Suresh absent' }));
    await userEvent.click(screen.getByRole('button', { name: /Save attendance/ }));
    await waitFor(() => expect(puts).toHaveLength(1));
    const entries = (puts[0] as { entries: { partyId: string; status: string; otHours: string }[] }).entries;
    expect(entries.find((e) => e.partyId === ramesh.id)).toEqual({ partyId: ramesh.id, status: 'P', otHours: '1.5', taskId: null, expected: null });
    expect(entries.find((e) => e.partyId === suresh.id)).toEqual({ partyId: suresh.id, status: 'A', otHours: '0.0', taskId: null, expected: null });
  });

  it('books a day to a site task, one by one or everyone marked at once', async () => {
    asUser('supervisor');
    const puts: unknown[] = [];
    labourHandlers(puts, [slab, plaster]);
    renderApp('/labour');
    await userEvent.click(await screen.findByRole('button', { name: 'Ramesh present' }));
    await userEvent.click(screen.getByRole('button', { name: 'Suresh half day' }));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Book everyone marked to a task' }), slab.id);
    // Mahesh's day is on a wage sheet: its task cannot change.
    expect((screen.getByRole('combobox', { name: 'Mahesh task' }) as HTMLSelectElement).disabled).toBe(true);
    // An absent day carries no task.
    await userEvent.click(screen.getByRole('button', { name: 'Suresh absent' }));
    expect(screen.queryByRole('combobox', { name: 'Suresh task' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Suresh half day' }));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Suresh task' }), plaster.id);
    await userEvent.click(screen.getByRole('button', { name: /Save attendance/ }));
    await waitFor(() => expect(puts).toHaveLength(1));
    const entries = (puts[0] as { entries: { partyId: string; taskId: string | null }[] }).entries;
    expect(entries.find((e) => e.partyId === ramesh.id)?.taskId).toBe(slab.id);
    expect(entries.find((e) => e.partyId === suresh.id)?.taskId).toBe(plaster.id);
  });

  it('offers the group photo of the day to whoever marks attendance', async () => {
    const me = asUser('supervisor');
    me.projectIds = [PROJECT.id];
    labourHandlers([]);
    renderApp('/labour');
    expect(await screen.findByText('Take the group photo')).toBeTruthy();
  });

  it('shows a supervisor no rupee amounts or office tabs', async () => {
    asUser('supervisor');
    labourHandlers([]);
    const { container } = renderApp('/labour');
    await screen.findByText('Suresh');
    expect(container.textContent).not.toContain('₹');
    expect(screen.queryByRole('link', { name: 'Wage sheets' })).toBeNull();
  });

  it('is read-only for an accountant: no toggles, no Mark all, no Save', async () => {
    asUser('accountant');
    labourHandlers([]);
    renderApp('/labour');
    await screen.findByText('Ramesh');
    await screen.findByText(/On wage sheet/);
    expect(screen.queryByRole('button', { name: 'Mark all present' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ramesh present' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Save attendance/ })).toBeNull();
    expect(screen.getByLabelText('Mahesh attendance').textContent).toBe('present');
  });

  it('disables Mark all present and the row toggles until the grid has loaded', async () => {
    asUser('manager');
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    server.use(
      http.get('/api/parties', () => HttpResponse.json([ramesh])),
      http.get(`/api/projects/${PROJECT.id}/attendance`, async () => {
        await gate;
        return HttpResponse.json({ projectId: PROJECT.id, from: today, to: today, labourers: [] });
      }),
    );
    renderApp('/labour');
    const markAll = (await screen.findByRole('button', { name: 'Mark all present' })) as HTMLButtonElement;
    const present = (await screen.findByRole('button', { name: 'Ramesh present' })) as HTMLButtonElement;
    expect(markAll.disabled).toBe(true);
    expect(present.disabled).toBe(true);
    release();
    await waitFor(() => expect(markAll.disabled).toBe(false));
    expect(present.disabled).toBe(false);
  });

  it('refreshes the grid when a save fails so rows locked meanwhile show as locked', async () => {
    asUser('manager');
    let gets = 0;
    server.use(
      http.get('/api/parties', () => HttpResponse.json([ramesh])),
      http.get(`/api/projects/${PROJECT.id}/attendance`, () => {
        gets += 1;
        return HttpResponse.json({
          projectId: PROJECT.id,
          from: today,
          to: today,
          labourers:
            gets > 1
              ? [{ partyId: ramesh.id, name: ramesh.name, days: { [today]: { status: 'P', otHours: '0.0', outsideGeofence: false, locked: true } } }]
              : [],
        });
      }),
      http.put(`/api/projects/${PROJECT.id}/attendance/${today}`, () =>
        HttpResponse.json({ code: 'LOCKED', message: 'Attendance is on a wage sheet' }, { status: 409 }),
      ),
    );
    renderApp('/labour');
    await userEvent.click(await screen.findByRole('button', { name: 'Ramesh present' }));
    await userEvent.click(screen.getByRole('button', { name: /Save attendance/ }));
    expect(await screen.findByText('Attendance is on a wage sheet')).toBeTruthy();
    expect(await screen.findByText(/On wage sheet/)).toBeTruthy();
    expect(gets).toBe(2);
  });

  function withConcurrentSave(locked: boolean) {
    asUser('supervisor');
    labourHandlers([], [slab, plaster]);
    const calls: { entries: unknown[] }[] = [];
    const before = { status: 'P', otHours: '0.5', taskId: slab.id };
    const after = { status: 'H', otHours: '1.0', taskId: plaster.id };
    server.use(
      http.get('/api/parties', () => HttpResponse.json([ramesh, suresh])),
      http.get(`/api/projects/${PROJECT.id}/attendance`, () =>
        HttpResponse.json({
          projectId: PROJECT.id,
          from: today,
          to: today,
          labourers: [
            {
              partyId: ramesh.id,
              name: ramesh.name,
              days: {
                [today]: { ...(calls.length ? after : before), outsideGeofence: false, locked: locked && calls.length > 0 },
              },
            },
          ],
        }),
      ),
      http.put(`/api/projects/${PROJECT.id}/attendance/${today}`, async ({ request }) => {
        calls.push((await request.json()) as { entries: unknown[] });
        if (calls.length === 1)
          return HttpResponse.json(
            {
              code: locked ? 'ATTENDANCE_LOCKED' : 'ATTENDANCE_CHANGED',
              message: locked ? 'Attendance is on a wage sheet' : 'Someone changed this attendance',
            },
            { status: 409 },
          );
        return HttpResponse.json({ projectId: PROJECT.id, date: today, entries: calls.at(-1)!.entries, outsideGeofence: [], distanceM: null });
      }),
    );
    return { calls, before, after };
  }

  it('uses the actual wage sheet values and retains the rejected edit while saving only unlocked work', async () => {
    const { calls, before } = withConcurrentSave(true);
    const u = userEvent.setup();
    renderApp('/labour');
    const present = await screen.findByRole('button', { name: 'Ramesh present' });
    await waitFor(() => expect(present.getAttribute('aria-pressed')).toBe('true'));
    await u.click(screen.getByRole('button', { name: 'Ramesh more overtime' }));
    await u.click(screen.getByRole('button', { name: 'Suresh present' }));
    await u.click(screen.getByRole('button', { name: 'Save attendance (2)' }));
    await screen.findByText('On wage sheet');
    expect(screen.getByRole('button', { name: 'Ramesh half day' }).getAttribute('aria-pressed')).toBe('true');
    expect((screen.getByRole('combobox', { name: 'Ramesh task' }) as HTMLSelectElement).value).toBe(plaster.id);
    expect(calls[0]!.entries[0]).toMatchObject({ partyId: ramesh.id, expected: before });
    const panel = screen.getByRole('region', { name: 'Ramesh attendance review' });
    expect(panel.textContent).toContain('Present · OT 1.0 h · Block A slab shuttering');
    expect(panel.textContent).toContain('Half day · OT 1.0 h · Internal plaster');
    expect(panel.textContent).not.toContain('₹');
    expect(screen.queryByRole('button', { name: 'Use my edit' })).toBeNull();
    await u.click(screen.getByRole('button', { name: 'Save attendance (1)' }));
    await screen.findByText(/Attendance saved for/);
    expect(calls[1]!.entries).toEqual([{ partyId: suresh.id, status: 'P', otHours: '0.0', taskId: null, expected: null }]);
    expect(screen.getByRole('region', { name: 'Ramesh attendance review' })).toBeTruthy();
    const retry = screen.getByRole('button', { name: 'Save attendance' }) as HTMLButtonElement;
    expect(retry.disabled).toBe(true);
    await u.click(retry);
    expect(calls).toHaveLength(2);
    await u.click(screen.getByRole('button', { name: 'Keep saved' }));
    expect(screen.queryByRole('region', { name: 'Ramesh attendance review' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Ramesh half day' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('requires review of another editor’s newer mark and uses that value as the next save condition', async () => {
    const { calls, after } = withConcurrentSave(false);
    const u = userEvent.setup();
    renderApp('/labour');
    const present = await screen.findByRole('button', { name: 'Ramesh present' });
    await waitFor(() => expect(present.getAttribute('aria-pressed')).toBe('true'));
    await u.click(screen.getByRole('button', { name: 'Ramesh absent' }));
    await u.click(screen.getByRole('button', { name: 'Save attendance (1)' }));
    // Said once, above the review card; the server's own wording is not repeated in a banner.
    await screen.findByText(CONFLICT_MESSAGES.ATTENDANCE_CHANGED);
    expect(screen.queryByText('Someone changed this attendance')).toBeNull();
    expect((screen.getByRole('button', { name: /Save attendance/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByLabelText('Ramesh overtime hours').textContent).toBe('OT 1.0 h');
    expect((present as HTMLButtonElement).disabled).toBe(true);
    await u.click(screen.getByRole('button', { name: 'Mark all present' }));
    expect(screen.getByRole('region', { name: 'Ramesh attendance review' }).textContent).toContain('Absent · OT 0.0 h');
    await u.click(screen.getByRole('button', { name: 'Use my edit' }));
    expect(calls).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Ramesh absent' }).getAttribute('aria-pressed')).toBe('true');
    await u.click(screen.getByRole('button', { name: 'Save attendance (2)' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]!.entries[0]).toEqual({ partyId: ramesh.id, status: 'A', otHours: '0.0', taskId: null, expected: after });
  });

  it('recovers a tab draft after reload, scoped to the same user, project and day, without a background write', async () => {
    const me = asUser('supervisor');
    const puts: unknown[] = [];
    labourHandlers(puts, [slab]);
    const u = userEvent.setup();
    const first = renderApp('/labour');
    await u.click(await screen.findByRole('button', { name: 'Ramesh half day' }));
    await u.click(screen.getByRole('button', { name: 'Ramesh more overtime' }));
    await u.selectOptions(screen.getByRole('combobox', { name: 'Ramesh task' }), slab.id);
    first.unmount();
    asUser('supervisor');
    const other = renderApp('/labour');
    await screen.findByText('On wage sheet');
    expect(screen.getByRole('button', { name: 'Ramesh half day' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByText('Unsaved attendance restored')).toBeNull();
    other.unmount();
    server.use(http.get('/api/me', () => HttpResponse.json(me)));
    const second = renderApp('/labour');
    await screen.findByText('Unsaved attendance restored');
    expect(screen.getByRole('button', { name: 'Ramesh half day' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByLabelText('Ramesh overtime hours').textContent).toBe('OT 0.5 h');
    expect(((await screen.findByRole('combobox', { name: 'Ramesh task' })) as HTMLSelectElement).value).toBe(slab.id);
    expect(puts).toEqual([]);
    await u.click(screen.getByRole('button', { name: 'Save attendance (1)' }));
    await screen.findByText(/Attendance saved for/);
    second.unmount();
    renderApp('/labour');
    await screen.findByText('On wage sheet');
    expect(screen.queryByText('Unsaved attendance restored')).toBeNull();
    expect(puts).toHaveLength(1);
  });

  it('blocks marking against a failed load and offers a retry without changing projects', async () => {
    asUser('manager');
    labourHandlers([]);
    server.use(
      http.get(
        `/api/projects/${PROJECT.id}/attendance`,
        () => HttpResponse.json({ code: 'OFFLINE', message: 'Attendance unavailable' }, { status: 503 }),
        { once: true },
      ),
    );
    renderApp('/labour');
    await screen.findByText('Attendance unavailable');
    const button = screen.getByRole('button', { name: 'Ramesh present' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Mark all present' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Retry attendance' }));
    await screen.findByText('On wage sheet');
    expect(button.disabled).toBe(false);
  });

  it('refuses to upload under a different account if another tab signs in during the GPS wait', async () => {
    asUser('supervisor');
    const puts: unknown[] = [];
    labourHandlers(puts);
    const previous = Object.getOwnPropertyDescriptor(navigator, 'geolocation');
    let release!: () => void;
    const getCurrentPosition = vi.fn((_success: PositionCallback, fail: PositionErrorCallback) => {
      release = () => fail({ code: 1 } as GeolocationPositionError);
    });
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition } });
    try {
      const u = userEvent.setup();
      renderApp('/labour');
      await u.click(await screen.findByRole('button', { name: 'Ramesh present' }));
      await u.click(screen.getByRole('button', { name: 'Save attendance (1)' }));
      await waitFor(() => expect(getCurrentPosition).toHaveBeenCalled());
      asUser('manager');
      setTokens({ accessToken: 'next-user', refreshToken: 'next-refresh' });
      release();
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Saving…' })).toBeNull());
      expect(puts).toEqual([]);
      expect(screen.getByText(/attendance sheet was opened by a different login/)).toBeTruthy();
      expect((screen.getByRole('button', { name: 'Save attendance (1)' }) as HTMLButtonElement).disabled).toBe(true);
    } finally {
      if (previous) Object.defineProperty(navigator, 'geolocation', previous);
      else Reflect.deleteProperty(navigator, 'geolocation');
    }
  });

  it('includes the initiating operator on the wire and keeps the draft reviewable when tab storage is unavailable', async () => {
    const me = asUser('supervisor');
    const puts: unknown[] = [];
    labourHandlers(puts);
    const original = Storage.prototype.setItem;
    const write = vi.spyOn(Storage.prototype, 'setItem');
    write.mockImplementation(function (this: Storage, key: string, value: string) {
      if (key.startsWith('aghora.attendance.v1.')) throw new Error('Storage full');
      return original.call(this, key, value);
    });
    try {
      const u = userEvent.setup();
      renderApp('/labour');
      await u.click(await screen.findByRole('button', { name: 'Ramesh present' }));
      expect(await screen.findByText(/Keep this page open until you save/)).toBeTruthy();
      await u.click(screen.getByRole('button', { name: 'Save attendance (1)' }));
      await screen.findByText(/Attendance saved for/);
      expect(puts[0]).toMatchObject({ expectedOperatorId: me.id });
    } finally {
      write.mockRestore();
    }
  });

  it('offers only the edits from the current project and day after an interrupted save, with an explicit discard option', async () => {
    asUser('supervisor');
    const puts: unknown[] = [];
    labourHandlers(puts);
    const u = userEvent.setup();
    const other = { ...PROJECT, id: newId(), name: 'Second site', code: 'P-2' };
    server.use(
      http.get('/api/projects', () => HttpResponse.json([PROJECT, other])),
      http.get(`/api/projects/${other.id}/tasks`, () => HttpResponse.json([])),
      http.get(`/api/projects/${other.id}/attendance/:day/day`, () => HttpResponse.json({ day: null })),
      http.get(`/api/projects/${other.id}/attendance`, () => HttpResponse.json({ projectId: other.id, from: today, to: today, labourers: [] })),
      http.put(`/api/projects/${PROJECT.id}/attendance/${today}`, () => HttpResponse.error()),
    );
    const initial = renderApp('/labour');
    await u.click(await screen.findByRole('button', { name: 'Ramesh present' }));
    await u.click(screen.getByRole('button', { name: 'Save attendance (1)' }));
    await screen.findByRole('alert');
    initial.unmount();
    localStorage.setItem('aghora.attendance.project', other.id);
    const next = renderApp('/labour');
    await screen.findByRole('button', { name: 'Ramesh present' });
    expect(screen.queryByText('Unsaved attendance restored')).toBeNull();
    await u.click(screen.getByRole('button', { name: 'Previous day' }));
    await u.selectOptions(screen.getByRole('combobox', { name: 'Project' }), PROJECT.id);
    await screen.findByRole('button', { name: 'Ramesh present' });
    expect(screen.queryByText('Unsaved attendance restored')).toBeNull();
    await u.click(screen.getByRole('button', { name: 'Go to today' }));
    await screen.findByText('Unsaved attendance restored');
    expect(await screen.findByRole('button', { name: 'Review Ramesh’s edit' })).toBeTruthy();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      await u.click(screen.getByRole('button', { name: 'Discard draft' }));
      expect(screen.getByRole('button', { name: 'Save attendance (1)' })).toBeTruthy();
      confirm.mockReturnValue(true);
      await u.click(screen.getByRole('button', { name: 'Discard draft' }));
      expect(screen.queryByText('Unsaved attendance restored')).toBeNull();
    } finally {
      confirm.mockRestore();
    }
    next.unmount();
    renderApp('/labour');
    await screen.findByText('On wage sheet');
    expect(screen.queryByText('Unsaved attendance restored')).toBeNull();
    expect(puts).toEqual([]);
  });

  it('allows a restored mark to be reassigned when its task was closed and no active tasks remain', async () => {
    asUser('supervisor');
    const puts: unknown[] = [];
    labourHandlers(puts, [slab]);
    const u = userEvent.setup();
    const first = renderApp('/labour');
    await u.click(await screen.findByRole('button', { name: 'Ramesh present' }));
    await u.selectOptions(screen.getByRole('combobox', { name: 'Ramesh task' }), slab.id);
    first.unmount();
    labourHandlers(puts, [{ ...slab, active: false }]);
    renderApp('/labour');
    await screen.findByText('Unsaved attendance restored');
    await screen.findByText('On wage sheet');
    const task = screen.getByRole('combobox', { name: 'Ramesh task' }) as HTMLSelectElement;
    expect(task.value).toBe(slab.id);
    expect(task.selectedOptions[0]?.textContent).toContain('closed');
    await u.selectOptions(task, '');
    await u.click(screen.getByRole('button', { name: 'Save attendance (1)' }));
    await screen.findByText(/Attendance saved for/);
    expect(puts[0]).toMatchObject({ entries: [{ partyId: ramesh.id, taskId: null, expected: null }] });
  });

  it('lists labourers outside the geofence after saving', async () => {
    asUser('manager');
    server.use(
      http.get('/api/parties', () => HttpResponse.json([ramesh])),
      http.get(`/api/projects/${PROJECT.id}/attendance`, () => HttpResponse.json({ projectId: PROJECT.id, from: today, to: today, labourers: [] })),
      http.put(`/api/projects/${PROJECT.id}/attendance/${today}`, () =>
        HttpResponse.json({ projectId: PROJECT.id, date: today, entries: [], outsideGeofence: [ramesh.id], distanceM: 420 }),
      ),
    );
    renderApp('/labour');
    await userEvent.click(await screen.findByRole('button', { name: 'Mark all present' }));
    await userEvent.click(screen.getByRole('button', { name: /Save attendance/ }));
    expect(await screen.findByText(/outside the site \(420 m away\)/)).toBeTruthy();
    expect(screen.getAllByText('Ramesh').length).toBeGreaterThan(1);
  });
});

describe('Wage sheets', () => {
  const sheet: WageSheetDetail = {
    id: newId(),
    projectId: PROJECT.id,
    projectCode: 'P001',
    projectName: 'Shivaji Nagar Villa',
    fromDate: '2026-12-05',
    toDate: today,
    hoursPerDay: '8',
    otMultiplier: '1.5',
    totalPaise: 480000,
    status: 'draft',
    docNo: null,
    createdBy: 'someone',
    createdByName: 'Accountant A',
    createdByRole: 'accountant',
    lines: [
      {
        lineNo: 1,
        partyId: ramesh.id,
        partyName: 'Ramesh',
        presentDays: 5,
        halfDays: 2,
        days: '6.0',
        otHours: '2.0',
        dailyRatePaise: 80000,
        otPaise: 30000,
        amountPaise: 480000,
      },
    ],
    history: [],
  };

  it('creates a sheet from project and dates, then opens its detail', async () => {
    const me = asUser('accountant');
    let posted: unknown;
    server.use(
      http.get('/api/wage-sheets', () => HttpResponse.json([])),
      http.post('/api/wage-sheets', async ({ request }) => {
        posted = await request.json();
        return HttpResponse.json({ ...sheet, createdBy: me.id }, { status: 201 });
      }),
      http.get(`/api/wage-sheets/${sheet.id}`, () => HttpResponse.json({ ...sheet, createdBy: me.id })),
    );
    renderApp('/labour/wage-sheets');
    await userEvent.click(await screen.findByRole('button', { name: 'New wage sheet' }));
    await screen.findByRole('option', { name: /P001/ });
    await userEvent.click(screen.getByRole('button', { name: 'Create wage sheet' }));
    await waitFor(() => expect(posted).toEqual({ projectId: PROJECT.id, from: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), to: today }));
    expect(await screen.findByRole('heading', { name: /Wage sheet 5 Dec 2026 to/ })).toBeTruthy();
    expect(screen.getByText('₹4,800.00', { selector: 'span' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Submit' })).toBeTruthy();
  });

  it('shows NO_ATTENDANCE from the server and stays on the form', async () => {
    asUser('accountant');
    server.use(
      http.get('/api/wage-sheets', () => HttpResponse.json([])),
      http.post('/api/wage-sheets', () =>
        HttpResponse.json({ code: 'NO_ATTENDANCE', message: 'No unbilled attendance with work in this range' }, { status: 422 }),
      ),
    );
    renderApp('/labour/wage-sheets');
    await userEvent.click(await screen.findByRole('button', { name: 'New wage sheet' }));
    await screen.findByRole('option', { name: /P001/ });
    await userEvent.click(screen.getByRole('button', { name: 'Create wage sheet' }));
    expect((await screen.findByRole('alert')).textContent).toBe('No unbilled attendance with work in this range');
  });

  it('sends a supervisor away from wage sheets', async () => {
    asUser('supervisor');
    labourHandlers([]);
    renderApp('/labour/wage-sheets');
    expect(await screen.findByRole('button', { name: 'Mark all present' })).toBeTruthy();
  });
});

describe('pending group photo navigation in the real attendance parent', () => {
  async function pendingPhoto() {
    asUser('owner'); labourHandlers([]);
    const other = { ...PROJECT, id: newId(), code: 'GPR-SECOND', name: 'Fictional second photo site' };
    let day: {id:string;projectId:string;date:string;lat:null;lng:null;note:null;open:boolean;attachments:unknown[]} | null = null;
    server.use(
      http.get('/api/projects', () => HttpResponse.json([PROJECT, other])),
      http.get('/api/projects/:id/task-costs',({params})=>HttpResponse.json({projectId:params.id,from:today,to:today,tasks:[],totalPaise:0})),
      http.get('/api/projects/:id/attendance', ({ params, request }) => { const from = new URL(request.url).searchParams.get('from'); return HttpResponse.json({ projectId: params.id, from, to: from, labourers: [] }); }),
      http.get('/api/projects/:id/attendance/:date/day', ({ params }) => HttpResponse.json({ day: params.id === PROJECT.id && params.date === today ? day : null })),
      http.post('/api/projects/:id/attendance/:date/day', () => { day = {id:newId(),projectId:PROJECT.id,date:today,lat:null,lng:null,note:null,open:true,attachments:[]}; return HttpResponse.json({day}); }),
      http.post('/api/files', () => HttpResponse.json({code:'UNAVAILABLE',message:'Synthetic group photo upload interrupted'},{status:503})),
      http.get('/api/files/requests/:id', () => HttpResponse.json({attachment:null})),
    );
    renderApp('/labour');
    const file = new File(['synthetic photo'], 'pending-original-group.png', {type:'image/png'});
    fireEvent.change(await screen.findByLabelText('Group photos'), {target:{files:[file]}});
    await waitFor(() => expect((screen.getByRole('button',{name:'Check group photos'}) as HTMLButtonElement).disabled).toBe(false));
    return other;
  }
  it.each(['date','site','route'] as const)('keeps pending group photos when the %s change is declined and permits a deliberate exit', async target => {
    const other = await pendingPhoto();
    const confirm = vi.spyOn(window,'confirm').mockReturnValue(false);
    try {
      const change = async () => {
        if(target==='date') await userEvent.click(screen.getByRole('button',{name:'Previous day'}));
        if(target==='site') await userEvent.selectOptions(screen.getByRole('combobox',{name:'Project'}),other.id);
        if(target==='route') await userEvent.click(screen.getByRole('link',{name:'Tasks'}));
      };
      await change();
      await waitFor(() => expect(confirm).toHaveBeenCalled());
      expect(screen.getByText('pending-original-group.png')).toBeTruthy();
      expect(screen.getByLabelText('Date')).toHaveProperty('value',today);
      expect(screen.getByRole('combobox',{name:'Project'})).toHaveProperty('value',PROJECT.id);
      confirm.mockReturnValue(true); await change();
      await waitFor(() => expect(screen.queryByRole('region',{name:'Group photo recovery'})).toBeNull());
      if(target==='date') expect(screen.getByLabelText('Date')).not.toHaveProperty('value',today);
      if(target==='site') expect(screen.getByRole('combobox',{name:'Project'})).toHaveProperty('value',other.id);
    } finally {confirm.mockRestore();}
  });
  it('lets the operator discard remaining group photos deliberately while staying on the same attendance day', async () => {
    await pendingPhoto(); const confirm = vi.spyOn(window,'confirm').mockReturnValue(false);
    try {
      await userEvent.click(screen.getByRole('button',{name:'Discard remaining group photos'}));
      expect(screen.getByText('pending-original-group.png')).toBeTruthy();
      confirm.mockReturnValue(true); await userEvent.click(screen.getByRole('button',{name:'Discard remaining group photos'}));
      await waitFor(() => expect(screen.queryByRole('region',{name:'Group photo recovery'})).toBeNull());
      expect(screen.getByLabelText('Date')).toHaveProperty('value',today); expect(screen.getByLabelText('Group photos')).toBeTruthy();
    } finally {confirm.mockRestore();}
  });
  it('preserves pending photo work privately while the parent hides a denied attendance grid and restores it after a successful read', async()=>{
    await pendingPhoto();let status=403;
    server.use(http.get('/api/projects/:id/attendance',({params,request})=>{
      const from=new URL(request.url).searchParams.get('from');return status===200?HttpResponse.json({projectId:params.id,from,to:from,labourers:[]}):HttpResponse.json({code:'FORBIDDEN',message:'Synthetic attendance access loss'},{status});
    }));
    await act(async()=>{focusManager.setFocused(false);focusManager.setFocused(true);});
    await screen.findByRole('button',{name:'Retry attendance'});await waitFor(()=>expect(screen.queryByText('pending-original-group.png')).toBeNull());
    status=200;await userEvent.click(screen.getByRole('button',{name:'Retry attendance'}));
    await screen.findByText('pending-original-group.png');expect(screen.getByRole('button',{name:'Check group photos'})).toBeTruthy();
  });

});
