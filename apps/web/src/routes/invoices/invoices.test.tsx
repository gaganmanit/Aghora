import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PARTIES, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { renderApp, renderWithQuery } from '../../test-utils';
import { InvoiceForm } from './InvoiceForm';
import type { InvoiceDetail } from './types';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key))),
  );
});

function total(panel: string, label: string): string {
  return within(screen.getByRole('region', { name: panel })).getByText(label).nextElementSibling!.textContent!;
}

describe('Invoice entry', () => {
  it('works out GST live (₹10,00,000 @ 18%: CGST + SGST in-state, IGST elsewhere), warns of a milestone held by quality, and posts the draft', async () => {
    let posted: Record<string, unknown> | undefined;
    server.use(
      http.post('/api/sales-invoices', async ({ request }) => {
        posted = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id: newId(), lines: [] }, { status: 201 });
      }),
      http.get('/api/quality/milestones', () => HttpResponse.json([{ milestone: 'Plinth', blocked: true }])),
      http.get('/api/quality/gate', ({ request }) => {
        const m = new URL(request.url).searchParams.get('milestone');
        const blocked = m === 'Plinth';
        return HttpResponse.json({ projectId: PROJECT.id, milestone: m, blocked, reasons: blocked ? ['QI/26-27/0001 (RCC footing, Grid A1-A4) failed on 2026-12-01: 2 checks need rework and a passing re-inspection'] : [], failures: [] });
      }),
    );
    const onSaved = vi.fn();
    renderWithQuery(<InvoiceForm onSaved={onSaved} />);
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Client' }), PARTIES.gstClient.id);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Project' }), PROJECT.id);
    await userEvent.type(screen.getByLabelText('Line 1 description'), 'Running bill 1: RCC work up to plinth');
    expect((screen.getByLabelText('Line 1 SAC') as HTMLInputElement).value).toBe('9954');
    await userEvent.type(screen.getByLabelText('Line 1 taxable value'), '10,00,000');

    expect(total('Invoice totals', 'Taxable value')).toBe('₹10,00,000.00');
    expect(total('Invoice totals', 'CGST')).toBe('₹90,000.00');
    expect(total('Invoice totals', 'SGST')).toBe('₹90,000.00');
    expect(total('Invoice totals', 'Invoice total')).toBe('₹11,80,000.00');

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Place of supply' }), '27');
    expect(total('Invoice totals', 'IGST')).toBe('₹1,80,000.00');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Place of supply' }), '23');
    await userEvent.type(screen.getByRole('combobox', { name: 'Billing milestone' }), 'Plinth');
    expect(await screen.findByText('Quality holds milestone “Plinth”')).toBeTruthy();
    expect(screen.getByText(/QI\/26-27\/0001 \(RCC footing/)).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(posted).toEqual({
      partyId: PARTIES.gstClient.id,
      projectId: PROJECT.id,
      invoiceDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      placeOfSupply: '23',
      milestone: 'Plinth',
      notes: null,
      lines: [{ description: 'Running bill 1: RCC work up to plinth', sac: '9954', taxablePaise: 100_000_000, gstBps: 1800 }],
    });
  });
});

const accountant = user('accountant');

function invoice(over: Partial<InvoiceDetail> = {}): InvoiceDetail {
  return {
    id: newId(),
    partyId: PARTIES.gstClient.id,
    partyName: PARTIES.gstClient.name,
    projectId: PROJECT.id,
    invoiceDate: '2026-12-11',
    placeOfSupply: '23',
    interState: false,
    notes: null,
    taxablePaise: 100_000_000,
    cgstPaise: 9_000_000,
    sgstPaise: 9_000_000,
    igstPaise: 0,
    roundOffPaise: 0,
    totalPaise: 118_000_000,
    status: 'posted',
    docNo: 'SI/26-27/00001',
    journalEntryId: newId(),
    createdBy: accountant.id,
    createdByName: 'Asha',
    createdByRole: 'accountant',
    createdAt: '2026-12-11T04:00:00Z',
    updatedAt: '2026-12-11T04:00:00Z',
    lines: [
      { lineNo: 1, description: 'Running bill 1', sac: '9954', taxablePaise: 100_000_000, gstBps: 1800, cgstPaise: 9_000_000, sgstPaise: 9_000_000, igstPaise: 0 },
    ],
    attachments: [],
    history: [],
    ...over,
  };
}

describe('Invoice place of supply', () => {
  it('defaults to the chosen project\'s state, falling back to the company state', async () => {
    const mh = { ...PROJECT, id: newId(), code: 'P002', name: 'Pune Tower', stateCode: '27' };
    server.use(http.get('/api/projects', () => HttpResponse.json([PROJECT, mh])));
    renderWithQuery(<InvoiceForm onSaved={vi.fn()} />);
    const pos = (await screen.findByRole('combobox', { name: 'Place of supply' })) as HTMLSelectElement;
    expect(pos.value).toBe('23');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Project' }), mh.id);
    expect(pos.value).toBe('27');
    expect(total('Invoice totals', 'IGST')).toBeTruthy();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Project' }), PROJECT.id);
    expect(pos.value).toBe('23');
  });
});

