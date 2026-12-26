import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { makeRouter } from '../../router';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { todayIst } from '../../workflow';
import type { DprDetail } from './types';

const server = setupServer(), owner = user('owner'), id = newId(), taskId = newId(), day = todayIst(), at = '2026-12-13T01:00:00Z';
let people: number, cost: number, reads: Record<string, number>, failed: boolean, report: DprDetail;
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => { server.resetHandlers(); focusManager.setFocused(undefined); });
beforeEach(() => {
  localStorage.clear(); setTokens({ accessToken: 't', refreshToken: 'r' }); people = 3; cost = 137500; reads = {}; failed = false;
  report = { id, docNo: null, projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, reportDate: day, weather: 'clear', weatherNote: null, machinery: null, notes: 'Saved site notes', status: 'draft', submittedAt: null, reviewedAt: null, createdAt: at, updatedAt: at, createdBy: owner.id, manpower: [], totalHeadcount: 0, work: [], materials: [], hindrances: [], alignment: [], received: [], issued: [], attachments: [], history: [] };
  const response = (kind: string, data: unknown) => { reads[kind] = (reads[kind] ?? 0) + 1; return failed ? HttpResponse.json({ code: 'OFFLINE', message: 'Site read interrupted' }, { status: 503 }) : HttpResponse.json(data as object); };
  server.use(
    http.get('/api/me', () => HttpResponse.json(owner)), http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })), http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find(s => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/contractors', () => HttpResponse.json([])), http.get('/api/norms', () => HttpResponse.json([])),
    http.get('/api/projects/:id/dpr-context/:date', () => response('context', { projectId: PROJECT.id, date: day, existing: null, direct: [{ trade: 'Fictional masonry', headcount: people }], received: [], issued: [], openHindrances: [], woItems: [] })),
    http.get('/api/dpr/summary', () => response('summary', { asOf: day, since: day, activeProjects: 1, submittedToday: 0, missingToday: 1, awaitingReview: 0, openBlockers: 0, hoursLostOpen: 0, variances7Days: 0, projects: [], blockers: [], variances: [] })),
    http.get('/api/dpr', () => response('list', [{ ...report, headcount: people, activities: 'Fictional progress', openHindrances: 0, flaggedAlignments: 0, photoCount: 0 }])),
    http.get('/api/dpr/:id', () => response('detail', { ...report, manpower: [{ source: 'direct', trade: 'Fictional masonry', headcount: people, contractorId: null, contractorName: null, note: null, live: report.status === 'draft' }], totalHeadcount: people })),
    http.get('/api/projects/:id/tasks', () => response('tasks', [{ id: taskId, projectId: PROJECT.id, name: 'Fictional task', code: null, active: true, createdAt: at, labourDays: String(people), lastWorked: day }])),
    http.get('/api/projects/:id/task-costs', ({ request }) => { const q = new URL(request.url).searchParams; return response('costs', { projectId: PROJECT.id, from: q.get('from'), to: q.get('to'), tasks: [{ taskId, taskName: 'Fictional task', labourers: people, days: String(people), otHours: '0.0', costPaise: cost }], totalPaise: cost }); }),
  );
});
function mount(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  const router = makeRouter(client, createMemoryHistory({ initialEntries: [path] }));
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
}
const focus = () => act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); });

it('refreshes draft manpower while keeping typed report notes and photos, then hides stale attendance after a failed read', async () => {
  mount('/dpr/new?projectId=' + PROJECT.id);
  await screen.findByText(/3 direct \(from attendance\)/);
  await userEvent.type(screen.getByLabelText('Notes'), 'Keep the supervisor’s negotiation note');
  const photo = new File(['photo'], 'fictional-site.jpg', { type: 'image/jpeg' });
  await userEvent.upload(screen.getByLabelText(/Take a photo/), photo);
  people = 7;
  await focus();
  await screen.findByText(/7 direct \(from attendance\)/);
  expect(screen.getByLabelText('Notes')).toHaveProperty('value', 'Keep the supervisor’s negotiation note');
  expect(screen.getByRole('img', { name: 'Photo 1' })).toBeTruthy();
  failed = true;
  await focus();
  await screen.findByText('Attendance unavailable');
  expect(screen.queryByText(/7 direct \(from attendance\)/)).toBeNull();
  expect(screen.queryByText('Fictional masonry')).toBeNull();
  expect(screen.getByLabelText('Notes')).toHaveProperty('value', 'Keep the supervisor’s negotiation note');
  expect(screen.getByRole('img', { name: 'Photo 1' })).toBeTruthy();
});

it('updates draft detail headcount on focus and suppresses live totals after a failed check', async () => {
  mount('/dpr/' + id);
  await screen.findByText(/3 direct · 0 on contractors/);
  people = 9;
  await focus();
  await screen.findByText(/9 direct · 0 on contractors/);
  failed = true;
  await focus();
  await screen.findByText('Attendance unavailable');
  expect(screen.queryByText(/9 direct · 0 on contractors/)).toBeNull();
  expect(screen.queryByText('Fictional masonry')).toBeNull();
});

it('refreshes the report list and its summary after attendance changes and drops stale people rows after an outage', async () => {
  mount('/dpr');
  const table = await screen.findByRole('table', { name: 'Daily reports' });
  expect(within(table).getByText('3')).toBeTruthy();
  people = 8;
  await focus();
  await waitFor(() => expect(reads.list).toBe(2));
  expect(reads.summary).toBe(2);
  expect(within(table).getByText('8')).toBeTruthy();
  failed = true;
  await focus();
  await screen.findAllByText('Site read interrupted');
  expect(screen.queryByText('Fictional progress')).toBeNull();
});

it('refreshes task days and costs on focus, retaining filters and hiding stale costs after a failed read', async () => {
  mount('/labour/tasks');
  await screen.findByRole('table', { name: 'Labour cost by task' });
  expect(screen.getAllByText('₹1,375.00').length).toBeGreaterThan(0);
  const from = (screen.getByLabelText('From') as HTMLInputElement).value;
  people = 6; cost = 987600;
  await focus();
  await screen.findAllByText('₹9,876.00');
  expect(reads.tasks).toBe(2);
  expect(screen.getByLabelText('From')).toHaveProperty('value', from);
  failed = true;
  await focus();
  await screen.findAllByText('Site read interrupted');
  expect(screen.queryByText('₹9,876.00')).toBeNull();
  expect(screen.queryByText('Fictional task')).toBeNull();
});
