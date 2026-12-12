import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';
import type { HandoverDetail, InspectionDetail, SnagDetail } from './types';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const NOW = '2026-12-12T06:00:00.000Z';
const ME = 'me';

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  globalThis.URL.createObjectURL ??= () => 'blob:preview';
  globalThis.URL.revokeObjectURL ??= () => undefined;
  server.use(
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/site/contractors', () => HttpResponse.json([{ id: newId(), name: 'Ram Civil Works', trade: 'civil' }])),
    http.get('/api/site/people', () => HttpResponse.json([])),
    http.get('/api/files/:id', () => new HttpResponse(new Uint8Array([0xff, 0xd8, 0xff]), { headers: { 'Content-Type': 'image/jpeg' } })),
  );
});

function inspection(over: Partial<InspectionDetail> = {}): InspectionDetail {
  return {
    id: newId(), docNo: null, projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, templateId: newId(), templateName: 'RCC footing before concreting', stage: 'rcc_footing',
    inspectionDate: '2026-12-12', location: 'Grid A1-A4', milestone: 'Plinth', reinspectionOf: null, reinspectionOfNo: null, resolvedBy: null, resolvedByNo: null, result: null, note: null,
    status: 'draft', open: false, createdBy: ME, createdAt: NOW, updatedAt: NOW, outcome: 'incomplete', reinspections: [], attachments: [], history: [],
    items: [
      { lineNo: 1, text: 'Bar dia and spacing as per drawing', critical: true, hint: '±10 mm', result: null, remark: null },
      { lineNo: 2, text: 'Cover blocks 50 mm in place', critical: false, hint: null, result: null, remark: null },
    ],
    ...over,
  };
}

describe('Inspection checksheet', () => {
  it('asks what failed and for a photo before it goes for sign-off, then saves the marks and submits', async () => {
    const supervisor = { ...user('supervisor', ME), projectIds: [PROJECT.id] };
    let r = inspection();
    let patched: { items: Array<{ lineNo: number; result: string | null; remark: string | null }> } | undefined;
    const submitted = vi.fn();
    server.use(
      http.get('/api/me', () => HttpResponse.json(supervisor)),
      http.get(`/api/qa-inspections/${r.id}`, () => HttpResponse.json(r)),
      http.patch(`/api/qa-inspections/${r.id}`, async ({ request }) => {
        patched = (await request.json()) as typeof patched;
        return HttpResponse.json(r);
      }),
      http.post(`/api/qa-inspections/${r.id}/submit`, () => {
        submitted();
        return HttpResponse.json({ ...r, status: 'submitted', docNo: 'QI/26-27/0001', result: 'fail' });
      }),
    );
    renderApp(`/quality/${r.id}`);
    await userEvent.click((await screen.findAllByRole('radio', { name: 'Fail' }))[0]!);
    await userEvent.click(screen.getByRole('button', { name: 'Pass the rest' }));
    await userEvent.click(screen.getByRole('button', { name: 'Send for sign-off' }));
    expect(screen.getByText('Say what failed.')).toBeTruthy();
    expect(screen.getByText('Add a photo of the work before sending it for sign-off.')).toBeTruthy();
    expect(submitted).not.toHaveBeenCalled();

    await userEvent.type(screen.getByRole('textbox', { name: 'Check 1 remark' }), 'Spacing 200 mm, drawing says 150');
    r = { ...r, attachments: [{ id: newId(), filename: 'footing.jpg', mime: 'image/jpeg', size: 4, uploadedBy: ME, at: NOW }] };
    // A photo uploaded from the card refreshes the inspection; simulate it with a save.
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    // Failed 1 and, once the refreshed inspection is in, Photos 1 (the save can land before this runs).
    await waitFor(() => expect(screen.getAllByText('1', { selector: 'p' })).toHaveLength(2));
    await userEvent.click(screen.getByRole('button', { name: 'Send for sign-off' }));
    await waitFor(() => expect(submitted).toHaveBeenCalled());
    expect(patched!.items).toEqual([
      { lineNo: 1, result: 'fail', remark: 'Spacing 200 mm, drawing says 150' },
      { lineNo: 2, result: 'pass', remark: null },
    ]);
  });

  it('shows a signed-off failure holding its milestone, with a re-inspection for the site', async () => {
    const supervisor = { ...user('supervisor'), projectIds: [PROJECT.id] };
    const r = inspection({
      docNo: 'QI/26-27/0001', status: 'posted', result: 'fail', open: true, outcome: 'fail', createdBy: newId(),
      items: [
        { lineNo: 1, text: 'Bar dia and spacing as per drawing', critical: true, hint: null, result: 'fail', remark: 'Spacing 200 mm' },
        { lineNo: 2, text: 'Cover blocks 50 mm in place', critical: false, hint: null, result: 'pass', remark: null },
      ],
    });
    server.use(http.get('/api/me', () => HttpResponse.json(supervisor)), http.get(`/api/qa-inspections/${r.id}`, () => HttpResponse.json(r)));
    renderApp(`/quality/${r.id}`);
    expect(await screen.findByText('Failed: 1 check needs rework')).toBeTruthy();
    expect(screen.getByText(/Milestone “Plinth” cannot be billed/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Re-inspect' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Sign off/ })).toBeNull();
  });
});

describe('Snags', () => {
  it('needs a photo of the defect before it is logged', async () => {
    const posted = vi.fn();
    server.use(
      http.get('/api/me', () => HttpResponse.json({ ...user('supervisor'), projectIds: [PROJECT.id] })),
      http.post('/api/snags', () => {
        posted();
        return HttpResponse.json({}, { status: 201 });
      }),
    );
    renderApp('/snags/new');
    await userEvent.type(await screen.findByRole('textbox', { name: 'Unit' }), 'Flat 302');
    await userEvent.type(screen.getByRole('textbox', { name: 'Room or area' }), 'Master bathroom');
    await userEvent.type(screen.getByRole('textbox', { name: 'What is wrong' }), 'Tile hollow near the drain');
    await userEvent.click(screen.getByRole('button', { name: 'Log snag' }));
    expect(screen.getByText('Choose who fixes it')).toBeTruthy();
    expect(screen.getByText('Add at least one photo.')).toBeTruthy();
    expect(posted).not.toHaveBeenCalled();
  });

  it('lets a manager accept or send back a fix waiting to be checked', async () => {
    const fixId = newId();
    const s: SnagDetail = {
      id: newId(), docNo: 'SNG/26-27/0004', projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, unit: 'Flat 302', location: 'Master bathroom',
      description: 'Tile hollow near the drain', category: 'tiling', severity: 'major', assigneeType: 'contractor', assigneeUserId: null, assigneeContractorId: newId(), assigneeName: 'Ram Civil Works',
      dueDate: '2026-12-20', status: 'fixed', closedAt: null, overdue: false, photoCount: 1, createdBy: newId(), createdAt: NOW, createdByName: 'Site supervisor', attachments: [],
      fixes: [{ id: fixId, note: 'Relaid 4 tiles with fresh adhesive', status: 'submitted', createdBy: newId(), byName: 'Site supervisor', createdAt: NOW, updatedAt: NOW, attachments: [], history: [] }],
    };
    const accepted = vi.fn();
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('manager'))),
      http.get(`/api/snags/${s.id}`, () => HttpResponse.json(s)),
      http.post(`/api/rectifications/${fixId}/approve`, () => {
        accepted();
        return HttpResponse.json({ ...s, status: 'closed' });
      }),
    );
    renderApp(`/snags/${s.id}`);
    expect(await screen.findByText('Relaid 4 tiles with fresh adhesive')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Not fixed' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Accept fix' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(accepted).toHaveBeenCalled());
  });
});

