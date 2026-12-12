import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, SETTINGS, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';
import type { JvDetail, Tranche } from './types';

const server = setupServer();
const owner = user('owner');
const id = newId(), trancheId = newId(), voucherId = newId();
const tranche: Tranche = { id: trancheId, agreementId: id, lineNo: 1, name: 'Original deposit', kind: 'deposit', amountPaise: 10000000, dueDate: '2026-12-12', requires: [], paidPaise: 0, pendingPaise: 0, payments: [], state: 'due', blockedBy: [] };
const parcel: JvDetail = { id, code: 'JV-RECOVERY', name: 'Fictional recovery parcel', village: 'Kolar', tehsil: null, district: 'Bhopal', khasraNos: '112/1', areaSqft: '43560', shareModel: 'area', ownerShareBps: 4000, depositPaise: 10000000, advancePaise: 0, agreementDate: '2026-12-12', status: 'active', projectId: null, projectCode: null, projectName: null, notes: null, createdBy: owner.id, createdAt: '2026-12-12T10:00:00Z', updatedAt: '2026-12-12T10:00:00Z', landowners: [], tranches: [tranche], approvals: [] };
let sent: Record<string, unknown>[];
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => { server.resetHandlers(); vi.restoreAllMocks(); });
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  setTokens({ accessToken: 'test', refreshToken: 'test' });
  sent = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(owner)),
    http.get('/api/jv/' + id, () => HttpResponse.json(parcel)),
    http.get('/api/jv/tranches/:id/payment-requests/:requestId', () => new HttpResponse(null, { status: 503 })),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find(row => row.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.post('/api/jv/tranches/' + trancheId + '/pay', async ({ request }) => {
      sent.push(await request.json() as Record<string, unknown>);
      return HttpResponse.error();
    }),
  );
});
async function open() {
  await userEvent.click(await screen.findByRole('button', { name: /^(Pay|Check payment)$/ }));
  return screen.findByRole('dialog', { name: 'Pay Original deposit' });
}
async function fill(dialog: HTMLElement) {
  const amount = within(dialog).getByLabelText(/Amount/);
  await userEvent.clear(amount);
  await userEvent.type(amount, '25000');
  await userEvent.selectOptions(within(dialog).getByLabelText('Pay from'), ACCOUNTS.cash.id);
  await userEvent.type(within(dialog).getByLabelText('Narration (optional)'), 'Fictional receipt reference');
}

it('checks an uncertain partial payment with the same request and opens its voucher without another payment', async () => {
  renderApp('/jv/' + id);
  const dialog = await open(); await fill(dialog);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Create payment' }));
  const retry = await within(dialog).findByRole('button', { name: 'Check payment request' });
  expect(sent).toHaveLength(1);
  expect(sent[0]!.requestId).toMatch(/^[\da-f-]{36}$/i);
  expect(within(dialog).getByLabelText(/Amount/).matches(':disabled')).toBe(true);
  expect(within(dialog).getByLabelText('Pay from').matches(':disabled')).toBe(true);
  expect(within(dialog).getByLabelText('Narration (optional)').matches(':disabled')).toBe(true);
  server.use(http.get('/api/jv/tranches/:id/payment-requests/:requestId', () => HttpResponse.json({ voucherId })));
  await userEvent.click(retry);
  const link = await within(dialog).findByRole('link', { name: 'Open voucher' });
  expect(link.getAttribute('href')).toBe('/vouchers/' + voucherId);
  expect(sent).toHaveLength(1);
  expect(within(dialog).queryByRole('button', { name: 'Create payment' })).toBeNull();
  expect(within(dialog).queryByRole('button', { name: 'Check payment request' })).toBeNull();
  expect(dialog.textContent).toContain('Review the voucher');
});

it('keeps a recovery reference across closing without storing the payment fields', async () => {
  renderApp('/jv/' + id);
  let dialog = await open(); await fill(dialog);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Create payment' }));
  await within(dialog).findByRole('button', { name: 'Check payment request' });
  const stored = Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.getItem(sessionStorage.key(i)!)!).join(' ');
  expect(stored).toContain(sent[0]!.requestId);
  for (const sensitive of ['Fictional receipt reference', ACCOUNTS.cash.id, '2500000']) expect(stored).not.toContain(sensitive);
  await userEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]!);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  dialog = await open();
  expect(within(dialog).queryByRole('button', { name: 'Create payment' })).toBeNull();
  expect(within(dialog).queryByLabelText('Narration (optional)')).toBeNull();
  server.use(http.get('/api/jv/tranches/:id/payment-requests/:requestId', () => HttpResponse.json({ voucherId })));
  await userEvent.click(within(dialog).getByRole('button', { name: 'Check payment request' }));
  await within(dialog).findByRole('link', { name: 'Open voucher' });
  expect(sent).toHaveLength(1);
});

