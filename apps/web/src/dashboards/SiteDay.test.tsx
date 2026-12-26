import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens, type SessionUser } from '../api';
import { PROJECT, SETTINGS, user } from '../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../test-utils';
import type { SiteDayRead } from './SiteDay';

const server = setupServer();
const TODAY = '2026-12-22';
const strip = (reported: string[]) =>
  ['16', '17', '18', '19', '20', '21', '22'].map((d) => ({ date: `2026-12-${d}`, reported: reported.includes(d) }));
const tower = {
  projectId: 'tower', code: 'TWR', name: 'Tower', report: null, reported: false,
  direct: { present: 12, halfDay: 1, absent: 2, outsideGeofence: 1 }, contractors: null,
  openBlockers: 2, materialChecks: 0, days: strip(['16', '17', '18', '20', '21']), lastReport: { id: 'r-twr', date: '2026-12-21' },
};
const villa = {
  projectId: 'villa', code: 'VIL', name: 'Villa', report: { id: 'd-vil', status: 'draft', docNo: null }, reported: false,
  direct: null, contractors: null, openBlockers: 0, materialChecks: 0, days: strip(['16', '17', '18', '19', '20', '21']), lastReport: null,
};
const mall = {
  projectId: 'mall', code: 'MAL', name: 'Mall', report: { id: 'r-mal', status: 'submitted', docNo: 'DPR/26-27/00031' }, reported: true,
  direct: { present: 18, halfDay: 0, absent: 3, outsideGeofence: 0 },
  contractors: {
    headcount: 34, firms: 2,
    lines: [
      { contractorId: 'c1', contractorName: 'Gupta Plaster Works', trade: 'Plaster mason', headcount: 20 },
      { contractorId: 'c2', contractorName: 'Patel Shuttering', trade: 'Shuttering', headcount: 14 },
    ],
  },
  openBlockers: 2, materialChecks: 1, days: strip(['16', '17', '18', '19', '20', '21', '22']), lastReport: { id: 'r-mal', date: TODAY },
};
const read: SiteDayRead = {
  date: TODAY, isToday: true, activeProjects: 3, reported: 1, peopleRecorded: 64, openBlockers: 4, hoursLostOpen: 11, awaitingReview: 2,
  sites: [tower, villa, mall],
  blockers: [
    { id: 'b1', dprId: 'r-twr', projectId: 'tower', projectCode: 'TWR', reportDate: '2026-12-19', category: 'material', description: 'Cement not received', hoursLost: '6.0' },
    { id: 'b2', dprId: 'r-twr2', projectId: 'tower', projectCode: 'TWR', reportDate: '2026-12-20', category: 'weather', description: 'Rain', hoursLost: '3.0' },
  ],
  materialChecks: [
    { dprId: 'r-mal', projectId: 'mall', projectCode: 'MAL', reportDate: '2026-12-21', contractorId: 'c1', contractorName: 'Gupta Plaster Works', itemName: 'Steel', uom: 'kg', normNames: null, expectedQty: '100.000', actualQty: '114.000', varianceBps: 1400, flag: 'over' },
  ],
  review: [
    { id: 'r-mal', docNo: 'DPR/26-27/00031', projectId: 'mall', projectCode: 'MAL', reportDate: TODAY },
    { id: 'r-old', docNo: 'DPR/26-27/00029', projectId: 'tower', projectCode: 'TWR', reportDate: '2026-12-21' },
  ],
};

let me: SessionUser;
let body: SiteDayRead;
let reads: string[];
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  me = user('manager');
  body = read;
  reads = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/dashboard/design', () => HttpResponse.json({ effective: 'site-day', companyDefault: 'classic', userDesign: 'site-day' })),
    http.get('/api/dashboard/site-day', ({ request }) => {
      reads.push(new URL(request.url).search);
      return HttpResponse.json(body);
    }),
    http.get('/api/dpr/:id', ({ params }) =>
      HttpResponse.json({ id: params.id, work: [{ lineNo: 1, activity: 'Internal plaster', location: 'Block A', pctComplete: 40 }] }),
    ),
  );
});

const siteRow = (code: string) => screen.getByRole('article', { name: new RegExp(`^${code} `) });

