import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { IndentDetail } from './types';

/** Pass 11, 4.7 (research D2): after a supervisor submits an indent, he tells the office on WhatsApp himself. */
const server = setupServer();
const supervisor = { ...user('supervisor'), projectIds: [PROJECT.id] };
const id = newId();
const at = '2026-12-24T09:00:00.000Z';
const indent = (status: IndentDetail['status']): IndentDetail => ({
  id, docNo: status === 'draft' ? null : 'IND/26-27/0007', projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, requiredBy: '2026-12-28',
  note: null, status, createdAt: at, updatedAt: at, createdBy: supervisor.id, createdByName: supervisor.name, createdByRole: 'supervisor',
  lines: [{ id: newId(), lineNo: 1, itemId: newId(), itemCode: 'CEM', itemName: 'Example cement', uom: 'bag', qty: '50.000', note: null, orderedQty: '0.000' }],
  orders: [], history: [], orderStatus: 'none',
});
let current: IndentDetail;
let posts = 0;

beforeAll(() => server.listen());
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  posts = 0;
  server.use(
    http.get('/api/me', () => HttpResponse.json(supervisor)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get(`/api/indents/${id}`, () => HttpResponse.json(current)),
    http.post('*', () => {
      posts += 1;
      return HttpResponse.json({});
    }),
  );
});

describe('Tell the office on WhatsApp', () => {
  it('submitting an indent offers a WhatsApp message with its number and link, and sends nothing by itself', async () => {
    current = indent('submitted');
    const { container } = renderApp(`/indents/${id}`);
    const link = (await screen.findByRole('link', { name: 'Tell the office on WhatsApp' })) as HTMLAnchorElement;
    const href = new URL(link.href);
    expect(href.origin + href.pathname).toBe('https://wa.me/');
    const text = href.searchParams.get('text')!;
    expect(text).toBe(`Indent IND/26-27/0007 for ${PROJECT.code} is waiting for approval: ${window.location.origin}/indents/${id}`);
    expect(text).not.toContain('₹');
    expect(posts).toBe(0);
    expectEachMessageOnce(container);
  });

  it('a draft or an approved indent does not offer it', async () => {
    current = indent('posted');
    renderApp(`/indents/${id}`);
    await screen.findByText('Indent IND/26-27/0007');
    expect(screen.queryByRole('link', { name: 'Tell the office on WhatsApp' })).toBeNull();
  });
});
