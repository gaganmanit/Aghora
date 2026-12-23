import { TDS_SECTION_393_NOTE, tdsSectionLabel } from '@aghora/shared';
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { issuedOrder } from './test-wo';

/** Pass 9, 3.8: contracts screens and prints name the TDS section with tdsSectionLabel (the section 393 note). */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const LABEL = tdsSectionLabel('194C-IND');
const NOW = '2026-12-12T06:00:00.000Z';
const RA_ID = newId();
const wo = issuedOrder();
const ra = {
  id: RA_ID, docNo: 'RA/26-27/00004', raSeq: 1, workOrderId: wo.id, woNo: wo.docNo, woTitle: wo.title, woDate: '2026-11-15', woValuePaise: 24_000_000,
  contractModel: 'labour_only', contractorId: wo.contractorId, contractorName: wo.contractorName, projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name,
  billDate: '2026-12-12', fy: '26-27', contractorBillNo: null, placeOfSupply: '23', notes: null, journalEntryId: newId(), interState: false, gstRegistered: false, itcEligible: true,
  retentionBps: 900, tdsSection: '194C-IND', tdsBps: 100, previousGrossPaise: 0, grossPaise: 18_000_000, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, roundOffPaise: 0, totalPaise: 18_000_000,
  retentionPaise: 1_620_000, tdsPaise: 180_000, advanceRecoveryPaise: 0, deductionsPaise: 0, netPayablePaise: 16_200_000, cumulativeGrossPaise: 18_000_000,
  contractor: { name: wo.contractorName, gstin: null, pan: null, stateCode: '23', phone: null, address: null },
  site: { code: PROJECT.code, name: PROJECT.name, siteAddress: 'Site', stateCode: '23' },
  lines: [], deductions: [], attachments: [], history: [], measurements: [], createdBy: 'someone', createdAt: NOW, updatedAt: NOW, status: 'posted',
};

/** Leaf elements whose text carries the note: the note is said once on a screen. */
const noteCount = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('*')).filter((el) => el.children.length === 0 && (el.textContent ?? '').includes(TDS_SECTION_393_NOTE)).length;

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get(`/api/work-orders/${wo.id}`, () => HttpResponse.json(wo)),
    http.get('/api/work-orders/:id/holds', () => HttpResponse.json([])),
    http.get('/api/work-orders/:id/quality-holds', () => HttpResponse.json({ failures: [] })),
    http.get(`/api/ra-bills/${RA_ID}`, () => HttpResponse.json(ra)),
    http.get(`/api/ra-bills/${RA_ID}/payable`, () => HttpResponse.json({ docPaise: 16_200_000, openPaise: 16_200_000, waitingPaise: 0, payNowPaise: 16_200_000, status: 'unpaid' })),
  );
});

describe('TDS label on contracts', () => {
  it('work order page', async () => {
    const { container } = renderApp(`/work-orders/${wo.id}`);
    expect(await screen.findByText(LABEL)).toBeTruthy();
    expect(noteCount(container)).toBe(1);
    expectEachMessageOnce(container);
  });

  it('work order print', async () => {
    const { container } = renderApp(`/work-orders/${wo.id}/print`);
    expect(await screen.findByText(new RegExp(`TDS under ${LABEL.replace(/[()]/g, '\\$&')} is deducted from each bill`))).toBeTruthy();
    expect(noteCount(container)).toBe(1);
  });

  it('RA bill page and print', async () => {
    const page = renderApp(`/ra-bills/${RA_ID}`);
    expect(await screen.findByText(`1% under ${LABEL}`)).toBeTruthy();
    expect(noteCount(page.container)).toBe(1);
    expectEachMessageOnce(page.container);
    page.unmount();
    const print = renderApp(`/ra-bills/${RA_ID}/print`);
    expect(await screen.findByText(`TDS 1% under ${LABEL}`)).toBeTruthy();
    expect(noteCount(print.container)).toBe(1);
  });
});