it.each([[422, 'TRANCHE_GATED', 'Sign off the diversion order before paying.'], [409, 'JV_CLOSED', 'The agreement is closed.']] as const)('shows a definite %s business refusal and permits correcting a new request', async (status, code, message) => {
  server.use(http.post('/api/jv/tranches/' + trancheId + '/pay', async ({ request }) => {
    sent.push(await request.json() as Record<string, unknown>);
    return HttpResponse.json({ code, message }, { status });
  }));
  renderApp('/jv/' + id);
  const dialog = await open(); await fill(dialog);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Create payment' }));
  expect(await within(dialog).findByText(message)).toBeTruthy();
  expect(within(dialog).getByLabelText(/Amount/).matches(':disabled')).toBe(false);
  expect(within(dialog).queryByRole('button', { name: 'Check payment request' })).toBeNull();
});

it('retries only on request after a safe lookup confirms no voucher, using the original key and fields', async () => {
  renderApp('/jv/' + id);
  const dialog = await open(); await fill(dialog);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Create payment' }));
  const check = await within(dialog).findByRole('button', { name: 'Check payment request' });
  server.use(http.get('/api/jv/tranches/:id/payment-requests/:requestId', () => HttpResponse.json({ voucherId: null })));
  await userEvent.click(check);
  const retry = await within(dialog).findByRole('button', { name: 'Retry payment request' });
  expect(sent).toHaveLength(1);
  expect(within(dialog).getByLabelText(/Amount/).matches(':disabled')).toBe(true);
  server.use(http.post('/api/jv/tranches/' + trancheId + '/pay', async ({ request }) => {
    sent.push(await request.json() as Record<string, unknown>);
    return HttpResponse.json({ voucherId, replayed: true });
  }));
  await userEvent.click(retry);
  await within(dialog).findByRole('link', { name: 'Open voucher' });
  expect(sent[1]).toEqual(sent[0]);
});

it('retains in-memory recovery when the browser cannot save its reference', async () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage unavailable'); });
  renderApp('/jv/' + id);
  const dialog = await open(); await fill(dialog);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Create payment' }));
  await within(dialog).findByRole('button', { name: 'Check payment request' });
  expect(dialog.textContent).toContain('Keep this dialog open');
  expect(sent).toHaveLength(1);
});

it('automatically finds a lost response by reading the request, with no automatic payment retry', async () => {
  let checks = 0;
  server.use(http.get('/api/jv/tranches/:id/payment-requests/:requestId', ({ params }) => {
    checks++;
    expect(params.id).toBe(trancheId);
    expect(params.requestId).toBe(sent[0]!.requestId);
    return HttpResponse.json({ voucherId });
  }));
  renderApp('/jv/' + id);
  const dialog = await open(); await fill(dialog);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Create payment' }));
  const link = await within(dialog).findByRole('link', { name: 'Open voucher' });
  expect(link.getAttribute('href')).toBe('/vouchers/' + voucherId);
  expect(sent).toHaveLength(1);
  expect(checks).toBe(1);
  expect(sessionStorage.length).toBe(0);
});

it('offers recovery for a full pending tranche even when the agreement is closed', async () => {
  const requestId = crypto.randomUUID();
  sessionStorage.setItem(`aghora.jv-payment.${owner.id}.${trancheId}`, requestId);
  server.use(
    http.get('/api/jv/' + id, () => HttpResponse.json({ ...parcel, status: 'closed', tranches: [{ ...tranche, pendingPaise: tranche.amountPaise }] })),
    http.get('/api/jv/tranches/:id/payment-requests/:requestId', () => HttpResponse.json({ voucherId })),
  );
  renderApp('/jv/' + id);
  const dialog = await open();
  expect(await within(dialog).findByRole('link', { name: 'Open voucher' })).toBeTruthy();
  expect(sent).toHaveLength(0);
});

it('ignores a different account’s retained payment reference', async () => {
  sessionStorage.setItem(`aghora.jv-payment.${newId()}.${trancheId}`, crypto.randomUUID());
  renderApp('/jv/' + id);
  const dialog = await open();
  expect(within(dialog).getByRole('button', { name: 'Create payment' })).toBeTruthy();
  expect(within(dialog).queryByRole('button', { name: 'Check payment request' })).toBeNull();
  expect(sent).toHaveLength(0);
});

