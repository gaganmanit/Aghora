import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import * as progressPage from './ProgressUpdatePage';
import type { ProgressUpdate } from './ProgressUpdatePage';

const server = setupServer();
let me = user('manager'),
  update: ProgressUpdate,
  asked: string | null;

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  me = user('manager');
  asked = null;
  update = {
    project: { code: PROJECT.code, name: PROJECT.name },
    from: '2026-12-15',
    to: '2026-12-21',
    days: [
      { date: '2026-12-15', work: ['Plinth beam shuttering, Block A', 'Brickwork, Ground floor (40% done)'] },
      { date: '2026-12-16', work: ['Plinth beam casting, Block A'] },
      { date: '2026-12-17', work: [] },
    ],
    stagesDone: [{ name: 'Plinth complete', date: '2026-12-17' }],
    nextStages: [{ name: 'First floor slab', plannedDate: '2027-01-15' }, { name: 'Parapet', plannedDate: null }],
    photos: [{ id: newId(), caption: 'Plinth beam casting', date: '2026-12-16' }],
    client: { name: 'Mr Verma', mobile: '98765 43210' },
  };
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/projects/:id/progress-update', ({ request }) => {
      asked = new URL(request.url).search;
      return HttpResponse.json(update);
    }),
    http.get('/api/files/:id', () => new HttpResponse(new Blob(['x'], { type: 'image/jpeg' }))),
  );
});

it('WhatsApp link uses the client mobile', async () => {
  const { container } = renderApp(`/progress-update?projectId=${PROJECT.id}&to=2026-12-21`);
  const link = await screen.findByRole('link', { name: 'Send on WhatsApp to Mr Verma' });
  const href = link.getAttribute('href')!;
  expect(href.startsWith('https://wa.me/919876543210?text=')).toBe(true);
  const text = decodeURIComponent(href.split('?text=')[1]!);
  expect(text).toContain('15 Dec: Plinth beam shuttering, Block A; Brickwork, Ground floor (40% done)');
  expect(text).toContain('Plinth complete');
  expect(text).not.toMatch(/₹|rate/i);
  expect(asked).toContain('from=2026-12-15');
  expect(asked).toContain('to=2026-12-21');
  const days = screen.getByRole('region', { name: 'Work done' });
  expect(within(days).getByText('Plinth beam casting, Block A')).toBeTruthy();
  expect(within(days).getByText('No report')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Print' })).toBeTruthy();
  expectEachMessageOnce(container);
});

it('without a client mobile the link lets you pick the chat', async () => {
  update = { ...update, client: null };
  renderApp(`/progress-update?projectId=${PROJECT.id}&to=2026-12-21`);
  const link = await screen.findByRole('link', { name: 'Send on WhatsApp' });
  expect(link.getAttribute('href')!.startsWith('https://wa.me/?text=')).toBe(true);
});

it('builds its link with share.ts (Pass 9, 3.8)', async () => {
  // A landline-style 0 prefix is read as share.ts reads it; the page keeps no waNumber of its own.
  expect('waNumber' in progressPage).toBe(false);
  update = { ...update, client: { name: 'Mr Verma', mobile: '098765 43210' } };
  renderApp(`/progress-update?projectId=${PROJECT.id}&to=2026-12-21`);
  const link = await screen.findByRole('link', { name: 'Send on WhatsApp to Mr Verma' });
  expect(link.getAttribute('href')!.startsWith('https://wa.me/919876543210?text=')).toBe(true);
});

const SUMMARY = { asOf: '2026-12-22', since: '2026-12-22', activeProjects: 1, submittedToday: 0, missingToday: 1, awaitingReview: 0, openBlockers: 0, hoursLostOpen: 0, variances7Days: 0, projects: [], blockers: [], variances: [] };

it('daily reports offer the client update to the office', async () => {
  server.use(http.get('/api/dpr', () => HttpResponse.json([])), http.get('/api/dpr/summary', () => HttpResponse.json(SUMMARY)));
  renderApp('/dpr');
  expect((await screen.findByRole('link', { name: 'Client update' })).getAttribute('href')).toBe('/progress-update');
});

it('a supervisor is not offered the client update', async () => {
  me = { ...user('supervisor'), projectIds: [PROJECT.id] };
  server.use(http.get('/api/dpr', () => HttpResponse.json([])), http.get('/api/dpr/summary', () => HttpResponse.json(SUMMARY)));
  renderApp('/dpr');
  await screen.findByRole('heading', { name: 'Daily reports' });
  expect(screen.queryByRole('link', { name: 'Client update' })).toBeNull();
});

it('the update tells the client the next stages and their planned dates (Pass 8, 3.8)', async () => {
  const { container } = renderApp(`/progress-update?projectId=${PROJECT.id}&to=2026-12-21`);
  const link = await screen.findByRole('link', { name: 'Send on WhatsApp to Mr Verma' });
  const text = decodeURIComponent(link.getAttribute('href')!.split('?text=')[1]!);
  expect(text).toContain('Next stages: First floor slab, planned 15 Jan; Parapet');
  const next = screen.getByRole('region', { name: 'Next stages' });
  expect(within(next).getByText('First floor slab')).toBeTruthy();
  expect(within(next).getByText('Planned 15 Jan')).toBeTruthy();
  expect(within(next).getByText('No date yet')).toBeTruthy();
  expectEachMessageOnce(container);
});
