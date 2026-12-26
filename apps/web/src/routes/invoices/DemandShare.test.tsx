import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PARTIES, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { InvoiceDetail } from './types';

/** Pass 9, 2.4: a posted demand goes to the client on WhatsApp with our bank details. */
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const BANK = { accountName: 'Aghora Buildcon (fictional)', accountNo: '50200012345678', ifsc: 'HDFC0001234', bankName: 'HDFC Bank', upiId: 'aghora@hdfcbank' };
const TEXT = 'Dear Mrs A. Sharma, stage Plinth of your house is done. Amount ₹5,31,000 (₹4,50,000 + GST ₹81,000), due by 31 Dec 2026. Pay to Aghora Buildcon (fictional), A/c 50200012345678, IFSC HDFC0001234. – Aghora Buildcon';
const MISSING = 'Add our bank details in Settings first, so the client knows where to pay.';
let settings: { key: string; value: unknown }[];
let textCalls: number;

function invoice(over: Partial<InvoiceDetail> = {}): InvoiceDetail {
  return {
    id: newId(), partyId: PARTIES.gstClient.id, partyName: 'Mrs A. Sharma', projectId: PROJECT.id, invoiceDate: '2026-12-20', placeOfSupply: '23', interState: false,
    milestone: null, notes: 'Stage 1 (Plinth) under BK/26-27/0001', recipientName: null, recipientGstin: null, recipientStateCode: null, recipientAddress: null,
    taxablePaise: 45_000_000, cgstPaise: 4_050_000, sgstPaise: 4_050_000, igstPaise: 0, roundOffPaise: 0, totalPaise: 53_100_000,
    status: 'posted', docNo: 'SI/26-27/00007', journalEntryId: newId(), createdBy: newId(), createdByName: 'Asha', createdByRole: 'accountant',
    createdAt: '2026-12-20T04:00:00Z', updatedAt: '2026-12-20T04:00:00Z',
    lines: [{ lineNo: 1, description: 'Stage 1: Plinth', sac: '9954', taxablePaise: 45_000_000, gstBps: 1800, cgstPaise: 4_050_000, sgstPaise: 4_050_000, igstPaise: 0 }],
    attachments: [], history: [],
    ...over,
  } as InvoiceDetail;
}

function serve(inv: InvoiceDetail, role: 'owner' | 'accountant', share: () => Response) {
  server.use(
    http.get('/api/me', () => HttpResponse.json(user(role))),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(settings)),
    http.get(`/api/sales-invoices/${inv.id}`, () => HttpResponse.json(inv)),
    http.get(`/api/sales-invoices/${inv.id}/demand-text`, () => {
      textCalls++;
      return share();
    }),
  );
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  settings = [...SETTINGS, { key: 'company.client_bank', value: null }];
  textCalls = 0;
});

