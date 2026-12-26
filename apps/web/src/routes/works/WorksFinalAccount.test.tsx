import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { serveBookingShell, worksBooking, worksFinalAccountData } from './billFixtures';
import type { WorksBookingDetail, WorksFinalAccountData } from './billTypes';

/** Pass 12, 2.4: the final account by trade on the booking page, and its print. Fictional names and rates. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

let b: WorksBookingDetail;
let fa: WorksFinalAccountData;
let saved: unknown = null;
function serve(role: 'owner' | 'manager' | 'accountant' = 'manager') {
  serveBookingShell(server, b, role);
  server.use(
    http.get('/api/dms/documents', () => HttpResponse.json([])),
    http.get(`/api/bookings/${b.id}/works-final-account`, () => HttpResponse.json(fa)),
    http.put(`/api/bookings/${b.id}/works-final-account`, async ({ request }) => {
      saved = await request.json();
      return HttpResponse.json(fa);
    }),
  );
}
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  b = worksBooking({ stage: 'booked', billing: { mode: 'stages', canChange: false, lockedBy: 'The Start of work stage is already demanded' } });
  fa = worksFinalAccountData({}, b.id);
  saved = null;
});

const card = async () => screen.findByRole('region', { name: 'Final account by trade' });
const figure = (c: HTMLElement, label: string) => within(c).getByText(label, { selector: 'dt' }).nextElementSibling!.textContent;

describe('the final account by trade (2.4)', () => {
  it('lines by trade with final quantity, billed and balance', async () => {
    serve();
    const { container } = renderApp(`/bookings/${b.id}`);
    const c = await card();
    const painting = await within(c).findByRole('list', { name: 'Painting' });
    const [paint] = within(painting).getAllByRole('listitem');
    expect(figure(paint!, 'Agreed')).toBe('1,000 sq ft');
    expect(figure(paint!, 'Measured')).toBe('920 sq ft');
    expect(figure(paint!, 'Final')).toBe('920 sq ft');
    expect(figure(paint!, 'Amount')).toBe('₹11,040.00');
    expect(within(c).getByRole('list', { name: 'Flooring and tiling' })).toBeTruthy();
    expect(figure(c, 'Value before GST')).toBe('₹38,040.00');
    expect(figure(c, 'Billed before GST')).toBe('₹39,000.00');
    expect(figure(c, 'Received')).toBe('₹40,000.00');
    expect(figure(c, 'Balance')).toBe('₹4,887.20');
    expect(within(c).getByText('Draft')).toBeTruthy();

    // The final quantity can be lowered line by line.
    await userEvent.click(within(c).getByRole('button', { name: 'Edit final quantities' }));
    const dialog = await screen.findByRole('dialog', { name: 'Final quantities' });
    const qty = within(dialog).getByLabelText('Line 1 final quantity');
    await userEvent.clear(qty);
    await userEvent.type(qty, '900');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await screen.findByText('Final quantities saved');
    expect(saved).toEqual({ lines: [{ jobLineId: fa.lines[0]!.jobLineId, finalQty: '900', note: null }, { jobLineId: fa.lines[1]!.jobLineId, finalQty: '600', note: null }], note: null });
    expectEachMessageOnce(container);
  });

  it('a credit due names the credit notes', async () => {
    serve();
    const { container, unmount } = renderApp(`/bookings/${b.id}`);
    let c = await card();
    expect(await within(c).findByText('₹960.00 was billed above the final measurement, before GST. Signing raises credit notes for it as drafts.')).toBeTruthy();
    expectEachMessageOnce(container);
    unmount();

    const invoiceId = newId();
    fa = worksFinalAccountData({ status: 'signed', saved: true, signedOn: '2026-12-24', snapshot: fa.current, creditNotes: [{ id: newId(), docNo: null, status: 'draft', noteDate: '2026-12-24', taxablePaise: 96_000, totalPaise: 113_280, invoiceId, invoiceNo: 'SI/26-27/00012' }] }, b.id);
    serve();
    const again = renderApp(`/bookings/${b.id}`);
    c = await card();
    expect(await within(c).findByText('Signed on 24 Dec 2026')).toBeTruthy();
    const notes = within(c).getByRole('list', { name: 'Credit notes from this final account' });
    expect(within(notes).getByRole('listitem').textContent).toBe('Credit note on invoice SI/26-27/00012: ₹1,132.80, draft');
    expect(within(c).queryByRole('button', { name: 'Edit final quantities' })).toBeNull();
    expectEachMessageOnce(again.container);
  });

  it('a balance due reads settled only at zero', async () => {
    fa = worksFinalAccountData({ status: 'signed', saved: true, signedOn: '2026-12-24', settled: true }, b.id);
    fa = { ...fa, current: { ...fa.current, toBillPaise: 0, balancePaise: 0 }, snapshot: fa.current };
    serve();
    renderApp(`/bookings/${b.id}`);
    const c = await card();
    expect(await within(c).findByText('Settled')).toBeTruthy();
  });

  it('review I-2 and I-3: an extra not yet demanded is named, the round-off shows, and the extras signing demanded are listed', async () => {
    fa = worksFinalAccountData({ extrasToDemand: [{ id: newId(), extraNo: 1, description: 'Grill painting (fictional)', amountPaise: 500_000 }] }, b.id);
    fa = { ...fa, current: { ...fa.current, toBillPaise: 404_000, roundOffPaise: 24, totalPaise: 4_488_744 } };
    serve();
    const { container, unmount } = renderApp(`/bookings/${b.id}`);
    let c = await card();
    expect(await within(c).findByText('₹4,040.00 of work is not billed yet, before GST. Signing raises a final bill for it as a draft. Agreed extra 1 is not demanded yet: signing demands it as a draft too.')).toBeTruthy();
    expect(figure(c, 'Rounding on the invoices')).toBe('₹0.24');
    expect(figure(c, 'Total')).toBe('₹44,887.44');
    expectEachMessageOnce(container);
    unmount();

    const invoiceId = newId();
    fa = worksFinalAccountData({ status: 'signed', saved: true, signedOn: '2026-12-24', extraDemands: [{ extraId: newId(), extraNo: 1, description: 'Grill painting (fictional)', invoiceId, invoiceNo: null, invoiceStatus: 'draft', taxablePaise: 500_000, totalPaise: 590_000 }] }, b.id);
    fa = { ...fa, snapshot: fa.current };
    serve();
    renderApp(`/bookings/${b.id}`);
    c = await card();
    const demands = await within(c).findByRole('list', { name: 'Extras demanded on signing' });
    expect(within(demands).getByRole('listitem').textContent).toBe('Extra 1 (Grill painting (fictional)): ₹5,900.00 with GST, draft. Open the invoice');
  });

  it('Pass 13 T-1: an old invoice in the approved opening waits for the owner, who checks it once with a reason', async () => {
    const rowId = newId();
    let posted: unknown = null;
    const old = { openingRowId: rowId, docNo: 'B-7', docDate: '2026-11-01', amountPaise: 236_000, openingPosted: true, checked: null };
    fa = worksFinalAccountData({ oldInvoices: [old] }, b.id);
    serve('owner');
    server.use(
      http.post(`/api/bookings/${b.id}/works-final-account/old-invoices/check`, async ({ request }) => {
        posted = await request.json();
        fa = { ...fa, oldInvoices: [{ ...old, checked: { reason: 'Boundary wall, a separate job (fictional)', byName: 'Gaggan (fictional)', at: '2026-12-26T06:00:00.000Z' } }] };
        return HttpResponse.json(fa);
      }),
    );
    const { container } = renderApp(`/bookings/${b.id}`);
    const c = await card();
    const list = await within(c).findByRole('region', { name: 'Old invoices from before the ERP' });
    expect(within(list).getByText(/This job was booked before the opening date/).textContent).toBe(
      'This job was booked before the opening date, and the opening holds an old invoice of this client for this site. The final account cannot tell what work it billed, so it does not count it as billed.',
    );
    expect(within(list).getByRole('listitem').textContent).toBe('Invoice B-7 of 1 Nov 2026: ₹2,360.00 still due when the ERP started. Not checked yet: the owner checks it before the account is signed.');
    await userEvent.click(within(list).getByRole('button', { name: 'Check old invoices' }));
    const dialog = await screen.findByRole('dialog', { name: 'Check the old invoices' });
    expect(within(dialog).getByText('Invoice B-7 of 1 Nov 2026, ₹2,360.00')).toBeTruthy();
    const save = within(dialog).getByRole('button', { name: 'Record the check' });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(within(dialog).getByLabelText('Why does signing not bill this work again?'), 'Boundary wall, a separate job (fictional)');
    await userEvent.click(save);
    await screen.findByText('Old invoices checked');
    expect(posted).toEqual({ openingRowIds: [rowId], reason: 'Boundary wall, a separate job (fictional)', requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    const after = await within(c).findByText(/Checked by Gaggan/);
    expect(after.closest('li')!.textContent).toBe('Invoice B-7 of 1 Nov 2026: ₹2,360.00 still due when the ERP started. Checked by Gaggan (fictional) on 26 Dec 2026: "Boundary wall, a separate job (fictional)". Signing does not wait for it.');
    expect(within(c).queryByRole('button', { name: 'Check old invoices' })).toBeNull();
    expectEachMessageOnce(container);
  });

  it('Pass 13 T-1: a manager sees the old invoice but cannot check it; one in an opening not approved is corrected there', async () => {
    fa = worksFinalAccountData({
      oldInvoices: [
        { openingRowId: newId(), docNo: 'B-7', docDate: '2026-11-01', amountPaise: 236_000, openingPosted: true, checked: null },
        { openingRowId: newId(), docNo: null, docDate: null, amountPaise: 118_000, openingPosted: false, checked: null },
      ],
    }, b.id);
    serve('manager');
    renderApp(`/bookings/${b.id}`);
    const c = await card();
    const list = await within(c).findByRole('region', { name: 'Old invoices from before the ERP' });
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Invoice B-7 of 1 Nov 2026: ₹2,360.00 still due when the ERP started. Not checked yet: the owner checks it before the account is signed.',
      'Invoice with no number: ₹1,180.00 still due when the ERP started. The opening is not approved yet: correct this row there before signing, as a stage demanded before the ERP or on its own site.',
    ]);
    expect(within(list).getByText(/old invoices of this client for this site/)).toBeTruthy();
    expect(within(list).queryByRole('button', { name: 'Check old invoices' })).toBeNull();
  });

  it('a works job whose signed quotation is not recorded yet still has it', async () => {
    b = { ...b, stage: 'pre_booking' };
    serve('accountant');
    renderApp(`/bookings/${b.id}`);
    const c = await card();
    expect(await within(c).findByRole('list', { name: 'Painting' })).toBeTruthy();
    expect(within(c).queryByRole('button', { name: 'Mark signed' })).toBeNull();
  });

  it('390 px: one card per line', async () => {
    vi.stubGlobal('innerWidth', 390);
    serve();
    const { container } = renderApp(`/bookings/${b.id}`);
    const c = await card();
    await within(c).findByRole('list', { name: 'Painting' });
    expect(within(c).getAllByRole('listitem')).toHaveLength(2);
    expect(c.querySelector('table')).toBeNull();
    expect(c.innerHTML).not.toMatch(/min-w-\[/);
    expectEachMessageOnce(container);
  });

  it('the print groups the lines by trade, with two signature lines', async () => {
    serve();
    renderApp(`/bookings/${b.id}/works-final-account/print`);
    const doc = await screen.findByRole('article', { name: 'Final account by trade' });
    expect(within(doc).getAllByTestId('signature-line')).toHaveLength(2);
    expect(within(doc).getByRole('table', { name: 'Painting' })).toBeTruthy();
    expect(within(doc).getByRole('table', { name: 'Flooring and tiling' })).toBeTruthy();
    expect(within(doc).getByText(/A credit note from the final account and its month: CA to confirm\./)).toBeTruthy();
  });
});
