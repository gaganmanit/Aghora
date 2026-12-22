import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import type { InboxItem } from '../../components/WorkflowActions';
import { newId, PROJECT, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';

const owner = user('owner');
const manager = user('manager');
const accountant = user('accountant');

const voucher: InboxItem = {
  docType: 'voucher',
  id: newId(),
  status: 'submitted',
  date: '2026-12-09',
  amountPaise: 250000,
  narration: 'Site diesel',
  projectId: PROJECT.id,
  createdBy: manager.id,
  createdAt: '2026-12-09T04:00:00Z',
};
const bill: InboxItem = {
  docType: 'purchase_bill',
  id: newId(),
  status: 'verified',
  date: '2026-12-10',
  amountPaise: 1180000,
  narration: 'Shree Traders',
  projectId: PROJECT.id,
  createdBy: accountant.id,
  createdAt: '2026-12-10T04:00:00Z',
};

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(owner)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([voucher, bill])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/users', () => HttpResponse.json([owner, manager, accountant])),
    http.get('/api/settings/:key', () => HttpResponse.json({ key: 'approval.owner_self_approve', value: true })),
  );
});

const card = async (name: RegExp) => within(await screen.findByRole('listitem', { name }));

describe('Approvals inbox', () => {
  it('routes JV sign-off to the authority evidence review without quick decisions', async () => {
    const approval: InboxItem = { ...voucher, id:newId(), docType:'jv_approval', narration:'Fictional RERA approval' };
    server.use(http.get('/api/approvals/inbox',()=>HttpResponse.json([approval,bill])));
    renderApp('/approvals');
    const row=await card(/JV approval Fictional RERA approval/);
    expect(row.getByRole('link',{name:'Review JV approval'}).getAttribute('href')).toBe('/jv/approvals/'+approval.id);
    expect(row.queryByRole('button',{name:/approve|reject|verify|sign off/i})).toBeNull();
    expect(await (await card(/Purchase bill Shree Traders/)).findByRole('button',{name:'Approve'})).toBeTruthy();
  });

  it('requires scope and rate review before approving or rejecting a work order', async () => {
    const order: InboxItem = { ...bill, id: newId(), docType: 'work_order', narration: 'Ceiling plaster' };
    server.use(http.get('/api/approvals/inbox', () => HttpResponse.json([order, bill])));
    renderApp('/approvals');
    const row = await card(/Work order Ceiling plaster/);
    expect(row.getByRole('link', { name: 'Review work order' }).getAttribute('href')).toBe('/work-orders/' + order.id);
    expect(row.queryByRole('button', { name: /approve|reject|verify/i })).toBeNull();
    expect(await (await card(/Purchase bill Shree Traders/)).findByRole('button', { name: 'Approve' })).toBeTruthy();
  });

  it('routes a submitted repair to its evidence and reviewed version before any decision', async () => {
    const repair: InboxItem = { ...voucher, id: newId(), docType: 'rectification', status: 'submitted',
      amountPaise: 0, narration: 'Landing tile repair' };
    server.use(http.get('/api/approvals/inbox', () => HttpResponse.json([repair, bill])));
    renderApp('/approvals');
    const row = await card(/Fix Landing tile repair/);
    expect(row.getByRole('link', { name: 'Review repair' }).getAttribute('href')).toBe('/snags/fixes/' + repair.id);
    expect(row.queryByRole('button', { name: /approve|reject|accept|send back/i })).toBeNull();
    expect(await (await card(/Purchase bill Shree Traders/)).findByRole('button', { name: 'Approve' })).toBeTruthy();
  });

  it('lists a change waiting on an issued purchase order, to review on the order before deciding', async () => {
    const change: InboxItem = { ...bill, id: newId(), docType: 'purchase_order', status: 'posted', pendingChange: true, changePaise: 1_000_00, narration: 'Change to PO/26-27/00001 (Shree Cement): Slab grew' };
    server.use(http.get('/api/approvals/inbox', () => HttpResponse.json([change, bill])));
    renderApp('/approvals');
    // The bill's ₹11,800 and only the ₹1,000 the change adds, not the order's whole new total.
    expect(await screen.findByText('2 documents worth ₹12,800 waiting for you, oldest first.')).toBeTruthy();
    const row = await card(/Purchase order change Change to PO\/26-27\/00001/);
    expect(row.getByRole('link', { name: 'Review change' }).getAttribute('href')).toBe('/purchase-orders/' + change.id);
    expect(row.getByText('Change waiting')).toBeTruthy();
    expect(row.queryByRole('button', { name: /approve|reject|verify/i })).toBeNull();
  });

  it('lists a voucher and a purchase bill, each linking to its detail screen', async () => {
    renderApp('/approvals');
    const v = await card(/Voucher Site diesel/);
    const b = await card(/Purchase bill Shree Traders/);
    expect(v.getByText('₹2,500.00')).toBeTruthy();
    expect(b.getByText('₹11,800.00')).toBeTruthy();
    expect(b.getByText(/P001 Shivaji Nagar Villa/)).toBeTruthy();
    expect(v.getByRole('link', { name: 'Open voucher' }).getAttribute('href')).toBe(`/vouchers/${voucher.id}`);
    expect(b.getByRole('link', { name: 'Open purchase bill' }).getAttribute('href')).toBe(`/bills/${bill.id}`);
    expect(await v.findByRole('button', { name: 'Verify' })).toBeTruthy();
    expect(v.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('approves a purchase bill through the purchase-bills action URL', async () => {
    let url = '';
    server.use(
      http.post('/api/purchase-bills/:id/:action', ({ request }) => {
        url = new URL(request.url).pathname;
        return HttpResponse.json({});
      }),
    );
    renderApp('/approvals');
    const b = await card(/Purchase bill Shree Traders/);
    await userEvent.click(await b.findByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(url).toBe(`/api/purchase-bills/${bill.id}/approve`));
  });

  it('requires a comment to reject, then sends it', async () => {
    let sent: { url: string; body: unknown } | undefined;
    server.use(
      http.post('/api/vouchers/:id/:action', async ({ request }) => {
        sent = { url: new URL(request.url).pathname, body: await request.json() };
        return HttpResponse.json({});
      }),
    );
    renderApp('/approvals');
    const v = await card(/Voucher Site diesel/);
    await userEvent.click(await v.findByRole('button', { name: 'Reject' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Reject document' }));
    await userEvent.click(dialog.getByRole('button', { name: 'Reject' }));
    expect(dialog.getByText('Enter a reason')).toBeTruthy();
    expect(sent).toBeUndefined();

    await userEvent.type(dialog.getByLabelText('Why is it rejected?'), 'Wrong amount');
    await userEvent.click(dialog.getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(sent).toEqual({ url: `/api/vouchers/${voucher.id}/reject`, body: { comment: 'Wrong amount' } }));
  });

  it('shows the files of a document on demand', async () => {
    server.use(
      http.get(`/api/purchase-bills/${bill.id}`, () =>
        HttpResponse.json({ attachments: [{ id: newId(), filename: 'bill.pdf', mime: 'application/pdf', size: 10, uploadedBy: accountant.id, at: '2026-12-10T04:00:00Z' }] }),
      ),
    );
    renderApp('/approvals');
    const b = await card(/Purchase bill Shree Traders/);
    await userEvent.click(b.getByRole('button', { name: 'Show files' }));
    expect(await b.findByText('bill.pdf')).toBeTruthy();
  });

  it("gives every module's waiting documents one tab per type, with no amount on sign-offs that carry none", async () => {
    const doc = (docType: InboxItem['docType'], narration: string, amountPaise: number): InboxItem => ({ ...voucher, id: newId(), docType, narration, amountPaise });
    const items = [
      voucher,
      bill,
      doc('ra_bill', 'Ramesh Civil Works RA bill 2', 2_94_500),
      doc('dpr', 'RV daily report', 0),
      doc('measurement', 'MB brickwork', 52_920_00),
      doc('qa_inspection', 'RCC footing', 0),
      doc('stock_audit', 'Cement count', 7_820_00),
      doc('stock_transfer', 'Cement to P-103', 0),
      doc('wastage', 'Cement bags burst', 4_600_00),
      doc('quotation', 'Smart tier for Mr Verma', 39_83_09_000),
      doc('jv_approval', 'TNCP layout', 0),
    ];
    server.use(http.get('/api/approvals/inbox', () => HttpResponse.json(items)));
    renderApp('/approvals');
    const tabs = (await screen.findAllByRole('tab')).map((t) => t.textContent!.replace(/\d+$/, ''));
    expect(tabs).toEqual(['All', 'Vouchers', 'Bills', 'Measurements', 'RA bills', 'Daily reports', 'Stock audits', 'Transfers', 'Wastage', 'Inspections', 'Quotations', 'JV approvals']);
    expect(new Set(tabs).size).toBe(tabs.length);
    expect((await card(/RA bill.*Ramesh Civil Works/)).getByText('₹2,945.00')).toBeTruthy();
    expect((await card(/Daily report.*RV daily report/)).queryByText('₹0.00')).toBeNull();
    expect((await card(/Stock transfer.*Cement to P-103/)).queryByText('₹0.00')).toBeNull();
  });
});
