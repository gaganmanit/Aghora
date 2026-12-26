import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { auditTargetFor } from '../../components/DocHistory';
import { visibleNav } from '../../nav';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { IndentDetail } from '../purchase/types';
import { changes, type AuditRow } from './AuditPage';

/** Pass 11, 4.9 (research D4): who changed this? */
const server = setupServer();
beforeAll(() => server.listen());
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

const owner = user('owner');
const vendorId = newId();
const row = (id: number, over: Partial<AuditRow> = {}): AuditRow => ({
  id, at: '2026-12-24T09:00:00.000Z', actorId: owner.id, actorName: 'Accountant (fictional)', role: 'accountant', action: 'update', entity: 'parties',
  entityId: vendorId, before: { name: 'Old Traders (fictional)', accountNo: '••9012' }, after: { name: 'New Traders (fictional)', accountNo: '••9012' }, device: null, ...over,
});

describe('Audit log', () => {
  it('lists who changed what, newest first, with the old and new values, and loads older changes', async () => {
    const asked: string[] = [];
    server.use(
      http.get('/api/me', () => HttpResponse.json(owner)),
      http.get('/api/audit/people', () => HttpResponse.json({ people: [{ id: owner.id, name: 'Accountant (fictional)', role: 'accountant' }] })),
      http.get('/api/audit', ({ request }) => {
        const u = new URL(request.url);
        asked.push(u.search);
        if (u.searchParams.get('cursor') === '51') return HttpResponse.json({ rows: [row(50, { action: 'create', before: null, after: { name: 'First (fictional)' } })], nextCursor: null });
        return HttpResponse.json({ rows: [row(52), row(51, { action: 'reset_password', entity: 'users', before: null, after: { password: 'hidden', passwordChanged: true } })], nextCursor: 51 });
      }),
    );
    const { container } = renderApp(`/audit?entity=parties&entityId=${vendorId}`);
    expect(await screen.findByText('name: Old Traders (fictional) → New Traders (fictional)')).toBeTruthy();
    expect(screen.getByText('The audit trail the books must keep: CA to confirm.')).toBeTruthy();
    expect(asked[0]).toContain('entity=parties');
    expect(asked[0]).toContain(`entityId=${vendorId}`);
    expect(screen.getByText('password: hidden')).toBeTruthy();
    expect(container.textContent).not.toContain('accountNo');
    await userEvent.click(screen.getByRole('button', { name: 'Show older changes' }));
    expect(await screen.findByText('name: First (fictional)')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show older changes' })).toBeNull();
    const list = screen.getByRole('list', { name: 'Changes' });
    expect(within(list).getAllByText('Accountant (fictional)')).toHaveLength(3);
    expectEachMessageOnce(container);
  });

  it('only the owner and the accountant see it in the menu', () => {
    expect(visibleNav('owner').some((i) => i.path === '/audit')).toBe(true);
    expect(visibleNav('accountant').some((i) => i.path === '/audit')).toBe(true);
    expect(visibleNav('manager').some((i) => i.path === '/audit')).toBe(false);
    expect(visibleNav('supervisor').some((i) => i.path === '/audit')).toBe(false);
  });

  it('changes lists only what differs', () => {
    expect(changes({ name: 'A', city: 'Indore' }, { name: 'B', city: 'Indore' })).toEqual(['name: A → B']);
    expect(changes({ name: 'A' }, null)).toEqual(['name: was A']);
    expect(auditTargetFor(`/bills/${vendorId}`)).toEqual({ entity: 'purchase_bills', entityId: vendorId });
    expect(auditTargetFor('/bills')).toBeNull();
  });
});

describe('All changes on a document', () => {
  const id = newId();
  const at = '2026-12-24T09:00:00.000Z';
  const indent: IndentDetail = {
    id, docNo: 'IND/26-27/0007', projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, requiredBy: '2026-12-28',
    note: null, status: 'posted', createdAt: at, updatedAt: at, createdBy: owner.id, createdByName: 'Owner', createdByRole: 'owner',
    lines: [{ id: newId(), lineNo: 1, itemId: newId(), itemCode: 'CEM', itemName: 'Example cement', uom: 'bag', qty: '50.000', note: null, orderedQty: '0.000' }],
    orders: [], history: [], orderStatus: 'none',
  };
  const serve = (role: 'owner' | 'manager') =>
    server.use(
      http.get('/api/me', () => HttpResponse.json(user(role))),
      http.get('/api/projects', () => HttpResponse.json([PROJECT])),
      http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
      http.get(`/api/indents/${id}`, () => HttpResponse.json(indent)),
    );

  it('the owner gets All changes, linked to this record', async () => {
    serve('owner');
    renderApp(`/indents/${id}`);
    const link = (await screen.findByRole('link', { name: 'All changes' })) as HTMLAnchorElement;
    const href = new URL(link.href);
    expect(href.pathname).toBe('/audit');
    expect(href.searchParams.get('entity')).toBe('indents');
    expect(href.searchParams.get('entityId')).toBe(id);
  });

  it('a manager does not', async () => {
    serve('manager');
    renderApp(`/indents/${id}`);
    await screen.findByText('Indent IND/26-27/0007');
    expect(screen.queryByRole('link', { name: 'All changes' })).toBeNull();
  });
});
