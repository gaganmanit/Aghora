import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderWithQuery } from '../../test-utils';
import { PaidForBuyer, type PassThroughRead } from './PaidForBuyer';
import type { BookingDetail } from './types';

/** Pass 13, 2.8 (research J2): stamp duty and registry paid for the buyer, outside the price. Fictional names and figures. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

vi.mock('../../auth', () => ({ useMe: () => ({ data: user('accountant') }) }));
// The card is rendered without the router; its voucher link is a plain link here.
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  Link: ({ children, params }: { children: React.ReactNode; params: { id: string } }) => <a href={`/vouchers/${params.id}`}>{children}</a>,
}));

const b = { id: 'b1', bookingNo: 'BK/26-27/0011', stage: 'booked', projectId: 'p1', buyersMoney: { chargesPaise: 0, receivedPaise: 0, paidOutPaise: 0, heldPaise: 0, owedPaise: 0 }, client: { id: 'c1', name: 'Fictional Buyer S', phone: null, address: null, gstin: null, pan: null, stateCode: '23' } } as unknown as BookingDetail;
let read: PassThroughRead;
let posts: Array<{ path: string; body: Record<string, unknown> }>;
beforeEach(() => {
  setTokens({ accessToken: 't', refreshToken: 'r' });
  window.innerWidth = 390;
  posts = [];
  read = { charges: [], chargesPaise: 0, receivedPaise: 0, paidOutPaise: 0, heldPaise: 0, owedPaise: 0 };
  server.use(
    http.get('/api/bookings/b1/pass-through', () => HttpResponse.json(read)),
    http.get('/api/bookings/b1', () => HttpResponse.json(b)),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/dms/documents', () => HttpResponse.json([{ id: 'd1', title: 'Authority to pay stamp duty (fictional)', partyId: 'c1', category: 'client' }])),
    http.post('/api/bookings/b1/pass-through', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      posts.push({ path: 'create', body });
      read = {
        ...read,
        charges: [{ id: 'pt1', what: String(body.what), paidTo: String(body.paidTo), amountPaise: Number(body.amountPaise), authorityDocumentId: 'd1', authorityTitle: 'Authority to pay stamp duty (fictional)', paidVoucherId: null, paidVoucherNo: null, paidStatus: null, paidOn: null }],
        chargesPaise: Number(body.amountPaise),
        owedPaise: Number(body.amountPaise),
      };
      return HttpResponse.json({ id: 'pt1' }, { status: 201 });
    }),
    http.post('/api/booking-pass-through/pt1/pay', async ({ request }) => {
      posts.push({ path: 'pay', body: (await request.json()) as Record<string, unknown> });
      read = { ...read, charges: read.charges.map((c) => ({ ...c, paidVoucherId: 'v9', paidVoucherNo: null, paidStatus: 'draft' })) };
      return HttpResponse.json({ voucherId: 'v9' }, { status: 201 });
    }),
  );
});

describe('Paid for the buyer (Pass 13, 2.8)', () => {
  it("at 390 px: a charge needs the buyer's authority; it shows the money held and drafts the payment", async () => {
    const { container } = renderWithQuery(<PaidForBuyer b={b} writable />);
    const card = await screen.findByRole('region', { name: 'Paid for the buyer' });
    expect(within(card).getByText('No charges paid for this buyer.')).toBeTruthy();
    await userEvent.click(within(card).getByRole('button', { name: 'Add charge' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a charge paid for the buyer' });
    const d = within(dialog);
    await userEvent.type(d.getByRole('textbox', { name: 'What' }), 'Stamp duty');
    await userEvent.type(d.getByRole('textbox', { name: 'Paid to' }), 'Sub-registrar, Bhopal');
    await userEvent.type(d.getByRole('textbox', { name: 'Amount' }), '340000');
    // No authority yet: the button waits.
    expect((d.getByRole('button', { name: 'Add charge' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.selectOptions(await d.findByRole('combobox', { name: 'Or choose a paper already in Documents' }), 'd1');
    await userEvent.click(d.getByRole('button', { name: 'Add charge' }));
    await waitFor(() => expect(posts[0]).toEqual({ path: 'create', body: { what: 'Stamp duty', paidTo: 'Sub-registrar, Bhopal', amountPaise: 34_000_000, authorityDocumentId: 'd1' } }));
    expect(await within(card).findByText("Buyer's money held: ₹0.00")).toBeTruthy();
    expect(within(card).getByText('Still to collect: ₹3,40,000.00')).toBeTruthy();
    expectEachMessageOnce(container);
    await userEvent.click(within(card).getByRole('button', { name: 'Pay' }));
    const pay = await screen.findByRole('dialog', { name: 'Pay Stamp duty' });
    await userEvent.selectOptions(within(pay).getByRole('combobox'), ACCOUNTS.bank.id);
    await userEvent.click(within(pay).getByRole('button', { name: 'Draft payment' }));
    await waitFor(() => expect(posts[1]?.path).toBe('pay'));
    expect(posts[1]!.body).toMatchObject({ cashBankAccountId: ACCOUNTS.bank.id });
    expect(await within(card).findByRole('link', { name: 'Draft payment' })).toBeTruthy();
  });
});
