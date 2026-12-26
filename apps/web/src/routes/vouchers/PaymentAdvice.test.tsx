import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PARTIES, PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { VoucherDetail } from './types';

/** Pass 9, 1.9: a posted payment to a supplier sends the payment advice on WhatsApp. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
const accountant = user('accountant');
const TEXT = 'Paid ₹54,000 on 2 Dec 2026 by bank transfer HDFC0000123. Against: PB-12 ₹30,000, PB-15 ₹24,000 of ₹40,000. Balance with us after this: ₹16,000. – Aghora Buildcon';

function payment(partyId: string, over: Partial<VoucherDetail> = {}): VoucherDetail {
  return {
    id: newId(), type: 'payment', date: '2026-12-02', narration: 'Payment', projectId: null, status: 'posted', docNo: 'PV/26-27/00031', journalEntryId: newId(),
    createdBy: accountant.id, createdByName: 'Asha', createdByRole: 'accountant', createdAt: '2026-12-02T05:00:00Z', updatedAt: '2026-12-02T05:00:00Z', amountPaise: 5_400_000,
    instrumentRef: 'HDFC0000123',
    lines: [
      { accountId: ACCOUNTS.creditors.id, partyId, projectId: null, debitPaise: 5_400_000, creditPaise: 0, narration: null },
      { accountId: ACCOUNTS.bank.id, partyId: null, projectId: null, debitPaise: 0, creditPaise: 5_400_000, narration: null },
    ],
    attachments: [], history: [], cashWarnings: [],
    ...over,
  } as VoucherDetail;
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(accountant)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES).map((p) => (p.id === PARTIES.vendor.id ? { ...p, phone: '9826033344' } : p)))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json({ key: params.key, value: null })),
  );
});

describe('payment advice', () => {
  it('a supplier payment links the advice on WhatsApp', async () => {
    const v = payment(PARTIES.vendor.id);
    server.use(
      http.get(`/api/vouchers/${v.id}`, () => HttpResponse.json(v)),
      http.get(`/api/vouchers/${v.id}/payment-advice`, () => HttpResponse.json({ phone: '9826033344', text: TEXT })),
    );
    const { container } = renderApp(`/vouchers/${v.id}`);
    const link = await screen.findByRole('link', { name: 'Send payment advice on WhatsApp' });
    expect(link.getAttribute('href')).toBe(`https://wa.me/919826033344?text=${encodeURIComponent(TEXT)}`);
    expect(link.getAttribute('target')).toBe('_blank');
    expectEachMessageOnce(container);
  });

  it('a labour payment has no advice', async () => {
    const v = payment(PARTIES.labour.id, { lines: [
      { accountId: ACCOUNTS.wages.id, partyId: PARTIES.labour.id, projectId: null, debitPaise: 500_000, creditPaise: 0, narration: null },
      { accountId: ACCOUNTS.cash.id, partyId: null, projectId: null, debitPaise: 0, creditPaise: 500_000, narration: null },
    ] });
    server.use(http.get(`/api/vouchers/${v.id}`, () => HttpResponse.json(v)));
    renderApp(`/vouchers/${v.id}`);
    expect(await screen.findByRole('heading', { name: /Payment voucher PV\/26-27\/00031/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Send payment advice on WhatsApp' })).toBeNull();
  });

  // Pass 13, 1.7 (research D1).
  it('a supplier set to Hindi gets the Hindi advice; English is one press away', async () => {
    const v = payment(PARTIES.vendor.id);
    const HI = '2 Dec 2026 को बैंक ट्रांसफ़र HDFC0000123 से ₹54,000 का भुगतान किया। – Aghora Buildcon';
    server.use(
      http.get(`/api/vouchers/${v.id}`, () => HttpResponse.json(v)),
      http.get(`/api/vouchers/${v.id}/payment-advice`, ({ request }) =>
        HttpResponse.json(new URL(request.url).searchParams.get('lang') === 'en' ? { phone: '9826033344', text: TEXT, lang: 'en' } : { phone: '9826033344', text: HI, lang: 'hi' })),
    );
    const { container } = renderApp(`/vouchers/${v.id}`);
    const link = await screen.findByRole('link', { name: 'Send payment advice on WhatsApp' });
    expect(link.getAttribute('href')).toBe(`https://wa.me/919826033344?text=${encodeURIComponent(HI)}`);
    expect(screen.getByRole('radio', { name: 'हिंदी' }).getAttribute('aria-checked')).toBe('true');
    await userEvent.click(screen.getByRole('radio', { name: 'English' }));
    await vi.waitFor(() => expect(screen.getByRole('link', { name: 'Send payment advice on WhatsApp' }).getAttribute('href')).toBe(`https://wa.me/919826033344?text=${encodeURIComponent(TEXT)}`));
    expectEachMessageOnce(container);
  });
});
