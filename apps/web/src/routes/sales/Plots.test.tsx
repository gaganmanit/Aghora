import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PARTIES, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { InvoiceDetail } from '../invoices/types';
import type { Project } from '../masters/types';

/** Pass 13, 2.7 (research J1): plots on the units page, and the bill of supply for land. Fictional names and figures. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const LAND: Project = { ...PROJECT, id: newId(), code: 'PL-01', name: 'Fictional Shivaji Nagar plots', type: 'development', gstScheme: 'land_sale', gstSchemeShown: 'land_sale' };
let posts: Array<Record<string, unknown>>;

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  window.innerWidth = 390;
  posts = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('owner'))),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/alerts/waiting-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT, LAND])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/units', () => HttpResponse.json([])),
    http.post('/api/units', async ({ request }) => {
      posts.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({}, { status: 201 });
    }),
  );
});

describe('Plots (Pass 13, 2.7)', () => {
  it('at 390 px: a plot takes length, breadth, road, corner and khasra; its area is length × breadth', async () => {
    renderApp(`/units?projectId=${LAND.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Add unit' }));
    const drawer = await screen.findByRole('dialog', { name: 'Add a unit' });
    const d = within(drawer);
    await userEvent.type(d.getByRole('textbox', { name: /Unit number/ }), 'P-7');
    await userEvent.type(d.getByRole('combobox', { name: /^Type/ }), 'Plot');
    await userEvent.selectOptions(d.getByRole('combobox', { name: /^Kind/ }), 'plot');
    await userEvent.type(d.getByRole('textbox', { name: 'Length (ft)' }), '30');
    await userEvent.type(d.getByRole('textbox', { name: 'Breadth (ft)' }), '40.5');
    await userEvent.type(d.getByRole('textbox', { name: 'Road width (ft)' }), '30');
    await userEvent.type(d.getByRole('textbox', { name: 'Khasra number' }), '112/3');
    await userEvent.click(d.getByRole('checkbox', { name: 'Corner plot' }));
    const area = d.getByRole('textbox', { name: /Plot area/ }) as HTMLInputElement;
    expect(area.value).toBe('1215');
    expect(area.readOnly).toBe(true);
    await userEvent.type(d.getByRole('textbox', { name: /Rate per sq ft/ }), '2000');
    expect(d.getByText('₹24,30,000.00')).toBeTruthy();
    await userEvent.click(d.getByRole('button', { name: 'Add unit' }));
    await screen.findByText('Unit P-7 added');
    expect(posts[0]).toMatchObject({ kind: 'plot', plotLengthFt: '30', plotBreadthFt: '40.5', roadWidthFt: '30', corner: true, khasraNo: '112/3', ratePaise: 200_000 });
    expect(posts[0]).not.toHaveProperty('areaSqft');
  });

  it('a bill of supply prints "Bill of supply. Sale of land: GST not applicable (CA to confirm)" with no GST columns', async () => {
    const inv = {
      id: newId(), partyId: PARTIES.gstClient.id, partyName: 'Fictional Buyer P', projectId: LAND.id, invoiceDate: '2026-12-26', placeOfSupply: '23', interState: false, milestone: null, notes: null,
      documentKind: 'bill_of_supply', recipientName: 'Fictional Buyer P', recipientGstin: null, recipientStateCode: '23', recipientAddress: null,
      taxablePaise: 48_600_000, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, roundOffPaise: 0, totalPaise: 48_600_000, status: 'posted', docNo: 'BOS/26-27/00001', journalEntryId: newId(),
      createdBy: newId(), createdByName: 'Asha', createdByRole: 'accountant', createdAt: '2026-12-26T04:00:00Z', updatedAt: '2026-12-26T04:00:00Z',
      lines: [{ lineNo: 1, description: 'Booking stage (20% of the agreement value) under BK/26-27/0004, unit P-7', sac: '9954', taxablePaise: 48_600_000, gstBps: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 }],
      attachments: [], history: [],
    } as unknown as InvoiceDetail;
    server.use(
      http.get(`/api/sales-invoices/${inv.id}`, () => HttpResponse.json(inv)),
      http.get(`/api/sales-invoices/${inv.id}/upi`, () => HttpResponse.json({ unpaidPaise: 0, upiUri: null })),
    );
    const { container } = renderApp(`/invoices/${inv.id}/print`);
    const doc = await screen.findByRole('article', { name: 'Invoice' });
    expect(within(doc).getByText('Bill of Supply')).toBeTruthy();
    expect(within(doc).getByRole('note').textContent).toBe('Bill of supply. Sale of land: GST not applicable (CA to confirm).');
    expect(within(doc).queryByRole('columnheader', { name: 'CGST' })).toBeNull();
    expect(within(doc).queryByText('Tax payable on reverse charge: No')).toBeNull();
    expect(within(doc).getByText('BOS/26-27/00001')).toBeTruthy();
    expectEachMessageOnce(container);
  });
});
