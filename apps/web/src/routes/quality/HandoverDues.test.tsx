import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { HandoverDetail } from './types';

// Pass 9, 4.3 (research QA1): the handover shows the client's balance; with money due only the
// owner issues it, ticking the figure and writing a note.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

const NOW = '2026-12-22T06:00:00.000Z';
function handover(over: Partial<HandoverDetail> = {}): HandoverDetail {
  return {
    id: newId(), docNo: null, projectId: PROJECT.id, projectCode: 'P001', projectName: 'Shivaji Nagar Villa', siteAddress: 'Bhopal', clientName: 'Mrs A. Sharma (fictional)', clientAddress: null,
    unit: 'Main house', handoverDate: '2026-12-22', receivedBy: 'Mrs A. Sharma (fictional)', dlpMonths: 12, dlpEndsOn: '2027-12-21', notes: null, status: 'submitted', issuedAt: null,
    createdBy: 'someone-else', createdByName: 'Manager', createdByRole: 'manager', createdAt: NOW, updatedAt: NOW,
    checklist: [{ label: 'Keys', handed: true, note: null }], company: { name: 'Aghora Buildcon', address: '', gstin: null },
    snags: { total: 0, closed: 0, pending: [] }, warranties: [], tickets: [], dlpActive: false, history: [],
    clientBalance: { bookingId: newId(), bookingNo: 'BK/26-27/0001', agreedPaise: 400_000_000, extrasAgreedPaise: 0, demandedPaise: 360_000_000, receivedPaise: 360_000_000, notDemandedPaise: 40_000_000, duePaise: 0 },
    duesAck: null,
    ...over,
  } as HandoverDetail;
}

