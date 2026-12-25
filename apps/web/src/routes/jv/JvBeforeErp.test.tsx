import { PAID_BEFORE_ERP_NOTE } from '@aghora/shared';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { JvDetail, Tranche } from './types';

// Pass 11, 2.6 (research J2): a land payment made before the ERP, on the agreement page.
const server = setupServer(), owner = user('owner');
const id = newId(), trancheId = newId();
const tranche: Tranche = {
  id: trancheId, agreementId: id, lineNo: 1, name: 'Fictional land advance', kind: 'advance', amountPaise: 50_000_000, dueDate: '2026-12-15',
  requires: ['title_search'], paidPaise: 50_000_000, pendingPaise: 0, payments: [], state: 'paid', blockedBy: ['title_search'],
  beforeErp: { amountPaise: 50_000_000, paidOn: '2026-11-15', reference: 'Cheque 004512', openingNo: 'OB/26-27/1', posted: true },
};
const parcel: JvDetail = {
  id, code: 'JV-OLD', name: 'Fictional old parcel', village: 'Kolar', tehsil: null, district: 'Bhopal', khasraNos: 'FICTIONAL', areaSqft: '1000', shareModel: 'area',
  ownerShareBps: 4000, depositPaise: 0, advancePaise: 50_000_000, agreementDate: null, status: 'active', projectId: newId(), projectCode: 'DEV-1', projectName: 'Fictional towers',
  notes: null, createdBy: owner.id, createdAt: '2026-12-12T10:00:00Z', updatedAt: '2026-12-12T10:00:00Z', landowners: [], tranches: [tranche], approvals: [],
};
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'test', refreshToken: 'test' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(owner)),
    http.get('/api/jv/' + id, () => HttpResponse.json(parcel)),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get(`/api/projects/${parcel.projectId}/rera-account`, () => HttpResponse.json({ code: 'NOT_A_DEVELOPMENT_PROJECT', message: 'Only a development project has a RERA account.' }, { status: 404 })),
    http.get(`/api/projects/${parcel.projectId}/rera-quarter`, () => HttpResponse.json({ code: 'NOT_A_DEVELOPMENT_PROJECT', message: 'Only a development project has a RERA account.' }, { status: 404 })),
  );
});

it('the tranche reads Paid before the ERP, with approvals not checked', async () => {
  renderApp('/jv/' + id);
  const row = (await screen.findByText('Fictional land advance')).closest('li')!;
  expect(within(row).getByText('Paid before the ERP: Cheque 004512, 15 Nov 2026')).toBeTruthy();
  expect(within(row).getByText(PAID_BEFORE_ERP_NOTE)).toBeTruthy();
  // Not removable: the opening holds a payment against it.
  expect(within(row).queryByRole('button', { name: 'Remove Fictional land advance' })).toBeNull();
  expectEachMessageOnce(document.body);
});
