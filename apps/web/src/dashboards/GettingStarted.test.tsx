import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens, type SessionUser } from '../api';
import { PROJECT, user } from '../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../test-utils';
import type { GettingStartedBody, SetupStep } from './GettingStarted';
import type { DesignState } from './types';

/** Pass 11, 4.13: design 11, Getting started. */
const server = setupServer();
let me: SessionUser;
let body: GettingStartedBody;
let reads = 0;
let puts: unknown[] = [];

const step = (over: Partial<SetupStep> & Pick<SetupStep, 'id' | 'n' | 'group' | 'title' | 'who' | 'state' | 'stateText'>): SetupStep => ({
  optional: false, link: '/settings', action: 'Open Settings', askOwner: false, notNeeded: null, optionalKeys: [], caNote: null, ...over,
});
const office = (): GettingStartedBody => ({
  view: 'office',
  today: '2026-12-25',
  done: 3,
  total: 17,
  allDone: false,
  canMarkNotNeeded: true,
  limits: ['Done means the record exists, not that it is right.', 'Signed in means a sign-in happened, not that location or camera work.'],
  next: { id: 'bank_ledger', n: 4, title: 'A bank ledger', who: 'Accountant', link: '/masters', action: 'Add bank account', askOwner: false, stateText: 'To do' },
  groups: [
    {
      id: 'firm', title: 'Firm', done: 3, total: 3,
      steps: [
        step({ id: 'firm', n: 1, group: 'firm', title: 'Name, address, GSTIN', who: 'Owner', state: 'done', stateText: 'Done' }),
        step({ id: 'client_bank', n: 2, group: 'firm', title: 'Client payment bank details', who: 'Owner', state: 'done', stateText: 'Done' }),
        step({ id: 'tax_start', n: 3, group: 'firm', title: 'Tax tracking start', who: 'Owner', state: 'done', stateText: 'Done: 2026-12', caNote: 'CA to confirm' }),
      ],
    },
    {
      id: 'books', title: 'Books', done: 0, total: 2,
      steps: [
        step({ id: 'bank_ledger', n: 4, group: 'books', title: 'A bank ledger', who: 'Accountant', state: 'todo', stateText: 'To do', link: '/masters', action: 'Add bank account' }),
        step({ id: 'opening_balances', n: 5, group: 'books', title: 'Opening balances', who: 'Accountant', state: 'todo', stateText: 'To do', optional: true, link: '/opening-balances', action: 'Enter opening balances', optionalKeys: ['opening_balances'] }),
      ],
    },
    {
      id: 'safety', title: 'Safety', done: 0, total: 1,
      steps: [step({ id: 'backup', n: 17, group: 'safety', title: 'Backup good and off the server', who: 'Owner', state: 'cannot', stateText: 'Cannot check: this step could not be read. Retry.', link: '/settings#backup', action: 'See the backup' })],
    },
  ],
});
const supervisorDay = (hasSite: boolean): GettingStartedBody => ({
  view: 'supervisor',
  today: '2026-12-25',
  done: hasSite ? 2 : 1,
  total: 4,
  allDone: false,
  canMarkNotNeeded: false,
  askOffice: !hasSite,
  limits: ['Signed in means a sign-in happened, not that location or camera work.'],
  next: hasSite ? { id: 'first_attendance', n: 3, title: 'Mark attendance', who: 'Supervisor', link: '/labour', action: 'Mark attendance', askOwner: false, stateText: 'To do' } : null,
  groups: [
    {
      id: 'first_project', title: 'Your first day', done: hasSite ? 2 : 1, total: 4,
      steps: [
        step({ id: 'supervisor_signed_in', n: 1, group: 'first_project', title: 'Signed in', who: 'Supervisor', state: 'done', stateText: 'Done', link: null, action: null }),
        step({ id: 'supervisor_site', n: 2, group: 'first_project', title: 'Your site', who: 'Supervisor', state: hasSite ? 'done' : 'todo', stateText: hasSite ? 'Done' : 'To do: ask the office to add you', link: null, action: null }),
        step({ id: 'first_attendance', n: 3, group: 'first_project', title: 'Mark attendance', who: 'Supervisor', state: hasSite ? 'todo' : 'waiting', stateText: hasSite ? 'To do' : 'Waiting: your site', link: '/labour', action: 'Mark attendance' }),
        step({ id: 'first_report', n: 4, group: 'first_project', title: "Send today's report", who: 'Supervisor', state: hasSite ? 'todo' : 'waiting', stateText: hasSite ? 'To do' : 'Waiting: your site', link: '/dpr/new', action: "Write today's report" }),
      ],
    },
  ],
});

beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  vi.useRealTimers();
});
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  reads = 0;
  puts = [];
  me = user('owner');
  body = office();
  const design: DesignState = { userDesign: null, companyDefault: 'classic', effective: 'getting-started', setupRunning: true };
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/dashboard/design', () => HttpResponse.json(design)),
    http.get('/api/dashboard/getting-started', () => {
      reads += 1;
      return HttpResponse.json(body);
    }),
    http.put('/api/dashboard/getting-started/not-needed', async ({ request }) => {
      const b = (await request.json()) as { step: string; reason: string | null };
      puts.push(b);
      body = { ...body, total: body.total - 1, groups: body.groups.map((g) => ({ ...g, steps: g.steps.map((s) => (s.id === b.step ? { ...s, state: 'not_needed' as const, stateText: `Not needed: ${b.reason}`, optionalKeys: [], notNeeded: { byName: 'Owner', at: '2026-12-25T06:00:00.000Z', reason: b.reason! } } : s)) })) };
      return HttpResponse.json(body);
    }),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/alerts/waiting-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/alerts/summary-text', () => HttpResponse.json({ text: 'Nothing pending' })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
  );
});

