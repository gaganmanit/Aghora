import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';
import type { Item } from './types';

const server = setupServer();
const at = '2026-12-12T09:00:00.000Z';
const cement: Item = { id: newId(), code: 'CEM', name: 'Example cement', category: 'material', uom: 'bag', hsnSac: null, gstBps: 1800, reorderLevel: null, active: true, createdAt: at };
const sand: Item = { ...cement, id: newId(), code: 'SAND', name: 'Example sand', uom: 'cft' };
const other = { ...PROJECT, id: newId(), code: 'P-2', name: 'Example villa' };
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'test', refreshToken: 'test' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('supervisor'))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT, other])),
    http.get('/api/items', () => HttpResponse.json([cement, sand])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
  );
});

describe('New indent from a link', () => {
  it('starts with the site and one line of the item from the link', async () => {
    renderApp(`/indents/new?projectId=${other.id}&itemId=${sand.id}`);
    const item = (await screen.findByRole('combobox', { name: 'Item 1' })) as HTMLSelectElement;
    expect(item.value).toBe(sand.id);
    expect(screen.queryByRole('combobox', { name: 'Item 2' })).toBeNull();
    const site = screen.getAllByRole('combobox').find((s) => (s as HTMLSelectElement).value === other.id);
    expect(site).toBeTruthy();
  });

  it('ignores ids that are not on the lists', async () => {
    renderApp('/indents/new?projectId=not-a-site&itemId=nothing');
    const item = (await screen.findByRole('combobox', { name: 'Item 1' })) as HTMLSelectElement;
    expect(item.value).toBe('');
  });
});
