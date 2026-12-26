import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PARTIES, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { InvoiceDetail } from './types';

/** Pass 12, 2.3: the invoice print sums tax by SAC and rate when the invoice has more than one. Fictional figures. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
const accountant = user('accountant');
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(accountant)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key))),
  );
});

const line = (lineNo: number, sac: string, taxablePaise: number) => ({ lineNo, description: `Line ${lineNo} (fictional)`, sac, taxablePaise, gstBps: 1800, cgstPaise: taxablePaise * 0.09, sgstPaise: taxablePaise * 0.09, igstPaise: 0 });

function invoice(lines: InvoiceDetail['lines']): InvoiceDetail {
  const taxable = lines.reduce((s, l) => s + (l.taxablePaise ?? 0), 0);
  return {
    id: newId(), partyId: PARTIES.gstClient.id, partyName: PARTIES.gstClient.name, projectId: PROJECT.id, invoiceDate: '2026-12-11', placeOfSupply: '23', interState: false,
    notes: 'Running bill 1 under BK/26-27/0001', taxablePaise: taxable, cgstPaise: taxable * 0.09, sgstPaise: taxable * 0.09, igstPaise: 0, roundOffPaise: 0, totalPaise: taxable * 1.18,
    status: 'posted', docNo: 'SI/26-27/00007', journalEntryId: newId(), createdBy: accountant.id, createdByName: 'Asha', createdByRole: 'accountant',
    createdAt: '2026-12-11T04:00:00Z', updatedAt: '2026-12-11T04:00:00Z', lines, attachments: [], history: [],
  };
}

async function print(inv: InvoiceDetail) {
  server.use(http.get(`/api/sales-invoices/${inv.id}`, () => HttpResponse.json(inv)));
  const r = renderApp(`/invoices/${inv.id}/print`);
  const doc = await screen.findByRole('article', { name: 'Invoice' });
  await waitFor(() => expect(within(doc).getByText(/12 Arera Colony/)).toBeTruthy());
  return { doc: within(doc), container: r.container, unmount: r.unmount };
}

describe('the tax summary on the invoice print (2.3)', () => {
  it('two SACs show a tax summary; one does not', async () => {
    const two = await print(invoice([line(1, '9954', 480_000), line(2, '9987', 250_000), line(3, '9954', 120_000)]));
    const table = two.doc.getByRole('table', { name: 'Tax summary by SAC and rate' });
    const rows = within(table).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell').map((c) => c.textContent));
    expect(rows).toEqual([
      ['9954', '18%', '₹6,000.00', '₹540.00', '₹540.00', '₹7,080.00'],
      ['9987', '18%', '₹2,500.00', '₹225.00', '₹225.00', '₹2,950.00'],
    ]);
    expectEachMessageOnce(two.container);
    two.unmount();

    const one = await print(invoice([line(1, '9954', 480_000), line(2, '9954', 120_000)]));
    expect(one.doc.queryByRole('table', { name: 'Tax summary by SAC and rate' })).toBeNull();
  });
});
