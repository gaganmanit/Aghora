import { CREDIT_NOTE_GST_NOTE, ERROR_MESSAGES } from '@aghora/shared';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { CreditNoteDetail } from './CreditNoteDetailPage';

// Pass 10, 2.2 and 2.7: the sales credit note page; a refusal shows its message once.
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const owner = user('owner');
const note: CreditNoteDetail = {
  id: newId(),
  invoiceId: newId(),
  invoiceNo: 'INV/26-27/00007',
  invoiceDate: '2026-12-20',
  partyId: newId(),
  partyName: 'Verma Developers (fictional)',
  partyGstin: '23AAACV1234K1Z2',
  projectId: newId(),
  noteDate: '2026-12-23',
  reason: 'Agreed credit CR-1: flush doors instead of teak (fictional)',
  placeOfSupply: '23',
  interState: false,
  taxablePaise: 3_000_000,
  cgstPaise: 270_000,
  sgstPaise: 270_000,
  igstPaise: 0,
  totalPaise: 3_540_000,
  status: 'verified',
  docNo: null,
  createdAt: '2026-12-23T05:00:00.000Z',
  createdBy: newId(),
  createdByName: 'Fictional Accountant',
  createdByRole: 'accountant',
  lines: [{ lineNo: 1, description: 'Agreed credit CR-1', sac: '995411', taxablePaise: 3_000_000, gstBps: 1800, cgstPaise: 270_000, sgstPaise: 270_000, igstPaise: 0 }],
  credit: { id: newId(), creditNo: 1, bookingId: newId(), bookingNo: 'BK/26-27/0004' },
  gstNote: CREDIT_NOTE_GST_NOTE,
  history: [],
} as CreditNoteDetail;
const refusal = ERROR_MESSAGES.CREDIT_NOTE_MORE_THAN_INVOICE('₹20,000');

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(owner)),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get(`/api/sales-credit-notes/${note.id}`, () => HttpResponse.json(note)),
    http.post(`/api/sales-credit-notes/${note.id}/approve`, () => HttpResponse.json({ code: 'CREDIT_NOTE_MORE_THAN_INVOICE', message: refusal }, { status: 422 })),
  );
});

it('a credit note over the invoice is refused, its message shown once', async () => {
  const { container } = renderApp(`/credit-notes/${note.id}`);
  expect(await screen.findByRole('heading', { name: 'Credit note (draft)' })).toBeTruthy();
  expect(screen.getByText(CREDIT_NOTE_GST_NOTE)).toBeTruthy();
  await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));
  expect(await screen.findByText(refusal)).toBeTruthy();
  expectEachMessageOnce(container);
});