describe('Site day', () => {
  it('shows the counters and the sites, not reported first, with each row leading to its report', async () => {
    const { container } = renderApp('/');
    const counters = await screen.findByRole('list', { name: 'Site day figures' });
    expect(within(counters).getByText('Sites reported').parentElement!.textContent).toContain('1 of 3');
    expect(within(counters).getByText('People recorded').parentElement!.textContent).toContain('64');
    expect(within(counters).getByText('Open blockers').parentElement!.textContent).toMatch(/4.*11 h lost/);
    expect(within(counters).getByRole('link', { name: /Awaiting review 2/ }).getAttribute('href')).toBe('/#review');
    expect(screen.getAllByRole('article').map((a) => a.getAttribute('aria-label'))).toEqual(['TWR Tower', 'VIL Villa', 'MAL Mall']);

    const twr = siteRow('TWR');
    expect(within(twr).getByText('Not reported')).toBeTruthy();
    expect(twr.textContent).toContain('Direct 12 present, 1 half day, 2 absent');
    expect(twr.textContent).toContain('1 marked outside the site boundary');
    expect(twr.textContent).toContain('Contractors: no report yet');
    expect(twr.textContent).toContain('5 of 7 days');
    expect(within(twr).getByRole('link', { name: 'Start report for TWR' }).getAttribute('href')).toBe('/dpr/new?projectId=tower');
    expect(within(twr).getByRole('link', { name: 'Attendance for TWR' }).getAttribute('href')).toBe('/labour?projectId=tower&date=2026-12-22');
    expect(within(twr).getByRole('link', { name: /Last report 21 Dec/ }).getAttribute('href')).toBe('/dpr/r-twr');

    const vil = siteRow('VIL');
    expect(within(vil).getByText('Draft')).toBeTruthy();
    expect(vil.textContent).toContain('Direct labour not marked');
    expect(vil.textContent).not.toMatch(/0 present/);
    expect(vil.textContent).toContain('Contractors: draft only');
    expect(within(vil).getByRole('link', { name: 'Open draft for VIL' }).getAttribute('href')).toBe('/dpr/d-vil');

    const mal = siteRow('MAL');
    expect(within(mal).getByText('Submitted')).toBeTruthy();
    expect(mal.textContent).toContain('Contractors 34 (2 firms)');
    expect(mal.textContent).toContain('2 blockers · 1 material check');
    expect(within(mal).getByRole('link', { name: 'Open report for MAL' }).getAttribute('href')).toBe('/dpr/r-mal');
    expect(within(mal).queryByRole('link', { name: /Start report/ })).toBeNull();
    expect(screen.queryByText(/on site now/i)).toBeNull();
    expectEachMessageOnce(container);
  });

  it('expanding a site shows contractor and trade headcount and the activities of its report', async () => {
    renderApp('/');
    await screen.findByRole('list', { name: 'Site day figures' });
    await userEvent.click(within(siteRow('MAL')).getByText('Details'));
    expect(await within(siteRow('MAL')).findByText('Internal plaster, Block A: 40% done')).toBeTruthy();
    expect(siteRow('MAL').textContent).toContain('Gupta Plaster Works, Plaster mason: 20');
  });

  it('lists blockers, material checks and reports to review, each opening its daily report', async () => {
    renderApp('/');
    const blockers = await screen.findByRole('region', { name: 'Open blockers (4)' });
    // The list is capped (at 50 in the API): it says so.
    expect(within(blockers).getByText('Showing first 2 of 4, oldest first')).toBeTruthy();
    expect(within(blockers).getByRole('link', { name: /Cement not received/ }).getAttribute('href')).toBe('/dpr/r-twr');
    expect(within(blockers).getByRole('link', { name: /Cement not received/ }).textContent).toMatch(/19 Dec.*TWR.*Material.*6 h/);
    const checks = screen.getByRole('region', { name: 'Material checks (1)' });
    expect(within(checks).getByRole('link', { name: /Steel/ }).textContent).toMatch(/MAL.*Steel.*Gupta Plaster Works.*14% over/);
    const review = screen.getByRole('region', { name: 'Awaiting review (2)' });
    expect(within(review).getByRole('link', { name: /DPR\/26-27\/00029/ }).getAttribute('href')).toBe('/dpr/r-old');
    expect(within(review).queryByText(/Showing first/)).toBeNull();
  });

  it('says when the reports to review are capped', async () => {
    body = { ...read, awaitingReview: 73 };
    renderApp('/');
    const review = await screen.findByRole('region', { name: 'Awaiting review (73)' });
    expect(within(review).getByText(`Showing first ${read.review!.length} of 73, oldest first`)).toBeTruthy();
  });

  it('says plainly when there are no blockers or checks', async () => {
    body = { ...read, openBlockers: 0, hoursLostOpen: 0, blockers: [], materialChecks: [] };
    renderApp('/');
    expect(await screen.findByText('No open blockers.')).toBeTruthy();
    expect(screen.getByText('No checks recorded.')).toBeTruthy();
    expect(screen.queryByText(/within norm/i)).toBeNull();
  });

  it('gives the accountant no Start report or Attendance buttons', async () => {
    me = user('accountant');
    renderApp('/');
    await screen.findByRole('list', { name: 'Site day figures' });
    expect(screen.queryByRole('link', { name: /Start report/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /Attendance for/ })).toBeNull();
    expect(screen.getByRole('region', { name: 'Awaiting review (2)' })).toBeTruthy();
  });

  it('gives a supervisor their sites without a review list', async () => {
    me = { ...user('supervisor'), projectIds: ['tower'] };
    body = { ...read, activeProjects: 1, reported: 0, awaitingReview: null, review: null, sites: [tower] };
    renderApp('/');
    await screen.findByRole('list', { name: 'Site day figures' });
    expect(screen.queryByText(/Awaiting review/)).toBeNull();
    expect(screen.getByRole('link', { name: 'Start report for TWR' })).toBeTruthy();
  });

  it('tells a supervisor with no assigned project to ask the office', async () => {
    me = { ...user('supervisor'), projectIds: [] };
    body = { ...read, activeProjects: 0, reported: 0, peopleRecorded: 0, openBlockers: 0, hoursLostOpen: 0, awaitingReview: null, review: null, sites: [], blockers: [], materialChecks: [] };
    renderApp('/');
    expect(await screen.findByText('Ask the office to assign you to a project.')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Site day figures' })).toBeNull();
  });

  it('says "No active sites." with no zeros when nothing is active', async () => {
    body = { ...read, activeProjects: 0, reported: 0, peopleRecorded: 0, openBlockers: 0, hoursLostOpen: 0, awaitingReview: 0, sites: [], blockers: [], materialChecks: [], review: [] };
    renderApp('/');
    expect(await screen.findByText('No active sites.')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Site day figures' })).toBeNull();
  });

  it('a past date says "No report" and offers no Start report', async () => {
    body = { ...read, date: '2026-12-21', isToday: false };
    renderApp('/?date=2026-12-21');
    await screen.findByRole('list', { name: 'Site day figures' });
    expect(reads).toEqual(['?date=2026-12-21']);
    expect(within(siteRow('TWR')).getByText('No report')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Start report/ })).toBeNull();
    expect(screen.getByText(/^21 Dec 2026 \(IST\)/)).toBeTruthy();
  });

  it('picking a date reads that day', async () => {
    renderApp('/');
    const date = await screen.findByLabelText('Date');
    fireEvent.change(date, { target: { value: '2026-12-20' } });
    await waitFor(() => expect(reads).toContain('?date=2026-12-20'));
  });

  it('a failed read clears the figures and offers Retry', async () => {
    server.use(http.get('/api/dashboard/site-day', () => HttpResponse.json({ code: 'INTERNAL', message: 'Something went wrong' }, { status: 500 })));
    renderApp('/');
    const retry = await screen.findByRole('button', { name: 'Retry site day' });
    expect(screen.queryByRole('list', { name: 'Site day figures' })).toBeNull();
    server.use(http.get('/api/dashboard/site-day', () => HttpResponse.json(read)));
    await userEvent.click(retry);
    expect(await screen.findByRole('list', { name: 'Site day figures' })).toBeTruthy();
  });
});
