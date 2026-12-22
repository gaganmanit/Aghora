import type { DprCreate } from '@aghora/shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, user } from '../../test-fixtures';
import { testQueryClient, expectEachMessageOnceOnPage } from '../../test-utils';
import { todayIst } from '../../workflow';
import { DprForm } from './DprForm';
import { dprContextKey, dprKey, type DprContext, type DprDetail } from './types';
import type { Attachment } from '../../workflow';

// Pass 7 (4.9): whatever state a test ends in, the screen says each thing once.
afterEach(() => expectEachMessageOnceOnPage());

const server = setupServer(),
  owner = user('owner'),
  id = newId();
const date = todayIst(),
  T0 = '2026-12-13T01:00:00.000Z';
const bytes = new Uint8Array([4, 5, 6, 7]);
const photo = new File([bytes], 'fictional-site.jpg', { type: 'image/jpeg' });
let context: DprContext, projects: Array<typeof PROJECT>, report: DprDetail;
let creates: DprCreate[], patches: Record<string, unknown>[], uploads: number, submits: number, blobReads: number;
let uploadMode: 'reject' | 'lost' | 'ok';
let contextFails: boolean, projectsFail: boolean, blobFails: boolean, blobBytes: Uint8Array;
const attachment = (): Attachment => ({
  id: newId(),
  filename: photo.name,
  mime: photo.type,
  size: photo.size,
  uploadedBy: owner.id,
  at: T0,
});
function fromInput(input: DprCreate, updatedAt = T0): DprDetail {
  return {
    id,
    docNo: null,
    projectId: PROJECT.id,
    projectCode: PROJECT.code,
    projectName: PROJECT.name,
    reportDate: date,
    weather: input.weather,
    weatherNote: input.weatherNote ?? null,
    machinery: input.machinery ?? null,
    notes: input.notes ?? null,
    status: 'draft',
    submittedAt: null,
    reviewedAt: null,
    createdBy: owner.id,
    createdByName: owner.name,
    createdAt: T0,
    updatedAt,
    manpower: input.manpower.map((line) => ({
      source: 'contractor',
      contractorId: line.contractorId,
      contractorName: 'Fictional crew',
      trade: line.trade,
      headcount: line.headcount,
      note: line.note ?? null,
      live: true,
    })),
    totalHeadcount: 0,
    work: input.work.map((line, index) => ({
      lineNo: index + 1,
      activity: line.activity,
      location: line.location ?? null,
      qty: line.qty ?? null,
      uom: line.uom ?? null,
      pctComplete: line.pctComplete ?? null,
      woItemId: line.woItemId ?? null,
      woItemDescription: null,
      woNo: null,
      contractorId: line.contractorId ?? null,
      contractorName: null,
      normId: line.normId ?? null,
      normName: null,
    })),
    materials: input.materials.map((line, index) => ({
      lineNo: index + 1,
      itemId: line.itemId,
      itemName: 'Fictional material',
      uom: 'bag',
      qty: line.qty,
      contractorId: line.contractorId ?? null,
      contractorName: null,
      note: line.note ?? null,
    })),
    hindrances: input.hindrances.map((line, index) => ({
      id: newId(),
      lineNo: index + 1,
      category: line.category,
      description: line.description,
      hoursLost: line.hoursLost == null ? null : String(line.hoursLost),
      status: 'open',
      resolvedAt: null,
      resolvedByName: null,
      resolutionNote: null,
    })),
    alignment: [],
    received: [],
    issued: [],
    attachments: [],
    history: [],
  };
}
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
beforeEach(() => {
  let preview = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:recovery-${++preview}`);
  localStorage.clear();
  setTokens({ accessToken: 'test', refreshToken: 'test' });
  context = { projectId: PROJECT.id, date, existing: null, direct: [], received: [], issued: [], openHindrances: [], woItems: [] };
  projects = [PROJECT];
  creates = [];
  patches = [];
  uploads = 0;
  submits = 0;
  blobReads = 0;
  uploadMode = 'reject';
  contextFails = false;
  projectsFail = false;
  blobFails = false;
  blobBytes = bytes;
  report = fromInput({ projectId: PROJECT.id, reportDate: date, weather: 'clear', manpower: [], work: [], materials: [], hindrances: [] });
  server.use(
    http.get('/api/me', () => HttpResponse.json(owner)),
    http.get('/api/projects', () => (projectsFail ? new HttpResponse(null, { status: 503 }) : HttpResponse.json(projects))),
    http.get('/api/projects/:id/dpr-context/:date', () =>
      contextFails ? new HttpResponse(null, { status: 503 }) : HttpResponse.json(context),
    ),
    http.get('/api/contractors', () => HttpResponse.json([])),
    http.get('/api/norms', () => HttpResponse.json([])),
    http.get('/api/dpr/' + id, () => HttpResponse.json(report)),
    http.post('/api/dpr', async ({ request }) => {
      const input = (await request.json()) as DprCreate;
      creates.push(input);
      report = fromInput(input);
      context = { ...context, existing: { id, status: 'draft' } };
      return HttpResponse.json(report, { status: 201 });
    }),
    http.patch('/api/dpr/' + id, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      patches.push(body);
      if (body.expectedUpdatedAt !== report.updatedAt)
        return HttpResponse.json({ code: 'DPR_CHANGED', message: 'The report changed.' }, { status: 409 });
      const priorFiles = report.attachments;
      report = {
        ...fromInput({ ...creates[0]!, ...body } as DprCreate, `2026-12-13T01:00:${String(patches.length).padStart(2, '0')}.000Z`),
        attachments: priorFiles,
      };
      return HttpResponse.json(report);
    }),
    http.post('/api/files', () => {
      uploads++;
      if (uploadMode === 'reject') return new HttpResponse(null, { status: 503 });
      const file = attachment();
      report = { ...report, attachments: [...report.attachments, file] };
      return uploadMode === 'lost' ? new HttpResponse(null, { status: 503 }) : HttpResponse.json(file, { status: 201 });
    }),
    http.get('/api/files/:id', () => {
      blobReads++;
      return blobFails ? new HttpResponse(null, { status: 503 }) : new HttpResponse(blobBytes, { headers: { 'content-type': photo.type } });
    }),
    http.post('/api/dpr/' + id + '/submit', () => {
      submits++;
      report = { ...report, status: 'submitted', docNo: 'DPR/26-27/00881' };
      context = { ...context, existing: { id, status: 'submitted' } };
      return HttpResponse.json(report);
    }),
  );
});
function mount(existing?: DprDetail) {
  const qc = testQueryClient(),
    onSaved = vi.fn();
  render(
    <QueryClientProvider client={qc}>
      <DprForm dpr={existing} projectId={PROJECT.id} onSaved={onSaved} />
    </QueryClientProvider>,
  );
  return { qc, onSaved };
}
async function fill() {
  await userEvent.click(await screen.findByRole('button', { name: 'Add work done' }));
  await userEvent.type(screen.getByLabelText('What was done'), 'Fictional wall work');
  await userEvent.type(screen.getByLabelText('Where'), 'Fictional block A');
  await userEvent.type(screen.getByLabelText('Quantity'), '12.125');
  await userEvent.type(screen.getByLabelText('Unit'), 'sqm');
  await userEvent.type(screen.getByLabelText('Notes'), 'Keep this site note');
  await userEvent.upload(screen.getByLabelText(/Take a photo/), photo);
}
function retained() {
  expect(screen.getByLabelText('What was done')).toHaveProperty('value', 'Fictional wall work');
  expect(screen.getByLabelText('Quantity')).toHaveProperty('value', '12.125');
  expect(screen.getByLabelText('Notes')).toHaveProperty('value', 'Keep this site note');
  expect(screen.getByRole('img', { name: 'Photo 1' })).toBeTruthy();
}
async function failed() {
  const mounted = mount();
  await fill();
  await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
  await waitFor(() => expect(uploads).toBe(1));
  return mounted;
}

it('retains the same report and camera file when context discovers its own committed draft after upload failure', async () => {
  const { qc, onSaved } = await failed();
  await act(async () => {
    await qc.refetchQueries({ queryKey: dprContextKey(PROJECT.id, date) });
  });
  retained();
  await userEvent.click(screen.getByRole('button', { name: 'Check saved report' }));
  await screen.findByText('Draft checked');
  await userEvent.click(await screen.findByRole('button', { name: 'Continue saved report' }));
  retained();
  expect(patches).toHaveLength(0);
  expect(uploads).toBe(1);
  expect(submits).toBe(0);
  uploadMode = 'ok';
  await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(creates).toHaveLength(1);
  expect(patches).toHaveLength(1);
  expect(patches[0]?.expectedUpdatedAt).toBe(T0);
  expect(uploads).toBe(2);
  expect(submits).toBe(1);
});

it.each(['context', 'projects'] as const)(
  'keeps typed work and photos after a transient %s refresh fails and checks again without writing',
  async (source) => {
    const { qc } = await failed();
    if (source === 'context') contextFails = true;
    else projectsFail = true;
    await act(async () => {
      await qc.refetchQueries({ queryKey: source === 'context' ? dprContextKey(PROJECT.id, date) : ['projects'] });
    });
    retained();
    expect(screen.getByRole('button', { name: 'Submit' })).toHaveProperty('disabled', true);
    await userEvent.click(screen.getByRole('button', { name: 'Check saved report' }));
    await screen.findByText('Could not check this report');
    retained();
    expect(patches).toHaveLength(0);
    expect(submits).toBe(0);
  },
);

it('recognizes exact saved photo bytes after a lost upload response and does not upload it again', async () => {
  uploadMode = 'lost';
  const { onSaved } = await failed();
  await userEvent.click(screen.getByRole('button', { name: 'Check saved report' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Continue saved report' }));
  retained();
  expect(blobReads).toBe(1);
  expect(uploads).toBe(1);
  expect(submits).toBe(0);
  await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(creates).toHaveLength(1);
  expect(uploads).toBe(1);
  expect(submits).toBe(1);
});

it.each(['different bytes', 'unavailable bytes', 'another uploader', 'two unknown files'])(
  'keeps an inconclusive %s upload in review without resending',
  async (scenario) => {
    uploadMode = 'lost';
    await failed();
    if (scenario === 'different bytes') blobBytes = new Uint8Array([9, 9, 9, 9]);
    if (scenario === 'unavailable bytes') blobFails = true;
    if (scenario === 'another uploader')
      report = { ...report, attachments: report.attachments.map((file) => ({ ...file, uploadedBy: newId() })) };
    if (scenario === 'two unknown files') report = { ...report, attachments: [...report.attachments, attachment()] };
    await userEvent.click(screen.getByRole('button', { name: 'Check saved report' }));
    await screen.findByText('Photo upload needs review');
    retained();
    expect(screen.queryByRole('button', { name: 'Continue saved report' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Submit' })).toHaveProperty('disabled', true);
    const open = screen.getByRole('link', { name: 'Open saved report' });
    expect(open).toHaveProperty('target', '_blank');
    expect(screen.getByRole('link', { name: 'Save photo 1' })).toHaveProperty('download', photo.name);
    expect(creates).toHaveLength(1);
    expect(uploads).toBe(1);
    expect(patches).toHaveLength(0);
    expect(submits).toBe(0);
  },
);

it.each(['different report', 'submitted', 'assignment removed'])(
  'keeps the original work and blocks all writes after %s',
  async (scenario) => {
    const { qc } = await failed();
    if (scenario === 'different report') context = { ...context, existing: { id: newId(), status: 'draft' } };
    if (scenario === 'submitted') {
      context = { ...context, existing: { id, status: 'submitted' } };
      report = { ...report, status: 'submitted' };
    }
    if (scenario === 'assignment removed') projects = [{ ...PROJECT, id: newId(), code: 'FIC-OTHER' }];
    await act(async () => {
      await qc.refetchQueries({ queryKey: scenario === 'assignment removed' ? ['projects'] : dprContextKey(PROJECT.id, date) });
    });
    retained();
    expect(screen.getByLabelText('Site')).toHaveProperty('value', PROJECT.id);
    expect(screen.getByRole('button', { name: 'Submit' })).toHaveProperty('disabled', true);
    await userEvent.click(screen.getByRole('button', { name: 'Check saved report' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check saved report' })).toHaveProperty('disabled', false));
    expect(screen.queryByRole('button', { name: 'Continue saved report' })).toBeNull();
    retained();
    expect(creates).toHaveLength(1);
    expect(patches).toHaveLength(0);
    expect(uploads).toBe(1);
    expect(submits).toBe(0);
  },
);

it('retains changed local work after DPR_CHANGED without rebasing or uploading', async () => {
  const { onSaved } = await failed();
  await userEvent.click(screen.getByRole('button', { name: 'Check saved report' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Continue saved report' }));
  server.use(
    http.patch('/api/dpr/' + id, async ({ request }) => {
      patches.push((await request.json()) as Record<string, unknown>);
      report = { ...report, notes: 'Other editor note', updatedAt: '2026-12-13T01:00:01.000Z' };
      return HttpResponse.json({ code: 'DPR_CHANGED', message: 'The report changed.' }, { status: 409 });
    }),
  );
  await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
  await screen.findByText('Saved report changed');
  retained();
  await userEvent.click(screen.getByRole('button', { name: 'Check saved report' }));
  await screen.findByRole('link', { name: 'Open saved report' });
  expect(screen.queryByRole('button', { name: 'Continue saved report' })).toBeNull();
  retained();
  expect(patches).toHaveLength(1);
  expect(uploads).toBe(1);
  expect(submits).toBe(0);
  expect(onSaved).not.toHaveBeenCalled();
});

it('uses each confirmed PATCH response revision for the next save', async () => {
  const input: DprCreate = {
    projectId: PROJECT.id,
    reportDate: date,
    weather: 'clear',
    manpower: [],
    work: [{ activity: 'Initial work' }],
    materials: [],
    hindrances: [],
  };
  creates = [input];
  report = fromInput(input);
  context = { ...context, existing: { id, status: 'draft' } };
  const { onSaved } = mount(report);
  await userEvent.type(await screen.findByLabelText('Notes'), 'First edit');
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  await userEvent.type(screen.getByLabelText('Notes'), ' second edit');
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(2));
  expect(patches.map((body) => body.expectedUpdatedAt)).toEqual([T0, '2026-12-13T01:00:01.000Z']);
});

it('uses one create when two submit events arrive before the pending render', async () => {
  uploadMode = 'ok';
  const { qc, onSaved } = mount();
  await fill();
  const form = screen.getByRole('button', { name: 'Submit' }).closest('form')!;
  await act(async () => {
    fireEvent.submit(form);
    fireEvent.submit(form);
  });
  await waitFor(() =>
    expect(
      qc
        .getMutationCache()
        .getAll()
        .every((m) => m.state.status !== 'pending'),
    ).toBe(true),
  );
  expect(creates).toHaveLength(1);
  expect(uploads).toBe(1);
  expect(submits).toBe(1);
  expect(onSaved).toHaveBeenCalledTimes(1);
});

it('recovers an unsaved report explicitly after a failed initial create and a fresh empty context', async () => {
  server.use(
    http.post('/api/dpr', async ({ request }) => {
      const input = (await request.json()) as DprCreate;
      creates.push(input);
      if (creates.length === 1) return new HttpResponse(null, { status: 503 });
      report = fromInput(input);
      context = { ...context, existing: { id, status: 'draft' } };
      return HttpResponse.json(report, { status: 201 });
    }),
  );
  uploadMode = 'ok';
  const { onSaved } = mount();
  await fill();
  await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Check saved report' }));
  await screen.findByText('No saved report for this day');
  await userEvent.click(await screen.findByRole('button', { name: 'Continue editing' }));
  retained();
  expect(creates).toHaveLength(1);
  expect(uploads).toBe(0);
  expect(patches).toHaveLength(0);
  await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(creates).toHaveLength(2);
  expect(patches).toHaveLength(0);
  expect(uploads).toBe(1);
  expect(submits).toBe(1);
});

it('recovers an untouched server context after a pre-save connection failure without discarding entered work', async () => {
  const { qc } = mount();
  await fill();
  contextFails = true;
  await act(async () => {
    await qc.refetchQueries({ queryKey: dprContextKey(PROJECT.id, date) });
  });
  retained();
  contextFails = false;
  await userEvent.click(await screen.findByRole('button', { name: 'Check saved report' }));
  await screen.findByText('No saved report for this day');
  await userEvent.click(await screen.findByRole('button', { name: 'Continue editing' }));
  retained();
  expect(creates).toHaveLength(0);
  expect(patches).toHaveLength(0);
  expect(uploads).toBe(0);
  expect(screen.getByRole('button', { name: 'Submit' })).toHaveProperty('disabled', false);
});

it('does not adopt an unknown report after a lost creation response and keeps local evidence for separate review', async () => {
  server.use(
    http.post('/api/dpr', async ({ request }) => {
      const input = (await request.json()) as DprCreate;
      creates.push(input);
      report = fromInput(input);
      context = { ...context, existing: { id, status: 'draft' } };
      return new HttpResponse(null, { status: 503 });
    }),
  );
  mount();
  await fill();
  await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Check saved report' }));
  const open = await screen.findByRole('link', { name: 'Open saved report' });
  expect(open).toHaveProperty('target', '_blank');
  expect(open).toHaveProperty('href', expect.stringContaining('/dpr/' + id));
  retained();
  expect(screen.queryByRole('button', { name: 'Continue saved report' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Submit' })).toHaveProperty('disabled', true);
  expect(patches).toHaveLength(0);
  expect(uploads).toBe(0);
});

it('keeps a definitive initial validation error editable instead of requiring an unavailable saved draft', async () => {
  server.use(
    http.post('/api/dpr', async ({ request }) => {
      const input = (await request.json()) as DprCreate;
      creates.push(input);
      return creates.length === 1
        ? HttpResponse.json({ code: 'VALIDATION', message: 'Review the work quantity.' }, { status: 422 })
        : HttpResponse.json((report = fromInput(input)), { status: 201 });
    }),
  );
  uploadMode = 'ok';
  const { onSaved } = mount();
  await fill();
  await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
  await screen.findByText('Review the work quantity.');
  retained();
  await userEvent.clear(screen.getByLabelText('Quantity'));
  await userEvent.type(screen.getByLabelText('Quantity'), '12.250');
  await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(creates).toHaveLength(2);
  expect(uploads).toBe(1);
  expect(submits).toBe(1);
});

it('removes a previous Continue confirmation when a subsequent saved-report lookup fails', async () => {
  await failed();
  await userEvent.click(screen.getByRole('button', { name: 'Check saved report' }));
  await screen.findByRole('button', { name: 'Continue saved report' });
  server.use(http.get('/api/dpr/' + id, () => new HttpResponse(null, { status: 503 })));
  await userEvent.click(screen.getByRole('button', { name: 'Check saved report' }));
  await screen.findByText('Could not check this report');
  retained();
  expect(screen.queryByRole('button', { name: 'Continue saved report' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Submit' })).toHaveProperty('disabled', true);
});

it('round-trips existing contractor and material notes through a normal draft edit', async () => {
  const contractorId = newId(),
    itemId = newId();
  const input: DprCreate = {
    projectId: PROJECT.id,
    reportDate: date,
    weather: 'clear',
    manpower: [{ contractorId, trade: 'Mason', headcount: 2, note: 'Fictional crew safety instruction' }],
    work: [{ activity: 'Initial work' }],
    materials: [{ itemId, qty: '1.250', contractorId, note: 'Fictional material issue note' }],
    hindrances: [],
  };
  creates = [input];
  report = fromInput(input);
  context = {
    ...context,
    existing: { id, status: 'draft' },
    issued: [{ itemId, itemName: 'Fictional material', uom: 'bag', qty: '5.000' }],
  };
  server.use(
    http.get('/api/contractors', () =>
      HttpResponse.json([{ id: contractorId, name: 'Fictional contractor', active: true, model: 'sqft_rate' }]),
    ),
  );
  const { onSaved } = mount(report);
  await userEvent.type(await screen.findByLabelText('Notes'), 'A separate general note');
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(patches[0]).toMatchObject({
    manpower: [{ note: 'Fictional crew safety instruction' }],
    materials: [{ note: 'Fictional material issue note' }],
  });
});

it.each(['manpower', 'materials'] as const)('does not accept a saved copy where only %s note changed', async (section) => {
  const contractorId = newId(),
    itemId = newId();
  const input: DprCreate = {
    projectId: PROJECT.id,
    reportDate: date,
    weather: 'clear',
    manpower: [{ contractorId, trade: 'Mason', headcount: 2, note: 'Original crew note' }],
    work: [{ activity: 'Fictional wall work', qty: '12.125', uom: 'sqm' }],
    materials: [{ itemId, qty: '1.250', note: 'Original issue note' }],
    hindrances: [],
  };
  creates = [input];
  report = fromInput(input);
  context = {
    ...context,
    existing: { id, status: 'draft' },
    issued: [{ itemId, itemName: 'Fictional material', uom: 'bag', qty: '5.000' }],
  };
  server.use(
    http.get('/api/contractors', () =>
      HttpResponse.json([{ id: contractorId, name: 'Fictional contractor', active: true, model: 'sqft_rate' }]),
    ),
  );
  const { qc } = mount(report);
  await userEvent.type(await screen.findByLabelText('Notes'), 'Keep this site note');
  await userEvent.upload(screen.getByLabelText(/Take a photo/), photo);
  report = {
    ...report,
    updatedAt: '2026-12-13T01:00:01.000Z',
    ...(section === 'manpower'
      ? { manpower: report.manpower.map((line) => ({ ...line, note: 'Other tab changed crew note' })) }
      : { materials: report.materials.map((line) => ({ ...line, note: 'Other tab changed material note' })) }),
  };
  await act(async () => qc.setQueryData(dprKey(id), report));
  await userEvent.click(await screen.findByRole('button', { name: 'Check saved report' }));
  await screen.findByText('Saved report changed');
  expect(screen.queryByRole('button', { name: 'Continue saved report' })).toBeNull();
  expect(screen.getByLabelText('Notes')).toHaveProperty('value', 'Keep this site note');
  expect(uploads).toBe(0);
  expect(patches).toHaveLength(0);
});

it.each(['created', 'resumed'] as const)('submits with the last acknowledged %s revision in If-Match', async (stage) => {
  let ifMatch: string | null = null;
  server.use(
    http.post('/api/dpr/' + id + '/submit', ({ request }) => {
      ifMatch = request.headers.get('if-match');
      submits++;
      report = { ...report, status: 'submitted' };
      return HttpResponse.json(report);
    }),
  );
  let onSaved;
  if (stage === 'resumed') {
    ({ onSaved } = await failed());
    await userEvent.click(screen.getByRole('button', { name: 'Check saved report' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Continue saved report' }));
  } else {
    ({ onSaved } = mount());
    await fill();
  }
  uploadMode = 'ok';
  await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(ifMatch).toBe('"' + (stage === 'created' ? T0 : '2026-12-13T01:00:01.000Z') + '"');
});

it('does not rebase an unsaved blocker edit across a newly recorded resolution', async () => {
  const input: DprCreate = {
    projectId: PROJECT.id,
    reportDate: date,
    weather: 'clear',
    manpower: [],
    work: [],
    materials: [],
    hindrances: [{ category: 'material', description: 'Original drawing blocker', hoursLost: 1 }],
  };
  creates = [input];
  report = fromInput(input);
  context = { ...context, existing: { id, status: 'draft' } };
  const { qc } = mount(report);
  await userEvent.clear(await screen.findByLabelText('What happened'));
  await userEvent.type(screen.getByLabelText('What happened'), 'Local revised drawing blocker');
  report = {
    ...report,
    updatedAt: '2026-12-13T01:00:01.000Z',
    hindrances: report.hindrances.map((h) => ({
      ...h,
      status: 'resolved',
      resolvedAt: '2026-12-13T01:00:01.000Z',
      resolutionNote: 'Drawing issued by another tab',
    })),
  };
  await act(async () => qc.setQueryData(dprKey(id), report));
  await userEvent.click(await screen.findByRole('button', { name: 'Check saved report' }));
  await screen.findByText('Saved report changed');
  expect(screen.queryByRole('button', { name: 'Continue saved report' })).toBeNull();
  expect(screen.getByLabelText('What happened')).toHaveProperty('value', 'Local revised drawing blocker');
  expect(patches).toHaveLength(0);
  expect(uploads).toBe(0);
  expect(submits).toBe(0);
});

it('keeps and sends only the second local file after byte-confirming the first lost response', async () => {
  const second = new File([new Uint8Array([8, 8, 8, 8])], 'fictional-second.jpg', { type: 'image/jpeg' });
  server.use(
    http.post('/api/files', () => {
      uploads++;
      const file = { ...attachment(), filename: uploads === 1 ? photo.name : second.name };
      report = { ...report, attachments: [...report.attachments, file] };
      return uploads === 1 ? new HttpResponse(null, { status: 503 }) : HttpResponse.json(file, { status: 201 });
    }),
  );
  const { onSaved } = mount();
  await fill();
  await userEvent.upload(screen.getByLabelText(/Take another photo/), second);
  await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Check saved report' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Continue saved report' }));
  expect(screen.getByRole('img', { name: 'Photo 2' })).toBeTruthy();
  expect(uploads).toBe(1);
  expect(blobReads).toBe(1);
  await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(creates).toHaveLength(1);
  expect(uploads).toBe(2);
  expect(report.attachments).toHaveLength(2);
});

it('does not duplicate a photo that appears after checking but before the retry PATCH returns', async () => {
  const { onSaved } = await failed();
  await userEvent.click(screen.getByRole('button', { name: 'Check saved report' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Continue saved report' }));
  server.use(
    http.patch('/api/dpr/' + id, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      patches.push(body);
      report = { ...fromInput({ ...creates[0]!, ...body } as DprCreate, '2026-12-13T01:00:01.000Z'), attachments: [attachment()] };
      return HttpResponse.json(report);
    }),
  );
  uploadMode = 'ok';
  await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
  await waitFor(() => expect(patches).toHaveLength(1));
  await screen.findByRole('button', { name: 'Check saved report' });
  expect(uploads).toBe(1);
  expect(submits).toBe(0);
  expect(onSaved).not.toHaveBeenCalled();
  retained();
  await userEvent.click(screen.getByRole('button', { name: 'Check saved report' }));
  await screen.findByRole('button', { name: 'Continue saved report' });
  expect(blobReads).toBe(1);
  expect(uploads).toBe(1);
});

it('keeps local work when the final draft read contains another revision after the acknowledged PATCH', async () => {
  const { onSaved } = await failed();
  await userEvent.click(screen.getByRole('button', { name: 'Check saved report' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Continue saved report' }));
  uploadMode = 'ok';
  server.use(
    http.get('/api/dpr/' + id, () =>
      HttpResponse.json({ ...report, updatedAt: '2026-12-13T01:00:02.000Z', notes: 'New note from another tab' }),
    ),
  );
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await screen.findByText('Saved report changed');
  expect(onSaved).not.toHaveBeenCalled();
  expect(submits).toBe(0);
  retained();
});

it.each([413, 415])('allows replacing the rejected photo after upload status %s without losing work', async (status) => {
  server.use(
    http.post('/api/files', () => {
      uploads++;
      return HttpResponse.json(
        { code: status === 413 ? 'FILE_TOO_LARGE' : 'UNSUPPORTED_FILE', message: 'Choose another photo' },
        { status },
      );
    }),
  );
  await failed();
  await userEvent.click(await screen.findByRole('button', { name: 'Check saved report' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Continue saved report' }));
  await userEvent.click(screen.getByRole('button', { name: 'Remove photo 1' }));
  expect(screen.queryByRole('img', { name: 'Photo 1' })).toBeNull();
  await userEvent.upload(screen.getByLabelText(/Take a photo/), new File([bytes], 'replacement.jpg', { type: 'image/jpeg' }));
  // The picker prepares (shrinks) the photo before adding it, so wait for it to appear.
  await screen.findByRole('img', { name: 'Photo 1' });
  retained();
  expect(creates).toHaveLength(1);
  expect(uploads).toBe(1);
  expect(submits).toBe(0);
});

it('sends the same upload key on retry and a distinct key for the next photo', async () => {
  const fields = vi.spyOn(FormData.prototype, 'append');
  server.use(
    http.post('/api/files', () => {
      uploads++;
      if (uploads === 1) return new HttpResponse(null, { status: 503 });
      const file = attachment();
      report = { ...report, attachments: [...report.attachments, file] };
      return HttpResponse.json(file, { status: uploads === 2 ? 200 : 201 });
    }),
  );
  const { onSaved } = mount();
  await fill();
  await userEvent.upload(screen.getByLabelText(/Take another photo/), new File([bytes], 'second.jpg', { type: 'image/jpeg' }));
  await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Check saved report' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Continue saved report' }));
  await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  const keys = fields.mock.calls.filter(([name]) => name === 'requestId').map(([, key]) => key);
  expect(keys).toHaveLength(3);
  expect(keys[0]).toMatch(/^[a-f0-9-]{36}$/);
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).toMatch(/^[a-f0-9-]{36}$/);
  expect(keys[2]).not.toBe(keys[0]);
  expect(submits).toBe(1);
});

function duplicatedBlockerDraft() {
  const input: DprCreate = {
    projectId: PROJECT.id,
    reportDate: date,
    weather: 'clear',
    manpower: [],
    work: [{ activity: 'Fictional wall work' }],
    materials: [],
    hindrances: [
      { category: 'drawing', description: 'Fictional repeated drawing blocker', hoursLost: 1 },
      { category: 'drawing', description: 'Fictional repeated drawing blocker', hoursLost: 1 },
    ],
  };
  creates = [input];
  report = fromInput(input);
  report = {
    ...report,
    hindrances: report.hindrances.map((h, index) =>
      index === 1
        ? {
            ...h,
            status: 'resolved' as const,
            resolvedAt: T0,
            resolvedByName: 'Fictional reviewer',
            resolutionNote: 'Only the second drawing was received',
          }
        : h,
    ),
  };
  context = { ...context, existing: { id, status: 'draft' } };
}
function exactBlockerPatch(lost = false) {
  server.use(
    http.patch('/api/dpr/' + id, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      patches.push(body);
      const rows = body.hindrances as Array<{
        id?: string;
        category: DprDetail['hindrances'][number]['category'];
        description: string;
        hoursLost?: number | null;
      }>;
      if (body.expectedUpdatedAt !== report.updatedAt || rows.some((row) => !report.hindrances.some((h) => h.id === row.id))) {
        return HttpResponse.json({ code: 'DPR_HINDRANCE_CHANGED', message: 'Check saved blocker identities.' }, { status: 409 });
      }
      report = {
        ...report,
        notes: body.notes as string | null,
        updatedAt: `2026-12-13T01:00:${String(patches.length).padStart(2, '0')}.000Z`,
        hindrances: rows.map((row, index) => ({
          ...report.hindrances.find((h) => h.id === row.id)!,
          id: newId(),
          lineNo: index + 1,
          category: row.category,
          description: row.description,
          hoursLost: row.hoursLost == null ? null : String(row.hoursLost),
        })),
      };
      return lost && patches.length === 1 ? new HttpResponse(null, { status: 503 }) : HttpResponse.json(report);
    }),
  );
}
it.each(['acknowledged', 'lost'] as const)(
  'pins exact blocker IDs and adopts replacement IDs only after checking an %s patch',
  async (mode) => {
    duplicatedBlockerDraft();
    exactBlockerPatch(mode === 'lost');
    const openingIds = report.hindrances.map((h) => h.id),
      { onSaved } = mount(report);
    await userEvent.upload(await screen.findByLabelText(/Take a photo/), photo);
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect((patches[0]!.hindrances as { id?: string }[]).map((h) => h.id)).toEqual(openingIds);
    const savedIds = report.hindrances.map((h) => h.id);
    expect(savedIds).not.toEqual(openingIds);
    await userEvent.click(await screen.findByRole('button', { name: 'Check saved report' }));
    await screen.findByText('Draft checked');
    expect(patches).toHaveLength(1);
    expect(submits).toBe(0);
    await userEvent.click(screen.getByRole('button', { name: 'Continue saved report' }));
    expect(patches).toHaveLength(1);
    uploadMode = 'ok';
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect((patches[1]!.hindrances as { id?: string }[]).map((h) => h.id)).toEqual(savedIds);
    expect(report.hindrances.map((h) => h.status)).toEqual(['open', 'resolved']);
    expect(report.hindrances[1]!.resolutionNote).toBe('Only the second drawing was received');
    expect(submits).toBe(1);
  },
);
it('keeps the resolved blocker identity when a separate open duplicate is removed', async () => {
  duplicatedBlockerDraft();
  exactBlockerPatch();
  const retainedId = report.hindrances[1]!.id,
    { onSaved } = mount(report);
  await userEvent.click(await screen.findByRole('button', { name: 'Remove blocker 1' }));
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect((patches[0]!.hindrances as { id?: string }[]).map((h) => h.id)).toEqual([retainedId]);
  expect(report.hindrances).toHaveLength(1);
  expect(report.hindrances[0]).toMatchObject({ status: 'resolved', resolutionNote: 'Only the second drawing was received' });
});
