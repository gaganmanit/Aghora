import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp, renderWithQuery } from '../../test-utils';
import { mondayOf, WeekView, weekTotals } from './WeekView';

// Pass 9, 4.2 (research L2): this week's days per labourer, with no money for any role.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => setTokens({ accessToken: 't', refreshToken: 'r' }));

const ramesh = newId();
const cell = (status: 'P' | 'H' | 'A', otHours = '0.0') => ({ status, otHours, outsideGeofence: false, locked: false });
const week = {
  '2027-01-04': cell('P', '2.0'),
  '2027-01-05': cell('P'),
  '2027-01-06': cell('H'),
  '2027-01-07': cell('A'),
  '2027-01-08': cell('P', '1.5'),
  '2027-01-09': cell('P'),
};

function serve(withMoney: boolean) {
  const asked: string[] = [];
  server.use(
    http.get(`/api/projects/${PROJECT.id}/attendance`, ({ request }) => {
      const url = new URL(request.url);
      asked.push(`${url.searchParams.get('from')}..${url.searchParams.get('to')}`);
      return HttpResponse.json({
        projectId: PROJECT.id,
        from: url.searchParams.get('from'),
        to: url.searchParams.get('to'),
        labourers: [{ partyId: ramesh, name: 'Ramesh (fictional)', ...(withMoney ? { dailyRatePaise: 80000 } : {}), days: url.searchParams.get('from') === '2027-01-04' ? week : {} }],
      });
    }),
  );
  return asked;
}

describe('This week', () => {
  it('four and a half days', async () => {
    const asked = serve(false);
    renderWithQuery(<WeekView projectId={PROJECT.id} initialMonday="2027-01-04" today="2027-01-10" />);
    const row = await screen.findByRole('row', { name: /Ramesh \(fictional\)/ });
    expect(within(row).getByLabelText('Days worked').textContent).toBe('4.5');
    expect(within(row).getByLabelText('Overtime hours').textContent).toBe('3.5');
    expect(within(row).getAllByRole('cell').map((c) => c.getAttribute('aria-label'))).toContain('Wed 6 Jan: half day');
    expect(asked).toEqual(['2027-01-04..2027-01-10']);
    await userEvent.click(screen.getByRole('button', { name: 'Previous week' }));
    await screen.findByText(/28 Dec 2026/);
    expect(asked).toContain('2026-12-28..2027-01-03');
  });

  it('no money on the week', async () => {
    serve(true);
    const { container } = renderWithQuery(<WeekView projectId={PROJECT.id} initialMonday="2027-01-04" today="2027-01-10" />);
    await screen.findByRole('row', { name: /Ramesh \(fictional\)/ });
    expect(container.textContent).not.toContain('₹');
    expect(container.textContent).not.toMatch(/800/);
  });

  it('weeks start on Monday and next week stops at this week', async () => {
    expect(mondayOf('2027-01-10')).toBe('2027-01-04');
    expect(mondayOf('2027-01-04')).toBe('2027-01-04');
    expect(weekTotals({ a: cell('P'), b: cell('H', '0.5') })).toEqual({ days: 1.5, ot: 0.5 });
    serve(false);
    renderWithQuery(<WeekView projectId={PROJECT.id} initialMonday="2027-01-04" today="2027-01-10" />);
    await screen.findByRole('row', { name: /Ramesh \(fictional\)/ });
    expect((screen.getByRole('button', { name: 'Next week' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('the Labour page switches to This week', async () => {
    const me = user('supervisor');
    server.use(
      http.get('/api/me', () => HttpResponse.json(me)),
      http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
      http.get('/api/approvals/inbox', () => HttpResponse.json([])),
      http.get('/api/projects', () => HttpResponse.json([PROJECT])),
      http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key))),
      http.get('/api/projects/:project/tasks', () => HttpResponse.json([])),
      http.get('/api/projects/:project/attendance/:date/day', () => HttpResponse.json({ day: null })),
      http.get('/api/parties', () => HttpResponse.json([])),
    );
    serve(false);
    const { container } = renderApp('/labour');
    await screen.findByRole('button', { name: 'Mark all present' });
    await userEvent.click(screen.getByRole('tab', { name: 'This week' }));
    expect(await screen.findByRole('heading', { name: 'This week' })).toBeTruthy();
    expect(screen.queryByLabelText('Date')).toBeNull();
    expectEachMessageOnce(container);
  });
});
