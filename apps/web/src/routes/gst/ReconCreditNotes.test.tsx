import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { GSTR2B_CDNR_UNVERIFIED } from '@aghora/shared';
import { setTokens } from '../../api';
import { PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { GST_RECON, GST_SUMMARY } from '../streamd.fixtures';
import { toastWarnings } from './ReconTab';

/** Pass 8, 1.3: supplier credit notes in GSTR-2B against our debit notes, in their own section. */
const server = setupServer();
const invoice = GST_RECON.items.find((i) => i.status === 'amount_mismatch')!;
const credit = {
  ...invoice,
  id: 'cn-row-1',
  docType: 'credit_note',
  billId: null,
  raBillId: null,
  debitNoteId: 'dn-1',
  invoiceNo: 'CN/45',
  status: 'matched',
  itcAtRiskPaise: 0,
  detail: null,
  booksTaxPaise: 136_800,
  portalTaxPaise: 136_800,
};
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/gst/summary', () => HttpResponse.json(GST_SUMMARY)),
    http.get('/api/gst/reconciliation', () =>
      HttpResponse.json({
        summary: { ...GST_RECON.summary, import: { ...GST_RECON.summary.import!, creditNoteCount: 1 } },
        items: [{ ...invoice, docType: 'invoice' }, credit],
      }),
    ),
    http.get('/api/gst/holds', () => HttpResponse.json([])),
  );
});

it('shows credit notes in their own section, linked to the debit note, with the unchecked-field note', async () => {
  const { container } = renderApp('/gst?period=2026-11');
  const section = await screen.findByRole('region', { name: 'Credit notes' });
  const link = within(section).getByRole('link', { name: 'CN/45' });
  expect(link.getAttribute('href')).toBe('/debit-notes/dn-1');
  expect(within(section).getByText(GSTR2B_CDNR_UNVERIFIED)).toBeTruthy();
  // The invoice table does not list the credit note.
  const invoices = screen.getByRole('table', { name: 'GSTR-2B reconciliation' });
  expect(within(invoices).queryByText('CN/45')).toBeNull();
  expect(screen.getByText(/1 credit note/)).toBeTruthy();
  expectEachMessageOnce(container);
});

it('the import toast leaves the credit-note field note to the Credit notes section, so it shows once', () => {
  const other = 'The file is for GSTIN 23AAAAA0000A1Z5, but the company GSTIN is 23AAAFA1234B1Z9';
  expect(toastWarnings([other, GSTR2B_CDNR_UNVERIFIED])).toBe(other);
  expect(toastWarnings([GSTR2B_CDNR_UNVERIFIED])).toBe('');
});
