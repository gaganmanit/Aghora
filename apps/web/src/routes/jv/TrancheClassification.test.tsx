import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { JvDetail, Tranche } from './types';

const server = setupServer(), owner = user('owner');
const id = newId(), trancheId = newId();
const tranche: Tranche = { id: trancheId, agreementId: id, lineNo: 1, name: 'Fictional deposit', kind: 'deposit', amountPaise: 100000, dueDate: '2026-12-12', requires: [], paidPaise: 0, pendingPaise: 0, payments: [], state: 'due', blockedBy: [] };
const parcel: JvDetail = { id, code: 'JV-CLASSIFICATION', name: 'Fictional classification parcel', village: 'Kolar', tehsil: null, district: 'Bhopal', khasraNos: 'FICTIONAL', areaSqft: '1000', shareModel: 'area', ownerShareBps: 4000, depositPaise: 100000, advancePaise: 0, agreementDate: null, status: 'active', projectId: null, projectCode: null, projectName: null, notes: null, createdBy: owner.id, createdAt: '2026-12-12T10:00:00Z', updatedAt: '2026-12-12T10:00:00Z', landowners: [], tranches: [tranche], approvals: [] };
let current: JvDetail, sent: Record<string, unknown>[];
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => { server.resetHandlers(); vi.restoreAllMocks(); });
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); setTokens({ accessToken: 'test', refreshToken: 'test' });
  current = structuredClone(parcel); sent = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(owner)),
    http.get('/api/jv/' + id, () => HttpResponse.json(current)),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.patch('/api/jv/tranches/' + trancheId, async ({ request }) => {
      const body = await request.json() as Record<string, unknown>; sent.push(body);
      current = { ...current, tranches: [{ ...current.tranches[0]!, ...body } as Tranche] };
      return HttpResponse.json(current);
    }),
  );
});
async function open() {
  renderApp('/jv/' + id);
  await userEvent.click(await screen.findByRole('button', { name: 'Edit Fictional deposit' }));
  return screen.findByRole('dialog', { name: 'Edit Fictional deposit' });
}

it.each([50000, 100000])('explains and locks kind after %i paise is posted while allowing metadata changes', async paid => {
  current.tranches[0]!.paidPaise = paid;
  const dialog = await open(), fields = within(dialog);
  expect((fields.getByLabelText('Kind') as HTMLSelectElement).disabled).toBe(true);
  expect(fields.getByText('Payment kind is fixed', { exact: true })).toBeTruthy();
  expect(dialog.textContent).toContain('Reverse every posted payment before changing the kind');
  await userEvent.clear(fields.getByLabelText('Tranche'));
  await userEvent.type(fields.getByLabelText('Tranche'), 'Fictional corrected stage name');
  await userEvent.click(fields.getByRole('button', { name: 'Save tranche' }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ name: 'Fictional corrected stage name', kind: 'deposit', amountPaise: 100000 });
});