describe('Invoice print', () => {
  beforeEach(() => {
    server.use(http.get('/api/me', () => HttpResponse.json(accountant)));
  });

  it('the invoice page shows the totals and links to the print view', async () => {
    const inv = invoice();
    server.use(http.get(`/api/sales-invoices/${inv.id}`, () => HttpResponse.json(inv)));
    renderApp(`/invoices/${inv.id}`);
    expect(await screen.findByRole('heading', { name: 'Sales invoice SI/26-27/00001' })).toBeTruthy();
    expect(total('Invoice totals', 'Invoice total')).toBe('₹11,80,000.00');
    expect(screen.getByRole('link', { name: 'Print tax invoice' }).getAttribute('href')).toBe(`/invoices/${inv.id}/print`);
  });

  it('prints a posted invoice as a tax invoice with GSTINs, the tax split and the amount in words', async () => {
    const inv = invoice();
    server.use(http.get(`/api/sales-invoices/${inv.id}`, () => HttpResponse.json(inv)));
    renderApp(`/invoices/${inv.id}/print`);
    const doc = await screen.findByRole('article', { name: 'Invoice' });
    await waitFor(() => expect(within(doc).getByText(/12 Arera Colony/)).toBeTruthy());
    const page = within(doc);
    expect(page.getByRole('heading', { name: 'Aghora Buildcon' })).toBeTruthy();
    expect(page.getByText('Tax Invoice')).toBeTruthy();
    expect(page.getByText('GSTIN: 23AAAFA1234B1Z9')).toBeTruthy();
    expect(page.getByText(`GSTIN: ${PARTIES.gstClient.gstin}`)).toBeTruthy();
    expect(page.getByText('SI/26-27/00001')).toBeTruthy();
    expect(page.getByRole('columnheader', { name: 'CGST' })).toBeTruthy();
    expect(page.getByRole('columnheader', { name: 'SGST' })).toBeTruthy();
    expect(page.queryByRole('columnheader', { name: 'IGST' })).toBeNull();
    expect(page.getByText('Grand total').nextElementSibling!.textContent).toBe('₹11,80,000.00');
    expect(page.getByText('Rupees Eleven Lakh Eighty Thousand Only')).toBeTruthy();
    expect(page.queryByText(/not a tax invoice/)).toBeNull();
    // CGST Rule 46: the supplier's address and the reverse-charge statement.
    const header = within(page.getByRole('heading', { name: 'Aghora Buildcon' }).parentElement!);
    expect(header.getByText(/Plot 7, Shivaji Nagar/).textContent).toBe('Plot 7, Shivaji Nagar\nBhopal 462016');
    expect(page.getByText('Tax payable on reverse charge: No')).toBeTruthy();
  });

  it('prints no supplier address line while the company address is not set', async () => {
    const inv = invoice();
    const unset = SETTINGS.map((s) => (s.key === 'company.address' ? { ...s, value: '' } : s));
    server.use(
      http.get(`/api/sales-invoices/${inv.id}`, () => HttpResponse.json(inv)),
      http.get('/api/settings', () => HttpResponse.json(unset)),
    );
    renderApp(`/invoices/${inv.id}/print`);
    const page = within(await screen.findByRole('article', { name: 'Invoice' }));
    expect(page.queryByText(/Plot 7/)).toBeNull();
    expect(page.getByText('Tax payable on reverse charge: No')).toBeTruthy();
  });

  it('prints a posted zero-rate invoice without a company GSTIN as Bill of Supply', async () => {
    const inv = invoice({
      recipientName: 'Original buyer',
      cgstPaise: 0,
      sgstPaise: 0,
      totalPaise: 100_000_000,
      lines: [{ lineNo: 1, description: 'Construction work', sac: '9954', taxablePaise: 100_000_000, gstBps: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 }],
    });
    server.use(
      http.get(`/api/sales-invoices/${inv.id}`, () => HttpResponse.json(inv)),
      http.get('/api/settings', () => HttpResponse.json(SETTINGS.filter((s) => s.key !== 'company.gstin'))),
    );
    renderApp(`/invoices/${inv.id}/print`);
    const page = within(await screen.findByRole('article', { name: 'Invoice' }));
    expect(page.getByText('Bill of Supply')).toBeTruthy();
    expect(page.queryByText('Tax Invoice')).toBeNull();
    expect(page.queryByText(/DRAFT/)).toBeNull();
    expect(page.getByText('Original buyer')).toBeTruthy();
    expect(page.getByText('Grand total').nextElementSibling!.textContent).toBe('₹10,00,000.00');
  });

  it('keeps an unposted zero-rate invoice marked as a draft without a company GSTIN', async () => {
    const inv = invoice({ status: 'draft', cgstPaise: 0, sgstPaise: 0, totalPaise: 100_000_000,
      lines: [{ lineNo: 1, description: 'Construction work', sac: '9954', taxablePaise: 100_000_000, gstBps: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 }],
    });
    server.use(
      http.get(`/api/sales-invoices/${inv.id}`, () => HttpResponse.json(inv)),
      http.get('/api/settings', () => HttpResponse.json(SETTINGS.filter((s) => s.key !== 'company.gstin'))),
    );
    renderApp(`/invoices/${inv.id}/print`);
    const page = within(await screen.findByRole('article', { name: 'Invoice' }));
    expect(page.getByText('Draft invoice')).toBeTruthy();
    expect(page.queryByText('Bill of Supply')).toBeNull();
    expect(page.getAllByText('DRAFT – not a tax invoice').length).toBeGreaterThan(0);
  });

  it('marks a draft "DRAFT – not a tax invoice" (inter-state: IGST)', async () => {
    const inv = invoice({
      status: 'draft',
      docNo: null,
      journalEntryId: null,
      interState: true,
      placeOfSupply: '27',
      taxablePaise: 1_000_050,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 180_009,
      roundOffPaise: 41,
      totalPaise: 1_180_100,
      lines: [{ lineNo: 1, description: 'Extra work', sac: '9954', taxablePaise: 1_000_050, gstBps: 1800, cgstPaise: 0, sgstPaise: 0, igstPaise: 180_009 }],
    });
    server.use(http.get(`/api/sales-invoices/${inv.id}`, () => HttpResponse.json(inv)));
    renderApp(`/invoices/${inv.id}/print`);
    const page = within(await screen.findByRole('article', { name: 'Invoice' }));
    expect(page.getAllByText('DRAFT – not a tax invoice').length).toBeGreaterThan(0);
    expect(page.queryByText('Tax Invoice')).toBeNull();
    expect(page.getByRole('columnheader', { name: 'IGST' })).toBeTruthy();
    expect(page.getByText('Round off').nextElementSibling!.textContent).toBe('₹0.41');
    expect(page.getByText('Rupees Eleven Thousand Eight Hundred One Only')).toBeTruthy();
  });

  it('renders nothing of the invoice until the parties have loaded', async () => {
    const inv = invoice();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    server.use(
      http.get(`/api/sales-invoices/${inv.id}`, () => HttpResponse.json(inv)),
      http.get('/api/parties', async () => {
        await gate;
        return HttpResponse.json(Object.values(PARTIES));
      }),
    );
    renderApp(`/invoices/${inv.id}/print`);
    expect(await screen.findByText('Loading…')).toBeTruthy();
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.queryByRole('article', { name: 'Invoice' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Print' })).toBeNull();
    release();
    const doc = await screen.findByRole('article', { name: 'Invoice' });
    expect(within(doc).getByText(`GSTIN: ${PARTIES.gstClient.gstin}`)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Print' })).toBeTruthy();
  });

  it('shows an error, not the invoice, when the parties fail to load', async () => {
    const inv = invoice();
    server.use(
      http.get(`/api/sales-invoices/${inv.id}`, () => HttpResponse.json(inv)),
      http.get('/api/parties', () => HttpResponse.json({ code: 'BOOM', message: 'Parties are down' }, { status: 500 })),
    );
    renderApp(`/invoices/${inv.id}/print`);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('article', { name: 'Invoice' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Print' })).toBeNull();
  });

  it('prints the posted recipient snapshot, not the live party', async () => {
    const inv = invoice({
      recipientName: 'Verma Developers Pvt Ltd',
      recipientGstin: '23AAACV9999K1Z2',
      recipientStateCode: '23',
      recipientAddress: '99 Old Address, Bhopal',
    });
    server.use(http.get(`/api/sales-invoices/${inv.id}`, () => HttpResponse.json(inv)));
    renderApp(`/invoices/${inv.id}/print`);
    const page = within(await screen.findByRole('article', { name: 'Invoice' }));
    expect(page.getByText('Verma Developers Pvt Ltd')).toBeTruthy();
    expect(page.getByText('GSTIN: 23AAACV9999K1Z2')).toBeTruthy();
    expect(page.getByText(/99 Old Address/)).toBeTruthy();
    expect(page.queryByText(/12 Arera Colony/)).toBeNull();
    expect(page.queryByText(`GSTIN: ${PARTIES.gstClient.gstin}`)).toBeNull();
  });
});

describe('Invoice approval without a company GSTIN', () => {
  it('shows the server refusal (COMPANY_GSTIN_MISSING) and leaves the invoice as it was', async () => {
    const owner = user('owner');
    const inv = invoice({ status: 'verified', docNo: null, journalEntryId: null });
    const message = "This invoice charges GST but the company's GSTIN is not set. The owner must enter it in Settings before the invoice can be approved.";
    server.use(
      http.get('/api/me', () => HttpResponse.json(owner)),
      http.get(`/api/sales-invoices/${inv.id}`, () => HttpResponse.json(inv)),
      http.post(`/api/sales-invoices/${inv.id}/approve`, () =>
        HttpResponse.json({ code: 'COMPANY_GSTIN_MISSING', message }, { status: 422 }),
      ),
    );
    renderApp(`/invoices/${inv.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(message);
    expect(screen.getByRole('heading', { name: 'Sales invoice (draft)' })).toBeTruthy();
  });
});
