import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PARTIES, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { DemandText } from './DemandShare';
import type { InvoiceDetail } from './types';

/** Pass 13, 2.3 (research B1): a UPI QR code with the unpaid amount on a demand. Fictional names and figures. */
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const BANK = {
  accountName: 'Aghora Buildcon (fictional)',
  accountNo: '50200012345678',
  ifsc: 'HDFC0001234',
  bankName: 'HDFC Bank',
  upiId: 'aghora@hdfcbank',
};
const TEXT =
  'Dear Mrs A. Sharma, stage Plinth of your house is done. Amount ₹53,100 (₹45,000 + GST ₹8,100). Pay to Aghora Buildcon (fictional), A/c 50200012345678, IFSC HDFC0001234. – Aghora Buildcon';
const URI = 'upi://pay?pa=aghora%40hdfcbank&pn=Aghora%20Buildcon&am=43100.00&cu=INR&tn=SI%2F26-27%2F00007';
let settings: { key: string; value: unknown }[];

function invoice(): InvoiceDetail {
  return {
    id: newId(),
    partyId: PARTIES.gstClient.id,
    partyName: 'Mrs A. Sharma',
    projectId: PROJECT.id,
    invoiceDate: '2026-12-20',
    placeOfSupply: '23',
    interState: false,
    milestone: null,
    notes: null,
    recipientName: null,
    recipientGstin: null,
    recipientStateCode: null,
    recipientAddress: null,
    taxablePaise: 4_500_000,
    cgstPaise: 405_000,
    sgstPaise: 405_000,
    igstPaise: 0,
    roundOffPaise: 0,
    totalPaise: 5_310_000,
    status: 'posted',
    docNo: 'SI/26-27/00007',
    journalEntryId: newId(),
    createdBy: newId(),
    createdByName: 'Asha',
    createdByRole: 'accountant',
    createdAt: '2026-12-20T04:00:00Z',
    updatedAt: '2026-12-20T04:00:00Z',
    lines: [
      {
        lineNo: 1,
        description: 'Stage 1: Plinth',
        sac: '9954',
        taxablePaise: 4_500_000,
        gstBps: 1800,
        cgstPaise: 405_000,
        sgstPaise: 405_000,
        igstPaise: 0,
      },
    ],
    attachments: [],
    history: [],
  } as InvoiceDetail;
}

function serve(inv: InvoiceDetail, share: DemandText) {
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(settings)),
    http.get(`/api/sales-invoices/${inv.id}`, () => HttpResponse.json(inv)),
    http.get(`/api/sales-invoices/${inv.id}/demand-text`, () => HttpResponse.json(share)),
    http.get(`/api/sales-invoices/${inv.id}/upi`, () =>
      HttpResponse.json({
        unpaidPaise: share.unpaidPaise,
        upiUri: share.upiUri,
      }),
    ),
  );
}

const unpaid: DemandText = {
  phone: '98260 12345',
  text: TEXT,
  lang: 'en',
  docNo: 'SI/26-27/00007',
  unpaidPaise: 4_310_000,
  upiUri: URI,
  qrText: `${TEXT} Scan to pay ₹43,100 by UPI.`,
};

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  settings = [...SETTINGS, { key: 'company.client_bank', value: BANK }];
});

describe('UPI QR code on a demand', () => {
  it('the QR module is loaded lazily', () => {
    // Only import() pulls in `qrcode`, so it is never in the entry chunk.
    for (const file of ['UpiQr.tsx', 'DemandShare.tsx', 'InvoicePrintPage.tsx']) {
      const src = readFileSync(join(__dirname, file), 'utf8');
      expect(src, file).not.toMatch(/from ['"]qrcode['"]/);
    }
    expect(readFileSync(join(__dirname, 'UpiQr.tsx'), 'utf8')).toContain("await import('qrcode')");
  });

  it('shows the QR code for the unpaid amount, with Share QR', async () => {
    const inv = invoice();
    serve(inv, unpaid);
    const { container } = renderApp(`/invoices/${inv.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'UPI QR code' }));
    const dialog = await screen.findByRole('dialog', { name: 'Pay by UPI' });
    const qr = within(dialog).getByRole('figure', { name: 'UPI QR code' });
    expect(qr.textContent).toContain('Scan to pay ₹43,100 by UPI');
    const img = await within(qr).findByRole('img', {
      name: 'UPI QR code for ₹43,100',
    });
    expect(img.getAttribute('src')).toMatch(/^data:image\/png;base64,/);
    expect(within(dialog).getByRole('button', { name: 'Share QR' })).toBeTruthy();
    expectEachMessageOnce(container);
  });

  it('a paid demand shows no QR', async () => {
    const inv = invoice();
    serve(inv, { ...unpaid, unpaidPaise: 0, upiUri: null, qrText: null });
    renderApp(`/invoices/${inv.id}`);
    expect(await screen.findByRole('link', { name: 'Send demand on WhatsApp' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'UPI QR code' })).toBeNull();
  });

  it('the print shows the QR beside the bank details', async () => {
    const inv = invoice();
    serve(inv, unpaid);
    renderApp(`/invoices/${inv.id}/print`);
    const doc = await screen.findByRole('article', { name: 'Invoice' });
    const pay = await within(doc).findByRole('region', { name: 'Pay to' });
    expect(pay.textContent).toContain('UPI aghora@hdfcbank');
    const qr = await within(pay).findByRole('figure', { name: 'UPI QR code' });
    expect(qr.textContent).toContain('Scan to pay ₹43,100 by UPI');
  });

  it('no UPI ID: the print has the bank details and no QR', async () => {
    settings = [...SETTINGS, { key: 'company.client_bank', value: { ...BANK, upiId: undefined } }];
    const inv = invoice();
    serve(inv, { ...unpaid, upiUri: null, qrText: null });
    renderApp(`/invoices/${inv.id}/print`);
    const pay = await screen.findByRole('region', { name: 'Pay to' });
    expect(pay.textContent).toContain('IFSC HDFC0001234');
    expect(within(pay).queryByRole('figure', { name: 'UPI QR code' })).toBeNull();
  });
});