function handover(over: Partial<HandoverDetail> = {}): HandoverDetail {
  return {
    id: newId(), docNo: null, projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, siteAddress: 'Shivaji Nagar, Bhopal', clientName: 'Mr. R. K. Verma', clientAddress: null,
    unit: 'Villa 4', handoverDate: '2026-12-10', receivedBy: 'R. K. Verma', dlpMonths: 12, dlpEndsOn: '2027-12-09', notes: null, status: 'draft', issuedAt: null, createdBy: ME, createdAt: NOW,
    checklist: [
      { label: 'Main door and room keys', handed: true, note: null },
      { label: 'Completion / occupancy papers', handed: false, note: 'Applied; due in January' },
    ],
    company: { name: 'Aghora Buildcon', address: 'Plot 7, Shivaji Nagar\nBhopal 462016', gstin: '23AAAFA1234B1Z9' },
    snags: { total: 3, closed: 2, pending: [{ id: newId(), docNo: 'SNG/26-27/0007', location: 'Kitchen', description: 'Sink leaks at the trap', severity: 'minor', status: 'open', dueDate: null }] },
    warranties: [{ id: newId(), item: 'Waterproofing of terrace', category: 'waterproofing', vendorName: 'Dr. Fixit Applicators', startDate: '2026-11-01', endsOn: '2031-10-31', reference: 'WP-2231' }],
    tickets: [], dlpActive: false, history: [],
    ...over,
  };
}

describe('Handover', () => {
  it('lists the open snags that hold the certificate', async () => {
    const h = handover();
    server.use(http.get('/api/me', () => HttpResponse.json({ ...user('manager', ME) })), http.get(`/api/handovers/${h.id}`, () => HttpResponse.json(h)));
    renderApp(`/handover/${h.id}`);
    expect(await screen.findByText('1 snag is still open in Villa 4')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'SNG/26-27/0007' })).toBeTruthy();
    expect(screen.getByText('2 of 3 closed')).toBeTruthy();
  });

  it('prints the certificate with the DLP end date, what was not handed over and the warranties', async () => {
    const h = handover({ docNo: 'HC/26-27/0001', status: 'posted', issuedAt: NOW, dlpActive: true, snags: { total: 3, closed: 3, pending: [] } });
    server.use(http.get('/api/me', () => HttpResponse.json(user('owner'))), http.get(`/api/handovers/${h.id}`, () => HttpResponse.json(h)));
    renderApp(`/handover/${h.id}/certificate`);
    expect(await screen.findByRole('heading', { name: 'Handover certificate' })).toBeTruthy();
    expect(screen.getByText('HC/26-27/0001')).toBeTruthy();
    expect(screen.getByText('9 Dec 2027')).toBeTruthy();
    expect(screen.getByText('Applied; due in January')).toBeTruthy();
    expect(screen.getByText('Waterproofing of terrace')).toBeTruthy();
    expect(screen.queryByText('DRAFT – not issued')).toBeNull();
  });
});