it('shows a changed-intent conflict without offering a new payment request', async () => {
  server.use(http.post('/api/jv/tranches/' + trancheId + '/pay', async ({ request }) => {
    sent.push(await request.json() as Record<string, unknown>);
    return HttpResponse.json({ code: 'JV_PAYMENT_REQUEST_CHANGED', message: 'This payment request has different details.' }, { status: 409 });
  }));
  renderApp('/jv/' + id);
  const dialog = await open(); await fill(dialog);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Create payment' }));
  expect(await within(dialog).findByText('This payment request has different details.')).toBeTruthy();
  await within(dialog).findByRole('button', { name: 'Check payment request' });
  expect(within(dialog).getByLabelText(/Amount/).matches(':disabled')).toBe(true);
  expect(within(dialog).queryByRole('button', { name: 'Create payment' })).toBeNull();
  expect(sent).toHaveLength(1);
});

it('keeps normal successful creation and closes after creating a draft voucher', async () => {
  server.use(http.post('/api/jv/tranches/' + trancheId + '/pay', async ({ request }) => {
    sent.push(await request.json() as Record<string, unknown>);
    return HttpResponse.json({ voucherId }, { status: 201 });
  }));
  renderApp('/jv/' + id);
  const dialog = await open(); await fill(dialog);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Create payment' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ amountPaise: 2500000, cashBankAccountId: ACCOUNTS.cash.id, narration: 'Fictional receipt reference' });
  expect(sent[0]!.requestId).toMatch(/^[\da-f-]{36}$/i);
  expect(sessionStorage.length).toBe(0);
});

it.each([422, 409])('keeps restored payment fields editable after a definite %s retry refusal', async status => {
  sessionStorage.setItem(`aghora.jv-payment.${owner.id}.${trancheId}`, crypto.randomUUID());
  server.use(
    http.get('/api/jv/tranches/:id/payment-requests/:requestId', () => HttpResponse.json({ voucherId: null })),
    http.post('/api/jv/tranches/' + trancheId + '/pay', async ({ request }) => {
      sent.push(await request.json() as Record<string, unknown>);
      return HttpResponse.json({ code: 'TRANCHE_GATED', message: 'Review the payment conditions.' }, { status });
    }),
  );
  renderApp('/jv/' + id);
  const dialog = await open();
  await within(dialog).findByRole('button', { name: 'Retry payment request' });
  await fill(dialog);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Retry payment request' }));
  await within(dialog).findByText('Review the payment conditions.');
  expect(within(dialog).getByLabelText(/Amount/).matches(':disabled')).toBe(false);
  expect(within(dialog).getByLabelText('Narration (optional)')).toHaveProperty('value', 'Fictional receipt reference');
  expect(within(dialog).getByRole('button', { name: 'Create payment' })).toBeTruthy();
});

it.each(['closed', 'gated', 'fully allocated'] as const)('only checks a restored request when the tranche is %s', async reason => {
  sessionStorage.setItem(`aghora.jv-payment.${owner.id}.${trancheId}`, crypto.randomUUID());
  server.use(
    http.get('/api/jv/' + id, () => HttpResponse.json({ ...parcel, status: reason === 'closed' ? 'closed' : 'active', tranches: [{ ...tranche, ...(reason === 'gated' ? { blockedBy: ['diversion'], requires: ['diversion'] } : {}), ...(reason === 'fully allocated' ? { pendingPaise: tranche.amountPaise } : {}) }] })),
    http.get('/api/jv/tranches/:id/payment-requests/:requestId', () => HttpResponse.json({ voucherId: null })),
  );
  renderApp('/jv/' + id);
  await userEvent.click(await screen.findByRole('button', { name: 'Check payment' }));
  const dialog = await screen.findByRole('dialog', { name: 'Pay Original deposit' });
  await within(dialog).findByText('No voucher found for this request');
  expect(within(dialog).queryByRole('button', { name: 'Retry payment request' })).toBeNull();
  expect(within(dialog).queryByRole('button', { name: 'Create payment' })).toBeNull();
  expect(within(dialog).queryByLabelText(/Amount/)).toBeNull();
  expect(sent).toHaveLength(0);
});

it('does not clear a newer recovery reference when an older closed dialog finishes', async () => {
  const firstId = crypto.randomUUID(), newerId = crypto.randomUUID();
  const key = `aghora.jv-payment.${owner.id}.${trancheId}`;
  sessionStorage.setItem(key, firstId);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let requested = false;
  server.use(http.get('/api/jv/tranches/:id/payment-requests/:requestId', async () => {
    requested = true;
    await held;
    return HttpResponse.json({ voucherId });
  }));
  renderApp('/jv/' + id);
  const dialog = await open();
  await waitFor(() => expect(requested).toBe(true));
  await userEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]!);
  sessionStorage.setItem(key, newerId);
  release();
  await new Promise(resolve => setTimeout(resolve, 30));
  expect(sessionStorage.getItem(key)).toBe(newerId);
});
