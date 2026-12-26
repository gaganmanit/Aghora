import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { GST_RECON, GST_SUMMARY } from '../streamd.fixtures';

/** Pass 10, 1.6: table 12 split by buyer, as two CSVs; table 13 with receipt vouchers. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

const row = (taxablePaise: number) => ({ gstBps: 1800, taxablePaise, igstPaise: 0, cgstPaise: taxablePaise * 0.09, sgstPaise: taxablePaise * 0.09 });
const GSTR1 = {
  period: '2026-11',
  b2b: [{ invoiceId: newId(), invoiceNo: 'SI/26-27/0004', date: '2026-11-10', recipientName: 'Verma Developers', gstin: '23AAACV1234F1Z5', placeOfSupply: '23', reverseCharge: 'N', valuePaise: 53_100_000, rates: [row(45_000_000)] }],
  b2cl: [],
  b2cs: [{ placeOfSupply: '23', type: 'intra', ...row(30_000_000) }],
  hsn: [{ sac: '995411', count: 2, ...row(75_000_000) }],
  hsnB2b: [{ sac: '995411', count: 1, ...row(45_000_000) }],
  hsnB2c: [{ sac: '995411', count: 1, ...row(30_000_000) }],
  documents: [
    { nature: 'Invoices for outward supply', from: 'SI/26-27/0004', to: 'SI/26-27/0005', total: 2, cancelled: 0 },
    { nature: 'Receipt voucher', from: 'RV/26-27/0011', to: 'RV/26-27/0012', total: 2, cancelled: 1 },
  ],
  advancesReceived: [],
  advancesAdjusted: [],
  totals: { b2b: row(45_000_000), b2cl: row(0), b2cs: row(30_000_000), all: row(75_000_000), invoiceCount: 2 },
};

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  globalThis.URL.createObjectURL ??= () => 'blob:preview';
  globalThis.URL.revokeObjectURL ??= () => undefined;
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/gst/summary', () => HttpResponse.json({ ...GST_SUMMARY, period: '2026-11' })),
    http.get('/api/gst/reconciliation', () => HttpResponse.json({ summary: GST_RECON.summary, items: [] })),
    http.get('/api/gst/holds', () => HttpResponse.json([])),
    http.get('/api/gst/gstr1', () => HttpResponse.json(GSTR1)),
  );
});

describe('GSTR-1 tables 12 and 13', () => {
  it('two HSN CSVs', async () => {
    const files: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      files.push(this.download);
    });
    const { container } = renderApp('/gst?period=2026-11');
    await userEvent.click(await screen.findByRole('tab', { name: /Outward supplies/ }));
    expect(await screen.findByRole('table', { name: 'HSN summary, registered buyers' })).toBeTruthy();
    expect(screen.getByRole('table', { name: 'HSN summary, other buyers' })).toBeTruthy();
    expect(screen.getByText('Receipt voucher')).toBeTruthy();
    expect(screen.getByText('CA to confirm which series belong in table 13.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'CSV for the CA' }));
    await waitFor(() => expect(files).toEqual(['GSTR1-B2B-2026-11.csv', 'hsn-b2b-2026-11.csv', 'hsn-b2c-2026-11.csv']));
    expectEachMessageOnce(container);
  });

  it('review I-5: credit notes show as table 9B, with the CDNR CSV', async () => {
    const files: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      files.push(this.download);
    });
    const note = (noteNo: string, registered: boolean) => ({
      noteId: newId(), noteNo, date: '2026-11-20', invoiceId: newId(), invoiceNo: 'SI/26-27/0004', invoiceDate: '2026-11-10',
      recipientName: registered ? 'Verma Developers' : null, gstin: registered ? '23AAACV1234F1Z5' : null, placeOfSupply: '23',
      valuePaise: 1_180_000, registered, table: registered ? 'cdnr' : 'b2cs', noteType: 'C', rates: [row(1_000_000)],
    });
    server.use(http.get('/api/gst/gstr1', () => HttpResponse.json({ ...GSTR1, creditNotes: [note('CN/26-27/00001', true), note('CN/26-27/00002', false)], totals: { ...GSTR1.totals, creditNotes: row(2_000_000) } })));
    const { container } = renderApp('/gst?period=2026-11');
    await userEvent.click(await screen.findByRole('tab', { name: /Outward supplies/ }));
    const table = await screen.findByRole('table', { name: 'Credit notes' });
    expect(table.textContent).toContain('CN/26-27/00001');
    expect(table.textContent).toContain('CDNR');
    expect(table.textContent).toContain('In B2C others');
    expect(table.textContent).toContain('Unregistered buyer');
    await userEvent.click(screen.getByRole('button', { name: 'CSV for the CA' }));
    await waitFor(() => expect(files).toEqual(['GSTR1-B2B-2026-11.csv', 'GSTR1-CDNR-2026-11.csv', 'hsn-b2b-2026-11.csv', 'hsn-b2c-2026-11.csv']));
    expectEachMessageOnce(container);
  });

  it('review N-4: the GSTR-1 CSVs write dates as dd-Mmm-yyyy, as the offline tool reads them', async () => {
    const files: Record<string, string> = {};
    const blobs: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      blobs.push(b as Blob);
      return 'blob:preview';
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      files[this.download] = '';
    });
    const note = (noteNo: string, date: string, table: 'cdnr' | 'cdnur') => ({
      noteId: newId(), noteNo, date, invoiceId: newId(), invoiceNo: 'SI/26-27/0004', invoiceDate: '2026-11-10',
      recipientName: table === 'cdnr' ? 'Verma Developers' : null, gstin: table === 'cdnr' ? '23AAACV1234F1Z5' : null, placeOfSupply: '23',
      valuePaise: 1_180_000, registered: table === 'cdnr', table, noteType: 'C', rates: [row(1_000_000)],
    });
    const b2b = { ...GSTR1.b2b[0]!, date: '2026-11-05' };
    server.use(
      http.get('/api/gst/gstr1', () =>
        HttpResponse.json({ ...GSTR1, b2b: [b2b], creditNotes: [note('CN/26-27/00001', '2026-11-20', 'cdnr'), note('CN/26-27/00002', '2026-11-09', 'cdnur')], totals: { ...GSTR1.totals, creditNotes: row(2_000_000) } }),
      ),
    );
    renderApp('/gst?period=2026-11');
    await userEvent.click(await screen.findByRole('tab', { name: /Outward supplies/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'CSV for the CA' }));
    await waitFor(() => expect(Object.keys(files)).toEqual(['GSTR1-B2B-2026-11.csv', 'GSTR1-CDNR-2026-11.csv', 'GSTR1-CDNUR-2026-11.csv', 'hsn-b2b-2026-11.csv', 'hsn-b2c-2026-11.csv']));
    const [b2bCsv, cdnrCsv, cdnurCsv] = await Promise.all(blobs.slice(0, 3).map((b) => b.text()));
    expect(b2bCsv!.split('\r\n')[1]).toContain(',SI/26-27/0004,05-Nov-2026,');
    expect(cdnrCsv!.split('\r\n')[1]).toContain(',CN/26-27/00001,20-Nov-2026,');
    expect(cdnurCsv!.split('\r\n')[1]).toContain(',CN/26-27/00002,09-Nov-2026,');
    for (const text of [b2bCsv, cdnrCsv, cdnurCsv]) expect(text).not.toMatch(/\d Nov 2026/);
  });
});
