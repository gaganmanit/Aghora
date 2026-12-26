import { ERROR_MESSAGES, GST_SET_OFF_NOTE, GST_SET_OFF_ORDER_NOTE } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { GST_RECON, GST_SUMMARY } from '../streamd.fixtures';

/** Pass 10, 1.5: set off and pay, once GSTR-3B is marked filed. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const heads = (cgst: number, sgst = cgst, igst = 0) => ({ cgst, sgst, igst });
const journalId = newId();
const bankId = newId();
const base = {
  ...GST_SUMMARY,
  period: '2026-11',
  books: { ...GST_SUMMARY.books, utilisation: [{ from: 'cgst', to: 'cgst', paise: 9_000_000 }, { from: 'sgst', to: 'sgst', paise: 9_000_000 }], netPayable: heads(6_000_000), carryForward: heads(0) },
  netPayablePaise: 12_000_000,
  payable: { invoicesPaise: 30_000_000, advancesReceivedPaise: 0, advancesAdjustedPaise: 0, liabilityPaise: 30_000_000, creditUsedPaise: 18_000_000, cashPaise: 12_000_000 },
  unmarkedReceipts: [],
  gstr3bFiled: true,
  setOff: null as unknown,
};

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/gst/reconciliation', () => HttpResponse.json({ summary: GST_RECON.summary, items: [] })),
    http.get('/api/gst/holds', () => HttpResponse.json([])),
    http.get('/api/bank/accounts', () => HttpResponse.json([{ id: bankId, code: '1121', name: 'HDFC Current A/c (fictional)', active: true }])),
  );
});

describe('set off and pay', () => {
  it('not offered before GSTR-3B is filed', async () => {
    server.use(http.get('/api/gst/summary', () => HttpResponse.json({ ...base, gstr3bFiled: false })));
    renderApp('/gst?period=2026-11');
    await screen.findByRole('region', { name: 'GST payable' });
    expect(screen.queryByRole('button', { name: 'Set off and pay' })).toBeNull();
    expect(screen.getByText(/Mark GSTR-3B as filed in Due dates/)).toBeTruthy();
  });

  it('makes the set-off journal, then the payment by challan', async () => {
    let summary = base;
    const posts: Array<[string, unknown]> = [];
    server.use(
      http.get('/api/gst/summary', () => HttpResponse.json(summary)),
      http.post('/api/gst/set-off', async ({ request }) => {
        posts.push(['set-off', await request.json()]);
        summary = { ...base, setOff: { journalVoucherId: journalId, journalStatus: 'draft', journalNo: null, paymentVoucherId: null, paymentStatus: null, paymentNo: null, cpin: null, cin: null, challanDate: null } };
        return HttpResponse.json({ id: journalId }, { status: 201 });
      }),
      http.post('/api/gst/set-off/2026-11/payment', async ({ request }) => {
        posts.push(['payment', await request.json()]);
        return HttpResponse.json({ id: newId() }, { status: 201 });
      }),
    );
    const { container } = renderApp('/gst?period=2026-11');
    await userEvent.click(await screen.findByRole('button', { name: 'Set off and pay' }));
    const dialog = await screen.findByRole('dialog', { name: 'Set off and pay for Nov 2026' });
    expect(within(dialog).getAllByText(GST_SET_OFF_NOTE)).toHaveLength(1);
    expect(within(dialog).getByText('CGST credit against CGST')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Make set-off journal' }));
    await waitFor(() => expect(posts[0]).toEqual(['set-off', { period: '2026-11' }]));
    expect(await within(dialog).findByRole('link', { name: 'Open the set-off journal' })).toBeTruthy();
    await userEvent.selectOptions(within(dialog).getByLabelText('Paid from'), bankId);
    await userEvent.type(within(dialog).getByLabelText('CPIN'), '26122300012345');
    await userEvent.type(within(dialog).getByLabelText('CIN'), 'HDFC26122300012345');
    await userEvent.type(within(dialog).getByLabelText('Challan date'), '2026-12-20');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Make GST payment' }));
    await waitFor(() => expect(posts[1]).toEqual(['payment', { bankAccountId: bankId, cpin: '26122300012345', cin: 'HDFC26122300012345', challanDate: '2026-12-20' }]));
    expectEachMessageOnce(container);
  });

  it('review I-1 and I-2: shows the posting day of a locked month, and makes a cancelled journal again; a refusal shows once', async () => {
    const setOff = { journalVoucherId: journalId, journalStatus: 'posted', journalNo: 'JV/26-27/00004', journalDate: '2026-12-01', monthLocked: true, postingDate: '2026-12-01', paymentVoucherId: null, paymentStatus: null, paymentNo: null, cpin: null, cin: null, challanDate: null };
    let summary: typeof base = { ...base, setOff };
    server.use(
      http.get('/api/gst/summary', () => HttpResponse.json(summary)),
      http.post('/api/gst/set-off', () =>
        HttpResponse.json({ code: 'SET_OFF_PAYMENT_LIVE', message: ERROR_MESSAGES.SET_OFF_PAYMENT_LIVE('Nov 2026', true) }, { status: 409 }),
      ),
    );
    const { unmount } = renderApp('/gst?period=2026-11');
    await userEvent.click(await screen.findByRole('button', { name: 'Set off and pay' }));
    let dialog = await screen.findByRole('dialog', { name: 'Set off and pay for Nov 2026' });
    expect(within(dialog).getByText(GST_SET_OFF_ORDER_NOTE)).toBeTruthy();
    expect(within(dialog).getByText('Dated 1 Dec 2026, the first open day: Nov 2026 is locked. Its GST month stays Nov 2026.')).toBeTruthy();
    unmount();

    summary = { ...base, setOff: { ...setOff, journalStatus: 'cancelled', paymentVoucherId: newId(), paymentStatus: 'posted' } };
    const again = renderApp('/gst?period=2026-11');
    await userEvent.click(await screen.findByRole('button', { name: 'Set off and pay' }));
    dialog = await screen.findByRole('dialog', { name: 'Set off and pay for Nov 2026' });
    expect(within(dialog).queryByRole('link', { name: 'Open the set-off journal' })).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Make set-off journal again' }));
    expect(await within(dialog).findByText(ERROR_MESSAGES.SET_OFF_PAYMENT_LIVE('Nov 2026', true))).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Make GST payment' })).toBeNull();
    expectEachMessageOnce(again.container);
  });

  it('review N-2: the date is worded from the lock state, not from the date', async () => {
    const draft = { journalVoucherId: journalId, journalStatus: 'draft', journalNo: null, paymentVoucherId: null, paymentStatus: null, paymentNo: null, cpin: null, cin: null, challanDate: null };
    let summary: typeof base = { ...base, setOff: { ...draft, journalDate: '2026-12-01', monthLocked: false, postingDate: '2026-11-30' } };
    server.use(http.get('/api/gst/summary', () => HttpResponse.json(summary)));
    const open = async () => {
      const r = renderApp('/gst?period=2026-11');
      await userEvent.click(await screen.findByRole('button', { name: 'Set off and pay' }));
      return { ...r, dialog: await screen.findByRole('dialog', { name: 'Set off and pay for Nov 2026' }) };
    };

    // November is open (unlocked since the journal was made): it does not say November is locked.
    let r = await open();
    expect(within(r.dialog).getByText(`Dated 1 Dec 2026. ${ERROR_MESSAGES.SET_OFF_DATE('Nov 2026', '30 Nov 2026', false)}`)).toBeTruthy();
    expect(within(r.dialog).queryByText(/Nov 2026 is locked/)).toBeNull();
    r.unmount();

    // Dated the month's last day while the month is open: nothing to say.
    summary = { ...base, setOff: { ...draft, journalDate: '2026-11-30', monthLocked: false, postingDate: '2026-11-30' } };
    r = await open();
    expect(within(r.dialog).queryByText(/^Dated /)).toBeNull();
    r.unmount();

    // November locked after the journal was made on its last day: it names the first open day.
    summary = { ...base, setOff: { ...draft, journalDate: '2026-11-30', monthLocked: true, postingDate: '2026-12-01' } };
    r = await open();
    expect(within(r.dialog).getByText(`Dated 30 Nov 2026. ${ERROR_MESSAGES.SET_OFF_DATE('Nov 2026', '1 Dec 2026', true)}`)).toBeTruthy();
    expectEachMessageOnce(r.container);
  });
});