it('retains negotiated fields after a concurrent posted-payment conflict and a failed read, then adopts only the saved kind', async () => {
  server.use(http.patch('/api/jv/tranches/' + trancheId, async ({ request }) => {
    sent.push(await request.json() as Record<string, unknown>);
    return HttpResponse.json({ code: 'TRANCHE_KIND_POSTED', message: 'A posted payment fixes this tranche as a refundable deposit. Reverse every posted payment before changing the kind.' }, { status: 409 });
  }));
  const dialog = await open(), fields = within(dialog);
  await userEvent.selectOptions(fields.getByLabelText('Kind'), 'advance');
  await userEvent.clear(fields.getByLabelText('Tranche'));
  await userEvent.type(fields.getByLabelText('Tranche'), 'Fictional negotiated stage');
  await userEvent.clear(fields.getByLabelText(/^Amount/));
  await userEvent.type(fields.getByLabelText(/^Amount/), '1200');
  await userEvent.clear(fields.getByLabelText('Due by'));
  await userEvent.type(fields.getByLabelText('Due by'), '2027-02-01');
  await userEvent.click(fields.getByRole('button', { name: /Title search/ }));
  await userEvent.click(fields.getByRole('button', { name: 'Save tranche' }));
  const review = await fields.findByRole('button', { name: 'Review saved tranche' });
  expect(sent).toHaveLength(1);
  expectEachMessageOnce(dialog);
  expect((fields.getByRole('button', { name: 'Save tranche' }) as HTMLButtonElement).disabled).toBe(true);
  server.use(http.get('/api/jv/' + id, () => new HttpResponse(null, { status: 503 })));
  await userEvent.click(review);
  await waitFor(() => expect((review as HTMLButtonElement).disabled).toBe(false));
  expect((fields.getByLabelText('Tranche') as HTMLInputElement).value).toBe('Fictional negotiated stage');
  expect((fields.getByLabelText('Kind') as HTMLSelectElement).value).toBe('advance');
  expect((fields.getByLabelText('Due by') as HTMLInputElement).value).toBe('2027-02-01');
  expect(sent).toHaveLength(1);
  current.tranches[0]!.paidPaise = 50000;
  server.use(http.get('/api/jv/' + id, () => HttpResponse.json(current)));
  await userEvent.click(review);
  const useKind = await fields.findByRole('button', { name: 'Use saved kind' });
  expect((fields.getByLabelText('Kind') as HTMLSelectElement).value).toBe('advance');
  await userEvent.click(useKind);
  expect((fields.getByLabelText('Kind') as HTMLSelectElement).value).toBe('deposit');
  expect((fields.getByLabelText('Tranche') as HTMLInputElement).value).toBe('Fictional negotiated stage');
  expect((fields.getByLabelText('Due by') as HTMLInputElement).value).toBe('2027-02-01');
  server.use(http.patch('/api/jv/tranches/' + trancheId, async ({ request }) => {
    const body = await request.json() as Record<string, unknown>; sent.push(body);
    return HttpResponse.json({ ...current, tranches: [{ ...current.tranches[0], ...body }] });
  }));
  await userEvent.click(fields.getByRole('button', { name: 'Save tranche' }));
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[1]).toMatchObject({ name: 'Fictional negotiated stage', kind: 'deposit', amountPaise: 120000, dueDate: '2027-02-01', requires: ['title_search'] });
});

it('keeps the kind editable before any payment is posted', async () => {
  current.tranches[0]!.pendingPaise = 50000;
  const dialog = await open(), fields = within(dialog);
  expect((fields.getByLabelText('Kind') as HTMLSelectElement).disabled).toBe(false);
  await userEvent.selectOptions(fields.getByLabelText('Kind'), 'advance');
  await userEvent.click(fields.getByRole('button', { name: 'Save tranche' }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]!.kind).toBe('advance');
});

it('allows deliberate retry after reversal and still explains later ordinary validation errors', async () => {
  server.use(http.patch('/api/jv/tranches/' + trancheId, async ({ request }) => {
    sent.push(await request.json() as Record<string, unknown>);
    return HttpResponse.json({ code: 'TRANCHE_KIND_POSTED', message: 'Reverse every posted payment before changing the kind.' }, { status: 409 });
  }));
  const dialog = await open(), fields = within(dialog);
  await userEvent.selectOptions(fields.getByLabelText('Kind'), 'advance');
  await userEvent.click(fields.getByRole('button', { name: 'Save tranche' }));
  // The saved payment was reversed independently; reviewing is a read, never a save.
  await userEvent.click(await fields.findByRole('button', { name: 'Review saved tranche' }));
  await fields.findByText('No posted payment remains. Review your entries, then save when ready.');
  expect(sent).toHaveLength(1);
  expect((fields.getByLabelText('Kind') as HTMLSelectElement).value).toBe('advance');
  server.use(http.patch('/api/jv/tranches/' + trancheId, async ({ request }) => {
    sent.push(await request.json() as Record<string, unknown>);
    return HttpResponse.json({ code: 'BELOW_PAID', message: 'The amount cannot be less than what is paid or being paid' }, { status: 422 });
  }));
  await userEvent.click(fields.getByRole('button', { name: 'Save tranche' }));
  expect(await fields.findByText('The amount cannot be less than what is paid or being paid')).toBeTruthy();
  expect(sent).toHaveLength(2);
  expect((fields.getByLabelText('Kind') as HTMLSelectElement).value).toBe('advance');
});