function serve(role: 'owner' | 'manager', h: HandoverDetail) {
  const posts: unknown[] = [];
  server.use(
    http.get('/api/auth/sso/enabled', () => HttpResponse.json({ enabled: false })),
    http.get('/api/me', () => HttpResponse.json(user(role))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/handovers/:id', () => HttpResponse.json(h)),
    http.put('/api/handovers/:id/booking', async ({ request }) => {
      const body = (await request.json()) as { bookingId?: string };
      posts.push({ booking: body });
      return HttpResponse.json({ ...h, bookingId: body.bookingId ?? null, bookingChoices: [], clientBalance: { bookingId: body.bookingId, bookingNo: 'BK/26-27/0007', agreedPaise: 60_000_000, extrasAgreedPaise: 0, demandedPaise: 0, receivedPaise: 0, notDemandedPaise: 60_000_000, inApprovalPaise: 0, duePaise: 0 } });
    }),
    http.post('/api/handovers/:id/approve', async ({ request }) => {
      posts.push(await request.json());
      return HttpResponse.json({ ...h, status: 'posted', docNo: 'HC/26-27/0001' });
    }),
  );
  return posts;
}

describe('handover with money due', () => {
  it('the manager sees the balance and that the owner issues it', async () => {
    const posts = serve('manager', handover());
    const { container } = renderApp(`/handover/${newId()}`);
    expect(await screen.findByText('Client balance')).toBeTruthy();
    expect(screen.getByText(/not yet demanded/i).textContent).toBeTruthy();
    expect(screen.getByText('The owner issues a handover with money due.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Issue certificate' })).toBeNull();
    expect(posts).toEqual([]);
    expectEachMessageOnce(container);
  });

  it('the owner ticks the figure and writes a note', async () => {
    const posts = serve('owner', handover());
    const { container } = renderApp(`/handover/${newId()}`);
    const tick = await screen.findByRole('checkbox', { name: 'Hand over with ₹4,00,000 due' });
    const issue = screen.getByRole('button', { name: 'Issue with money due' });
    expect((issue as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(tick);
    await userEvent.type(screen.getByLabelText(/Note/), 'Client pays the last stage on the day');
    await userEvent.click(issue);
    await waitFor(() => expect(posts).toEqual([{ acknowledgeDuesPaise: 40_000_000, note: 'Client pays the last stage on the day' }]));
    expectEachMessageOnce(container);
  });

  it('fully paid shows no tick', async () => {
    serve('owner', handover({ clientBalance: { bookingId: newId(), bookingNo: 'BK/26-27/0001', agreedPaise: 400_000_000, extrasAgreedPaise: 0, demandedPaise: 400_000_000, receivedPaise: 400_000_000, notDemandedPaise: 0, duePaise: 0 } }));
    renderApp(`/handover/${newId()}`);
    expect(await screen.findByText('Client balance')).toBeTruthy();
    expect(screen.getByText('Nothing due from the client.')).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: /Hand over with/ })).toBeNull();
    expect(await screen.findByRole('button', { name: 'Issue certificate' })).toBeTruthy();
  });

  it('an issued handover shows the owner\'s note', async () => {
    serve('manager', handover({ status: 'posted', docNo: 'HC/26-27/0001', issuedAt: NOW, duesAck: { paise: 40_000_000, note: 'Client pays on the day', byName: 'Owner' } }));
    renderApp(`/handover/${newId()}`);
    expect(await screen.findByText(/Handed over with ₹4,00,000 due/)).toBeTruthy();
    expect(screen.getByText(/Client pays on the day/)).toBeTruthy();
  });

  // Review C-1: a demand raised and still in approval is shown as owed, and named.
  it('a demand waiting for approval is shown as owed', async () => {
    serve('manager', handover({ clientBalance: { bookingId: newId(), bookingNo: 'BK/26-27/0001', agreedPaise: 400_000_000, extrasAgreedPaise: 0, demandedPaise: 360_000_000, receivedPaise: 360_000_000, notDemandedPaise: 40_000_000, inApprovalPaise: 40_000_000, duePaise: 0 } }));
    renderApp(`/handover/${newId()}`);
    expect(await screen.findByText('Of which demand raised, waiting for approval')).toBeTruthy();
    expect(screen.getByText('The owner issues a handover with money due.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Issue certificate' })).toBeNull();
  });

  // Review I-2: no single booking matched; the office chooses it before anyone can issue.
  it('a handover with no matched booking asks for the booking', async () => {
    const choice = { id: newId(), bookingNo: 'BK/26-27/0007', unitNo: 'B-203', clientName: 'Mr R. Gupta (fictional)' };
    const posts = serve('manager', handover({ unit: 'B 203 (2BHK)', clientBalance: null, bookingChoices: [choice] }));
    const { container } = renderApp(`/handover/${newId()}`);
    expect(await screen.findByText('Which booking is this handover for?')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Issue certificate' })).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText('Booking'), choice.id);
    await userEvent.click(screen.getByRole('button', { name: 'Use this booking' }));
    await waitFor(() => expect(posts).toEqual([{ booking: { bookingId: choice.id } }]));
    expect(screen.queryByRole('button', { name: 'Not for a booking' })).toBeNull();
    expectEachMessageOnce(container);
  });

  // Re-review N-1: a manager picks only a booking of the same unit (or none); never one already taken.
  it('a manager cannot pick another unit\'s booking or one already on a handover', async () => {
    const mine = { id: newId(), bookingNo: 'BK/26-27/0007', unitNo: 'B-203', clientName: 'Mr R. Gupta (fictional)', managerMay: true, linkedTo: null };
    const other = { id: newId(), bookingNo: 'BK/26-27/0002', unitNo: 'B-101', clientName: 'Mrs S. Jain (fictional)', managerMay: false, linkedTo: null };
    const taken = { id: newId(), bookingNo: 'BK/26-27/0003', unitNo: null, clientName: 'Mr K. Rao (fictional)', managerMay: true, linkedTo: 'Villa 4' };
    serve('manager', handover({ unit: 'B 203 (2BHK)', clientBalance: null, bookingChoices: [other, taken, mine] }));
    renderApp(`/handover/${newId()}`);
    const options = (await screen.findAllByRole('option')) as HTMLOptionElement[];
    const byValue = (id: string) => options.find((o) => o.value === id)!;
    expect(byValue(mine.id).disabled).toBe(false);
    expect(byValue(other.id).disabled).toBe(true);
    expect(byValue(other.id).textContent).toContain('(the owner chooses)');
    expect(byValue(taken.id).disabled).toBe(true);
    expect(byValue(taken.id).textContent).toContain('(on the handover for Villa 4)');
    expect(screen.getByText('A booking of another unit is chosen by the owner.')).toBeTruthy();
  });
});
