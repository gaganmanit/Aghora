import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setSetting } from '../masters/settings.js';
import { CLIENT_BANK, demandWorld, ok, refused, type DemandWorld } from '../test/demands.js';

/** Pass 13, 2.3 (research B1): a UPI QR code with the unpaid amount on a demand. Fictional names and figures. */
let w: DemandWorld;
beforeAll(async () => {
  w = (await demandWorld()) as DemandWorld;
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});
const share = async (invoiceId: string) => ok(await w.go(w.accountant, 'GET', `/api/sales-invoices/${invoiceId}/demand-text`));

describe('a UPI QR code on a demand (Pass 13, 2.3)', () => {
  it('₹53,100 with ₹10,000 received gives am=43100.00 and the invoice number', async () => {
    const b = await w.booking(9_000_000);
    const invoiceId = await w.demand(b.id, b.stageIds[0]!);
    await w.receive(b.id, 1_000_000);
    const s = await share(invoiceId);
    expect(s.unpaidPaise).toBe(4_310_000);
    expect(s.upiUri).toContain('pa=aghora%40hdfcbank');
    expect(s.upiUri).toContain('pn=Aghora%20Buildcon');
    expect(s.upiUri).toContain('am=43100.00');
    expect(s.upiUri).toContain(`tn=${encodeURIComponent(s.docNo)}`);
    expect(s.qrText).toContain('Scan to pay ₹43,100 by UPI.');
    // The WhatsApp text itself is unchanged: it goes without the picture.
    expect(s.text).not.toContain('Scan to pay');
  });

  it('a paid demand has no QR code', async () => {
    const b = await w.booking(2_000_000);
    const invoiceId = await w.demand(b.id, b.stageIds[0]!);
    await w.receive(b.id, 1_180_000);
    const s = await share(invoiceId);
    expect(s.unpaidPaise).toBe(0);
    expect(s.upiUri).toBeNull();
    expect(s.qrText).toBeNull();
  });

  it('no UPI ID gives no QR code and the existing note', async () => {
    const b = await w.booking(2_000_000);
    const invoiceId = await w.demand(b.id, b.stageIds[0]!);
    await setSetting(w.db, 'company.client_bank', {
      ...CLIENT_BANK,
      upiId: undefined,
    });
    const s = await share(invoiceId);
    expect(s.upiUri).toBeNull();
    expect(s.text).toContain('IFSC HDFC0001234. – Aghora Buildcon');
    await setSetting(w.db, 'company.client_bank', CLIENT_BANK);
  });

  it('the print asks for the QR of any posted invoice; the site cannot', async () => {
    const b = await w.booking(9_000_000);
    const invoiceId = await w.demand(b.id, b.stageIds[0]!);
    await w.receive(b.id, 1_000_000);
    const upi = ok(await w.go(w.accountant, 'GET', `/api/sales-invoices/${invoiceId}/upi`));
    expect(upi.unpaidPaise).toBe(4_310_000);
    expect(upi.upiUri).toContain('am=43100.00');
    refused(await w.go(w.supervisor, 'GET', `/api/sales-invoices/${invoiceId}/upi`), 403, 'FORBIDDEN');
  });
});