describe('Getting started', () => {
  it('Next names the step and who does it', async () => {
    const { container } = renderApp('/');
    const next = await screen.findByRole('region', { name: 'Next' });
    expect(within(next).getByText('A bank ledger')).toBeTruthy();
    expect(within(next).getByText('To do. The accountant does this.')).toBeTruthy();
    expect(within(next).getByRole('link', { name: /Add bank account/ }).getAttribute('href')).toBe('/masters');
    expect(screen.getByText('3 of 17 done')).toBeTruthy();
    expect(screen.getByText('Done means the record exists, not that it is right.')).toBeTruthy();
    expectEachMessageOnce(container);
  });

  it('a finished group folds', async () => {
    renderApp('/');
    const firm = await screen.findByRole('button', { name: /Firm/ });
    expect(firm.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('listitem', { name: 'Name, address, GSTIN' })).toBeNull();
    expect(firm.textContent).toContain('3 of 3');
    await userEvent.click(firm);
    expect(screen.getByRole('listitem', { name: 'Name, address, GSTIN' })).toBeTruthy();
    // An open group stays open.
    expect(screen.getByRole('button', { name: /Books/ }).getAttribute('aria-expanded')).toBe('true');
  });

  it('the owner marks an optional step not needed, with a reason; Cannot check offers Retry', async () => {
    renderApp('/');
    const row = within(await screen.findByRole('listitem', { name: 'Opening balances' }));
    await userEvent.click(row.getByRole('button', { name: 'Not needed' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect((dialog.getByRole('button', { name: 'Mark not needed' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(dialog.getByLabelText('Why is it not needed?'), 'A new firm, nothing to bring in');
    await userEvent.click(dialog.getByRole('button', { name: 'Mark not needed' }));
    await waitFor(() => expect(puts).toEqual([{ step: 'opening_balances', reason: 'A new firm, nothing to bring in' }]));
    expect(await screen.findByText('3 of 16 done')).toBeTruthy();
    const backup = within(screen.getByRole('listitem', { name: 'Backup good and off the server' }));
    const before = reads;
    await userEvent.click(backup.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(reads).toBeGreaterThan(before));
  });

  it('a manager is told to ask the owner, with no Not needed', async () => {
    me = user('manager');
    body = office();
    body.canMarkNotNeeded = false;
    body.groups = body.groups.map((g) => ({ ...g, steps: g.steps.map((s) => ({ ...s, optionalKeys: [], action: s.id === 'bank_ledger' ? s.action : null, askOwner: s.id !== 'bank_ledger' })) }));
    renderApp('/');
    const row = within(await screen.findByRole('listitem', { name: 'Opening balances' }));
    expect(row.getByText('Ask the owner')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Not needed' })).toBeNull();
  });

  it('a supervisor sees his first day, the WhatsApp ask and the two help lines', async () => {
    me = { ...user('supervisor'), projectIds: [] };
    body = supervisorDay(false);
    const { container } = renderApp('/');
    expect(await screen.findByRole('heading', { name: 'Your first day' })).toBeTruthy();
    expect(screen.getByText('1 of 4 done')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Ask the office on WhatsApp' }).getAttribute('href')).toMatch(/^https:\/\/wa\.me\//);
    const help = within(screen.getByRole('region', { name: 'Help for the phone' }));
    expect(help.getByText('Add to home screen')).toBeTruthy();
    expect(help.getByText('Allow location at the site')).toBeTruthy();
    expect(container.textContent).not.toMatch(/₹|budget|bank|backup/i);
    expectEachMessageOnce(container);
  });

  it('390 px: one column, no sideways scroll', async () => {
    window.innerWidth = 390;
    window.dispatchEvent(new Event('resize'));
    me = { ...user('supervisor'), projectIds: [PROJECT.id] };
    body = supervisorDay(true);
    renderApp('/');
    const row = await screen.findByRole('listitem', { name: 'Mark attendance' });
    // One column below md: the row grid has no fixed columns until the md breakpoint, and nothing is wider than the screen.
    expect(row.className).toMatch(/\bgrid\b/);
    expect(row.className).not.toMatch(/(^|\s)grid-cols-/);
    expect(row.className).toMatch(/md:grid-cols-/);
    expect(row.className).toMatch(/min-w-0/);
    expect(document.querySelector('main')!.querySelector('[class*="w-["]:not([class*="max-w"]), [class*="min-w-["]')).toBeNull();
    expect(within(row).getByRole('link', { name: 'Mark attendance' }).getAttribute('href')).toBe('/labour');
  });

  it('IST midnight rolls the day', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: new Date('2026-12-25T18:29:00Z'), shouldAdvanceTime: true });
    renderApp('/');
    await screen.findByText('3 of 17 done');
    const before = reads;
    body = { ...office(), today: '2026-12-26' };
    await act(async () => {
      vi.advanceTimersByTime(2 * 60_000);
    });
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    expect(await screen.findByText('26 Dec 2026')).toBeTruthy();
  });
});
