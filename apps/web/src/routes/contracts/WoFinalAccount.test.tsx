import { TDS_SECTION_393_NOTE } from '@aghora/shared';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { WoFinalAccountData } from './WoFinalAccount';

// Pass 10, 3.3 (research C1): the contractor's final account, to print and sign.
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const ID = newId();
const FINAL: WoFinalAccountData = {
  id: ID, docNo: 'WO/26-27/00007', title: 'Fictional RCC frame', workStatus: 'open',
  contractorId: newId(), contractorName: 'Verma Constructions (fictional)', contractorPan: 'ABCPV1234K',
  projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, woDate: '2026-12-01', asOf: '2026-12-24',
  contractValuePaise: 24_000_000, workValuePaise: 12_000_000, billedPaise: 12_000_000, billCount: 1,
  tdsPaise: 120_000, tdsLabel: `Contractor: individual / HUF, 1% (${TDS_SECTION_393_NOTE})`,
  paidPaise: 0, payablePaise: 4_280_000, retentionHeldPaise: 600_000, retentionNote: 'Retention release follows its own check.',
  advanceAgreedPaise: 10_000_000, advanceGivenPaise: 10_000_000, advanceRecoveredPaise: 7_000_000, advanceOutstandingPaise: 3_000_000,
  unlinkedAdvance: false, unlinkedAdvancePaise: 0, advanceNote: null,
  openRecoveries: [], openRecoveriesPaise: 0, openSnags: [], materialOverNorm: [],
  ledger: { payablePaise: 4_280_000, retentionPaise: 600_000, advancePaise: 3_000_000, netPaise: 1_880_000, differencePaise: 0 },
  toAcknowledgePaise: 3_000_000, closeReason: null, closedAt: null, closeAckPaise: null,
};
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get(`/api/work-orders/${ID}/final-account`, () => HttpResponse.json(FINAL)),
  );
});

it("print has the contractor's signature line", async () => {
  const { container } = renderApp(`/work-orders/${ID}/final-account`);
  const doc = await screen.findByRole('article', { name: 'Final account' });
  expect(within(doc).getByText('WO/26-27/00007')).toBeTruthy();
  const figures = within(doc).getByRole('table', { name: 'Final account figures' });
  expect(within(figures).getByText('Advance outstanding')).toBeTruthy();
  expect(within(figures).getByText('₹30,000.00')).toBeTruthy();
  expect(within(doc).getByText('Retention release follows its own check.')).toBeTruthy();
  expect(within(doc).getByText("Contractor's signature")).toBeTruthy();
  expect(within(doc).getByText('For Aghora Buildcon')).toBeTruthy();
  expectEachMessageOnce(container);
});

it('TDS shows the 393 note', async () => {
  renderApp(`/work-orders/${ID}/final-account`);
  const doc = await screen.findByRole('article', { name: 'Final account' });
  expect(within(doc).getByText(new RegExp(`TDS deducted: .*${TDS_SECTION_393_NOTE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))).toBeTruthy();
});

it('an advance naming no order cannot be checked', async () => {
  server.use(http.get(`/api/work-orders/${ID}/final-account`, () => HttpResponse.json({ ...FINAL, unlinkedAdvance: true, advanceNote: 'Cannot check: an advance was paid without naming a work order. Link it from Pay advance first.' })));
  const { container } = renderApp(`/work-orders/${ID}/final-account`);
  const doc = await screen.findByRole('article', { name: 'Final account' });
  expect(within(doc).getAllByText('Cannot check: an advance was paid without naming a work order. Link it from Pay advance first.')).toHaveLength(1);
  expect(within(doc).queryByText('Advance outstanding')).toBeNull();
  expectEachMessageOnce(container);
});
