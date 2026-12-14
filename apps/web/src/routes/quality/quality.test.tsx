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
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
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

  it('keeps the source site, checklist and milestone when starting a reinspection while allowing the location to change', async () => {
    const supervisor = { ...user('supervisor'), projectIds: [PROJECT.id] };
    const failed = inspection({ docNo: 'QI/26-27/0009', status: 'posted', result: 'fail', open: true, outcome: 'fail', createdBy: newId() });
    let body: Record<string, unknown> | undefined;
    const created = inspection({ templateId: failed.templateId, createdBy: supervisor.id, reinspectionOf: failed.id, reinspectionOfNo: failed.docNo });
    server.use(
      http.get('/api/me', () => HttpResponse.json(supervisor)),
      http.get(`/api/qa-inspections/${failed.id}`, () => HttpResponse.json(failed)),
      http.get('/api/qa-templates', () => HttpResponse.json([])),
      http.get(`/api/qa-inspections/${created.id}`, () => HttpResponse.json(created)),
      http.post('/api/qa-inspections', async ({ request }) => {
        body = await request.json() as Record<string, unknown>;
        return HttpResponse.json(created, { status: 201 });
      }),
    );
    renderApp(`/quality/${failed.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Re-inspect' }));
    const milestone = screen.getByLabelText('Billing milestone (optional)');
    expect(milestone).toHaveProperty('readOnly', true);
    expect(milestone).toHaveProperty('value', 'Plinth');
    expect(screen.queryByLabelText('Site')).toBeNull();
    expect(screen.queryByLabelText('Checklist')).toBeNull();
    expect(screen.getByText(/Same site, checklist and milestone as/)).toBeTruthy();
    expect(screen.getByText('The recorded checks, critical flags and hints are reused, even if the checklist was changed or retired.')).toBeTruthy();
    expect(screen.queryByText(/frees its milestone/)).toBeNull();
    const location = screen.getByLabelText(/^Where/);
    await userEvent.clear(location);
    await userEvent.type(location, 'Grid A1, repaired footing');
    await userEvent.click(screen.getByRole('button', { name: 'Start checklist' }));
    await waitFor(() => expect(body).toMatchObject({ projectId: failed.projectId, templateId: failed.templateId,
      milestone: failed.milestone, reinspectionOf: failed.id, location: 'Grid A1, repaired footing' }));
  });

  // Code check 14 Dec, I-1: a failure must say whose work it is, or it holds every contractor on that stage.
  it("asks whose work is checked when a billing stage is named, and sends that contractor's work order", async () => {
    const supervisor = { ...user('supervisor'), projectIds: [PROJECT.id] };
    const templateId = newId();
    const orderId = newId();
    let body: Record<string, unknown> | undefined;
    const created = inspection({ templateId, createdBy: supervisor.id });
    server.use(
      http.get('/api/me', () => HttpResponse.json(supervisor)),
      http.get('/api/qa-inspections', () => HttpResponse.json([])),
      http.get('/api/quality/summary', () => HttpResponse.json(null, { status: 404 })),
      http.get('/api/qa-templates', () => HttpResponse.json([{ id: templateId, code: 'SLAB', name: 'Slab before concreting', stage: 'rcc_slab', active: true, itemCount: 2 }])),
      http.get('/api/work-orders', ({ request }) => {
        expect(new URL(request.url).searchParams.get('projectId')).toBe(PROJECT.id);
        return HttpResponse.json([{ id: orderId, docNo: 'WO/26-27/0004', title: 'Plumbing sleeves', contractorName: 'Sharma Plumbing' }]);
      }),
      http.get(`/api/work-orders/${orderId}`, () => HttpResponse.json({ id: orderId, milestones: [{ name: 'First floor slab' }] })),
      http.get(`/api/qa-inspections/${created.id}`, () => HttpResponse.json(created)),
      http.post('/api/qa-inspections', async ({ request }) => {
        body = await request.json() as Record<string, unknown>;
        return HttpResponse.json(created, { status: 201 });
      }),
    );
    renderApp('/quality');
    await userEvent.click((await screen.findAllByRole('button', { name: /New inspection/ }))[0]!);
    await userEvent.selectOptions(screen.getByLabelText('Site'), PROJECT.id);
    await userEvent.selectOptions(screen.getByLabelText('Checklist'), templateId);
    await userEvent.type(screen.getByLabelText(/^Where/), 'Block A slab');
    await userEvent.type(screen.getByLabelText('Billing milestone (optional)'), 'First floor slab');
    const startButton = screen.getByRole('button', { name: 'Start checklist' });
    expect(startButton).toHaveProperty('disabled', true);
    expect(screen.getByText(/Choose whose work this is above/)).toBeTruthy();
    const whose = screen.getByLabelText(/^Whose work/);
    await waitFor(() => expect(screen.getByRole('option', { name: /Sharma Plumbing/ })).toBeTruthy());
    expect(screen.getByRole('option', { name: 'Whole site: every contractor on this stage' })).toBeTruthy();
    await userEvent.selectOptions(whose, orderId);
    expect(startButton).toHaveProperty('disabled', false);
    await userEvent.click(startButton);
    await waitFor(() => expect(body).toMatchObject({ projectId: PROJECT.id, templateId, milestone: 'First floor slab', workOrderId: orderId }));
    expect(body).not.toHaveProperty('projectWide');
  });

  it('repairs an older draft milestone without losing the marks entered before recovery', async () => {
    const supervisor = { ...user('supervisor', ME), projectIds: [PROJECT.id] };
    const source = inspection({ status: 'posted', result: 'fail', docNo: 'QI/26-27/0010', milestone: 'Plinth', open: true });
    let draft = inspection({ templateId: source.templateId, reinspectionOf: source.id, reinspectionOfNo: source.docNo, milestone: 'Slab 2' });
    let patched: { milestone?: string; items?: Array<{ lineNo: number; result: 'pass' | 'fail' | 'na' | null; remark: string | null }> } | undefined;
    server.use(
      http.get('/api/me', () => HttpResponse.json(supervisor)),
      http.get(`/api/qa-inspections/${draft.id}`, () => HttpResponse.json(draft)),
      http.get(`/api/qa-inspections/${source.id}`, () => HttpResponse.json(source)),
      http.patch(`/api/qa-inspections/${draft.id}`, async ({ request }) => {
        patched = await request.json() as typeof patched;
        draft = { ...draft, milestone: patched!.milestone!, updatedAt: '2026-12-12T06:01:00Z', items: draft.items.map((i) => ({ ...i, ...patched!.items!.find((p) => p.lineNo === i.lineNo) })) };
        return HttpResponse.json(draft);
      }),
    );
    renderApp(`/quality/${draft.id}`);
    const recover = await screen.findByRole('button', { name: 'Restore original milestone' });
    expect(screen.queryByText(/can be billed/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Send for sign-off' })).toHaveProperty('disabled', true);
    await userEvent.click((await screen.findAllByRole('radio', { name: 'Fail' }))[0]!);
    await userEvent.type(screen.getByRole('textbox', { name: 'Check 1 remark' }), 'Spacing still needs adjustment');
    await userEvent.click(screen.getByRole('button', { name: 'Pass the rest' }));
    await userEvent.click(recover);
    await waitFor(() => expect(patched).toMatchObject({ milestone: 'Plinth', items: [
      { lineNo: 1, result: 'fail', remark: 'Spacing still needs adjustment' },
      { lineNo: 2, result: 'pass', remark: null },
    ] }));
    expect(await screen.findByDisplayValue('Spacing still needs adjustment')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Restore original milestone' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Send for sign-off' })).toHaveProperty('disabled', false);
  });

  it('keeps typed marks while retrying the original inspection after a failed lookup', async () => {
    const supervisor = { ...user('supervisor', ME), projectIds: [PROJECT.id] };
    const source = inspection({ status: 'posted', result: 'fail', docNo: 'QI/26-27/0011', milestone: 'Plinth', open: true });
    const draft = inspection({ templateId: source.templateId, reinspectionOf: source.id, reinspectionOfNo: source.docNo });
    server.use(
      http.get('/api/me', () => HttpResponse.json(supervisor)),
      http.get(`/api/qa-inspections/${draft.id}`, () => HttpResponse.json(draft)),
      http.get(`/api/qa-inspections/${source.id}`, () => new HttpResponse(null, { status: 503 })),
    );
    renderApp(`/quality/${draft.id}`);
    await userEvent.click((await screen.findAllByRole('radio', { name: 'Fail' }))[0]!);
    await userEvent.type(screen.getByRole('textbox', { name: 'Check 1 remark' }), 'Keep this field note');
    const retry = await screen.findByRole('button', { name: 'Retry original inspection' });
    expect(screen.getByRole('button', { name: 'Send for sign-off' })).toHaveProperty('disabled', true);
    server.use(http.get(`/api/qa-inspections/${source.id}`, () => HttpResponse.json(source)));
    await userEvent.click(retry);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send for sign-off' })).toHaveProperty('disabled', false));
    expect(screen.getByRole('textbox', { name: 'Check 1 remark' })).toHaveProperty('value', 'Keep this field note');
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
    expect(screen.getByText(/cannot be billed or marked done for “Plinth”/)).toBeTruthy();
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
    const s: SnagDetail & {updatedAt:string} = {
      id: newId(), docNo: 'SNG/26-27/0004', projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, unit: 'Flat 302', location: 'Master bathroom',
      description: 'Tile hollow near the drain', category: 'tiling', severity: 'major', assigneeType: 'contractor', assigneeUserId: null, assigneeContractorId: newId(), assigneeName: 'Ram Civil Works',
      updatedAt:NOW, dueDate: '2026-12-20', status: 'fixed', closedAt: null, overdue: false, photoCount: 1, createdBy: newId(), createdAt: NOW, createdByName: 'Site supervisor', attachments: [],
      fixes: [{ id: fixId, note: 'Relaid 4 tiles with fresh adhesive', status: 'submitted', createdBy: newId(), byName: 'Site supervisor', createdAt: NOW, updatedAt: NOW, attachments: [], history: [] }],
    };
    const accepted = vi.fn(),manager=user('manager');
    server.use(
      http.get('/api/me', () => HttpResponse.json(manager)),
      http.get(`/api/snags/${s.id}`, () => HttpResponse.json(s)),
      http.get(`/api/rectifications/${fixId}`,()=>HttpResponse.json({...s.fixes[0],projectId:s.projectId,subjectType:'snag',subjectId:s.id,subject:s})),
      http.post(`/api/rectifications/${fixId}/approve`, async ({request}) => {
        accepted({body:await request.json(),revision:request.headers.get('if-match')});
        s.status='closed';s.updatedAt='2026-12-13T06:00:00.000Z';s.fixes=s.fixes.map(f=>({...f,status:'posted' as const,updatedAt:s.updatedAt}));
        return HttpResponse.json(s);
      }),
    );
    renderApp(`/snags/${s.id}`);
    expect(await screen.findByText('Relaid 4 tiles with fresh adhesive')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Not fixed' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Accept fix' }));
    await waitFor(()=>expect((screen.getByRole('button',{name:'Accept'}) as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(screen.getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(accepted).toHaveBeenCalledExactlyOnceWith({body:{expectedOperatorId:manager.id,expectedSubjectUpdatedAt:NOW,expectedAttachmentIds:[]},revision:JSON.stringify(NOW)}));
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


describe('Reinspection checklist snapshots', () => {
  it.each(['wording', 'critical flag', 'hint', 'stage', 'name'])('retains entries and blocks a legacy draft after %s drift', async changed => {
    const supervisor = { ...user('supervisor', ME), projectIds: [PROJECT.id] };
    const original = inspection({ docNo: 'QI/26-27/RECHECK', status: 'posted', result: 'fail', open: true, outcome: 'fail' });
    const draft = inspection({ templateId: original.templateId, reinspectionOf: original.id, reinspectionOfNo: original.docNo });
    if (changed === 'wording') draft.items[0]!.text = 'Fictional replacement check';
    if (changed === 'critical flag') draft.items[0]!.critical = false;
    if (changed === 'hint') draft.items[0]!.hint = 'Fictional different tolerance';
    if (changed === 'stage') draft.stage = 'finishing';
    if (changed === 'name') draft.templateName = 'Fictional replacement checklist';
    const writes: string[] = [];
    server.use(
      http.get('/api/me', () => HttpResponse.json(supervisor)),
      http.get(`/api/qa-inspections/${original.id}`, () => HttpResponse.json(original)),
      http.get(`/api/qa-inspections/${draft.id}`, () => HttpResponse.json(draft)),
      http.patch(`/api/qa-inspections/${draft.id}`, () => { writes.push('patch'); return HttpResponse.json(draft); }),
      http.post(`/api/qa-inspections/${draft.id}/submit`, () => { writes.push('submit'); return HttpResponse.json(draft); }),
    );
    renderApp(`/quality/${draft.id}`);
    expect(await screen.findByText('This draft has different checks')).toBeTruthy();
    await userEvent.click(screen.getAllByRole('radio', { name: 'Fail' })[0]!);
    await userEvent.type(screen.getByRole('textbox', { name: 'Check 1 remark' }), 'Fictional retained repair observation');
    expect(screen.getByRole('textbox', { name: 'Check 1 remark' })).toHaveProperty('value', 'Fictional retained repair observation');
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Send for sign-off' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Discard' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('link', { name: 'Open original inspection' }).getAttribute('href')).toBe('/quality/' + original.id);
    expect(writes).toEqual([]);
  });

  it('withholds sign-off for a submitted incompatible checklist but leaves manager send-back available', async () => {
    const manager = user('manager');
    const original = inspection({ docNo: 'QI/26-27/RECHECK', status: 'posted', result: 'fail', open: true, outcome: 'fail' });
    const submitted = inspection({ templateId: original.templateId, reinspectionOf: original.id, reinspectionOfNo: original.docNo, status: 'submitted', result: 'pass', outcome: 'pass', docNo: 'QI/26-27/LEGACY', createdByRole: 'supervisor' });
    submitted.items = submitted.items.slice(1);
    server.use(
      http.get('/api/me', () => HttpResponse.json(manager)),
      http.get(`/api/qa-inspections/${original.id}`, () => HttpResponse.json(original)),
      http.get(`/api/qa-inspections/${submitted.id}`, () => HttpResponse.json(submitted)),
    );
    renderApp(`/quality/${submitted.id}`);
    expect(await screen.findByText('This re-inspection has different checks')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sign off' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Send back' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('link', { name: 'Open original inspection' }).getAttribute('href')).toBe('/quality/' + original.id);
  });
});
