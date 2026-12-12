import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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

const slab = { id: newId(), projectId: PROJECT.id, code: 'A-SLAB2', name: 'Block A slab shuttering', active: true, createdAt: '2026-12-01T05:00:00Z', labourDays: '12.5', lastWorked: today };
const plaster = { id: newId(), projectId: PROJECT.id, code: null, name: 'Internal plaster', active: true, createdAt: '2026-12-01T05:00:00Z', labourDays: '0.0', lastWorked: null };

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
        labourers: [{ partyId: mahesh.id, name: mahesh.name, days: { [today]: { status: 'P', otHours: '0.0', outsideGeofence: false, locked: true } } }],
      }),
    ),
    http.put(`/api/projects/${PROJECT.id}/attendance/${today}`, async ({ request }) => {
      puts.push(await request.json());
      return HttpResponse.json({ projectId: PROJECT.id, date: today, entries: [], outsideGeofence: [], distanceM: null });
    }),
  );
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

describe('Attendance', () => {
  it('keeps the day, site and marks fixed until a slow save has finished', async () => {
    asUser('supervisor');
    labourHandlers([], [slab]);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    server.use(http.put(`/api/projects/${PROJECT.id}/attendance/${today}`, async () => {
      await gate;
      return HttpResponse.json({ projectId: PROJECT.id, date: today, entries: [], outsideGeofence: [], distanceM: null });
    }));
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
      await userEvent.click(screen.getByRole('link', { name: 'Attendance' }));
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
        { partyId: ramesh.id, status: 'P', otHours: '0.0', taskId: null },
        { partyId: suresh.id, status: 'P', otHours: '0.0', taskId: null },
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
    expect(entries.find((e) => e.partyId === ramesh.id)).toEqual({ partyId: ramesh.id, status: 'P', otHours: '1.5', taskId: null });
    expect(entries.find((e) => e.partyId === suresh.id)).toEqual({ partyId: suresh.id, status: 'A', otHours: '0.0', taskId: null });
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
    asUser('supervisor');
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
          labourers: gets > 1 ? [{ partyId: ramesh.id, name: ramesh.name, days: { [today]: { status: 'P', otHours: '0.0', outsideGeofence: false, locked: true } } }] : [],
        });
      }),
      http.put(`/api/projects/${PROJECT.id}/attendance/${today}`, () => HttpResponse.json({ code: 'LOCKED', message: 'Attendance is on a wage sheet' }, { status: 409 })),
    );
    renderApp('/labour');
    await userEvent.click(await screen.findByRole('button', { name: 'Ramesh present' }));
    await userEvent.click(screen.getByRole('button', { name: /Save attendance/ }));
    expect(await screen.findByText('Attendance is on a wage sheet')).toBeTruthy();
    expect(await screen.findByText(/On wage sheet/)).toBeTruthy();
    expect(gets).toBe(2);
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
      { lineNo: 1, partyId: ramesh.id, partyName: 'Ramesh', presentDays: 5, halfDays: 2, days: '6.0', otHours: '2.0', dailyRatePaise: 80000, otPaise: 30000, amountPaise: 480000 },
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
      http.post('/api/wage-sheets', () => HttpResponse.json({ code: 'NO_ATTENDANCE', message: 'No unbilled attendance with work in this range' }, { status: 422 })),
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