describe('Send demand on WhatsApp', () => {
  it('opens WhatsApp with the demand text and the client number', async () => {
    const inv = invoice();
    serve(inv, 'accountant', () => HttpResponse.json({ phone: '98260 12345', text: TEXT }));
    const { container } = renderApp(`/invoices/${inv.id}`);
    const link = await screen.findByRole('link', { name: 'Send demand on WhatsApp' });
    expect(link.getAttribute('href')).toBe(`https://wa.me/919826012345?text=${encodeURIComponent(TEXT)}`);
    expect(link.getAttribute('target')).toBe('_blank');
    expectEachMessageOnce(container);
  });

  it('without our bank details the owner is sent to Settings', async () => {
    const inv = invoice();
    serve(inv, 'owner', () => HttpResponse.json({ code: 'CLIENT_BANK_MISSING', message: MISSING }, { status: 409 }));
    const { container } = renderApp(`/invoices/${inv.id}`);
    const link = await screen.findByRole('link', { name: MISSING });
    expect(link.getAttribute('href')).toBe('/settings#client-bank');
    expect(screen.queryByRole('link', { name: 'Send demand on WhatsApp' })).toBeNull();
    expectEachMessageOnce(container);
    expect(screen.getAllByText(MISSING)).toHaveLength(1);
  });

  it('an accountant reads the same sentence, without a link to a page he cannot open', async () => {
    const inv = invoice();
    serve(inv, 'accountant', () => HttpResponse.json({ code: 'CLIENT_BANK_MISSING', message: MISSING }, { status: 409 }));
    renderApp(`/invoices/${inv.id}`);
    expect(await screen.findByText(MISSING)).toBeTruthy();
    expect(screen.queryByRole('link', { name: MISSING })).toBeNull();
  });

  it('an invoice that is not a demand has no button', async () => {
    const inv = invoice();
    serve(inv, 'accountant', () => HttpResponse.json({ code: 'NOT_A_DEMAND', message: 'Only a demand raised from a booking stage or an agreed extra can be sent this way.' }, { status: 404 }));
    renderApp(`/invoices/${inv.id}`);
    expect(await screen.findByRole('heading', { name: 'Sales invoice SI/26-27/00007' })).toBeTruthy();
    await waitFor(() => expect(textCalls).toBe(1));
    expect(screen.queryByRole('link', { name: 'Send demand on WhatsApp' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a draft has no button and asks for no text', async () => {
    const inv = invoice({ status: 'draft', docNo: null });
    serve(inv, 'accountant', () => HttpResponse.json({ phone: null, text: TEXT }));
    renderApp(`/invoices/${inv.id}`);
    expect(await screen.findByRole('heading', { name: 'Sales invoice (draft)' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Send demand on WhatsApp' })).toBeNull();
    expect(textCalls).toBe(0);
  });

  it('the printed invoice says where to pay', async () => {
    settings = [...SETTINGS, { key: 'company.client_bank', value: BANK }];
    const inv = invoice();
    serve(inv, 'accountant', () => HttpResponse.json({ phone: null, text: TEXT }));
    renderApp(`/invoices/${inv.id}/print`);
    const doc = await screen.findByRole('article', { name: 'Invoice' });
    const pay = await within(doc).findByRole('region', { name: 'Pay to' });
    expect(pay.textContent).toContain('Aghora Buildcon (fictional)');
    expect(pay.textContent).toContain('A/c 50200012345678');
    expect(pay.textContent).toContain('IFSC HDFC0001234');
    expect(pay.textContent).toContain('HDFC Bank');
    expect(pay.textContent).toContain('UPI aghora@hdfcbank');
  });

  it('no Pay to block until the bank details are entered', async () => {
    const inv = invoice();
    serve(inv, 'accountant', () => HttpResponse.json({ phone: null, text: TEXT }));
    renderApp(`/invoices/${inv.id}/print`);
    const doc = await screen.findByRole('article', { name: 'Invoice' });
    expect(within(doc).queryByRole('region', { name: 'Pay to' })).toBeNull();
  });
});

describe('Our bank details for clients (Settings)', () => {
  it('the owner saves them; a wrong IFSC is said once', async () => {
    const puts: unknown[] = [];
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('owner'))),
      http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
      http.get('/api/approvals/inbox', () => HttpResponse.json([])),
      http.get('/api/settings', () => HttpResponse.json(settings)),
      http.get('/api/dashboard/designs', () => HttpResponse.json([])),
      http.put('/api/settings/company.client_bank', async ({ request }) => {
        const body = (await request.json()) as { value: unknown };
        puts.push(body.value);
        settings = settings.map((s) => (s.key === 'company.client_bank' ? { ...s, value: body.value } : s));
        return HttpResponse.json({ key: 'company.client_bank', value: body.value });
      }),
    );
    const { container } = renderApp('/settings');
    const section = await screen.findByRole('region', { name: 'Our bank details for clients' });
    const s = within(section);
    await userEvent.type(s.getByRole('textbox', { name: 'Account name' }), BANK.accountName);
    await userEvent.type(s.getByRole('textbox', { name: 'Account number' }), BANK.accountNo);
    await userEvent.type(s.getByRole('textbox', { name: 'IFSC' }), 'hdfc1234');
    await userEvent.type(s.getByRole('textbox', { name: 'Bank (optional)' }), BANK.bankName);
    await userEvent.type(s.getByRole('textbox', { name: 'UPI ID (optional)' }), BANK.upiId);
    await userEvent.click(s.getByRole('button', { name: 'Save bank details' }));
    expect(await s.findByText('Invalid IFSC')).toBeTruthy();
    expect(puts).toHaveLength(0);
    expectEachMessageOnce(container);
    await userEvent.clear(s.getByRole('textbox', { name: 'IFSC' }));
    await userEvent.type(s.getByRole('textbox', { name: 'IFSC' }), 'hdfc0001234');
    await userEvent.click(s.getByRole('button', { name: 'Save bank details' }));
    await waitFor(() => expect(puts).toEqual([{ ...BANK, ifsc: 'HDFC0001234' }]));
    expect(await s.findByText('Saved')).toBeTruthy();
  });
});
