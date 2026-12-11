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
    http.get('/api/approvals/inbox', () => HttpResponse.json([voucher, bill])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/users', () => HttpResponse.json([owner, manager, accountant])),
    http.get('/api/settings/:key', () => HttpResponse.json({ key: 'approval.owner_self_approve', value: true })),
  );
});

const card = async (name: RegExp) => within(await screen.findByRole('listitem', { name }));

describe('Approvals inbox', () => {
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
});
