import { defaultAgreement, RECOVERY, type AgreementState } from '@aghora/shared';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ME_KEY } from '../../auth';
import { makeRouter } from '../../router';
import { PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, testQueryClient } from '../../test-utils';
import { sampleQuotation } from './pdf/quotationPdf.fixture';

const pdf = vi.hoisted(() => { const save=vi.fn(); return { save, build:vi.fn<(...args: unknown[]) => {save:typeof save} | Promise<{save:typeof save}>>(()=>({save})) }; });
vi.mock('./pdf/agreementPdf', () => ({ buildAgreementPdf: pdf.build, agreementPdfFilename: () => 'fictional.pdf' }));
const server = setupServer();
const quote = sampleQuotation({ acceptedTier: 'premium' });
const path = '/quotations/' + quote.id + '/agreement';
const key = ['sales', 'agreement', quote.id];
const owner = user('owner');
let qc: QueryClient;
let state: AgreementState;
let read: (() => Response) | undefined;
let writes: Array<Record<string, unknown>>;
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => { server.resetHandlers(); vi.restoreAllMocks(); pdf.build.mockClear(); });
beforeEach(() => {
  pdf.save.mockReset(); pdf.build.mockReset(); pdf.build.mockImplementation(()=>({save:pdf.save}));
  vi.spyOn(window, 'confirm').mockReturnValue(false);
  localStorage.clear(); setTokens({ accessToken: 't', refreshToken: 'r' }); read = undefined; writes = [];
  state = { editable: true, stale: false, revision: 3, basis: 'original-basis', savedAt: '2026-12-12T10:00:00Z', savedBy: 'Fictional owner', draft: defaultAgreement('premium'), history: [], currentQuote: quote, quoteSnapshot: quote };
  server.use(
    http.get('/api/me', () => HttpResponse.json(owner)),
    http.get('/api/auth/sso/enabled', () => HttpResponse.json({ enabled: false })),
    http.post('/api/auth/refresh', () => HttpResponse.json({ accessToken: 'new-t', refreshToken: 'new-r' })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api' + path, () => read ? read() : HttpResponse.json(state)),
    http.put('/api' + path, async ({ request }) => {
      const body = await request.json() as Record<string, unknown>; writes.push(body);
      state = { ...state, revision: state.revision + 1, draft: body.draft as AgreementState['draft'] };
      return HttpResponse.json(state);
    }),
  );
});
function open(client = testQueryClient()) {
  qc = client; const router = makeRouter(qc, createMemoryHistory({ initialEntries: [path] }));
  return render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
}
const fill = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const refresh = async () => { await act(async () => { await qc.invalidateQueries({ queryKey: key }); }); };
async function restoredWording() {
  const wording = await screen.findByText('Include the negotiated rainwater service.');
  await userEvent.click(within(wording.closest('li')!).getByRole('button', { name: /Edit section/ }));
  expect(screen.getByLabelText('Section text')).toHaveProperty('value', 'Include the negotiated rainwater service.');
}
async function negotiate() {
  const view = open(); await userEvent.click(await screen.findByRole('button', { name: 'Add service' }));
  fill('Description', 'Fictional premium roof service'); fill('Unit price', '5500');
  await userEvent.click(screen.getByRole('tab', { name: 'Sections' }));
  await userEvent.click(screen.getByRole('button', { name: 'Add section' }));
  fill('Section title', 'Negotiated roof'); fill('Section text', 'Include the negotiated rainwater service.');
  return view;
}

it('keeps unsaved prices and wording through a transient read failure and checks without saving', async () => {
  await negotiate();
  const total = screen.getByLabelText('Agreement total').textContent;
  read = () => new HttpResponse(null, { status: 503 }); await refresh();
  expect(screen.getByLabelText('Section text')).toHaveProperty('value', 'Include the negotiated rainwater service.');
  expect(screen.getByLabelText('Agreement total').textContent).toBe(total);
  expect(screen.getByRole('button', { name: 'Save agreement' })).toHaveProperty('disabled', true);
  read = undefined; await userEvent.click(screen.getByRole('button', { name: 'Check agreement' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save agreement' })).toHaveProperty('disabled', false));
  expect(writes).toHaveLength(0);
  await userEvent.click(screen.getByRole('button', { name: 'Save agreement' }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({ revision: 3, basis: 'original-basis', expectedOperatorId: owner.id, draft: { items: [expect.objectContaining({ description: 'Fictional premium roof service', ratePaise: 550000 })], segments: expect.arrayContaining([{ title: 'Negotiated roof', text: 'Include the negotiated rainwater service.' }]) } });
});

it.each(['revision', 'basis', 'status', 'booking', 'signed', 'identity', 'snapshot'] as const)('keeps local terms and blocks writes when a check finds changed %s', async change => {
  await negotiate();
  const otherId = '00000000-0000-4000-8000-000000000777';
  state = change === 'revision' ? { ...state, revision: 4 }
    : change === 'basis' ? { ...state, basis: 'changed-basis' }
    : change === 'status' ? { ...state, editable: false, currentQuote: { ...quote, status: 'cancelled' } }
    : change === 'booking' ? { ...state, editable: false, currentQuote: { ...quote, booking: { id: otherId, bookingNo: 'FICTIONAL-B2', stage: 'pre_booking' } } }
    : change === 'signed' ? { ...state, signedCopyOnFile: true }
    : change === 'snapshot' ? { ...state, quoteSnapshot: { ...quote, id: otherId } }
    : { ...state, currentQuote: { ...quote, id: otherId } };
  await refresh();
  expect(screen.getByLabelText('Section text')).toHaveProperty('value', 'Include the negotiated rainwater service.');
  expect(screen.getByRole('button', { name: 'Save agreement' })).toHaveProperty('disabled', true);
  await userEvent.click(screen.getByRole('button', { name: 'Check agreement' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save agreement' })).toHaveProperty('disabled', true));
  expect(writes).toHaveLength(0);
  expect(screen.queryByRole('button', { name: 'PDF for signing' })).toBeNull();
});

it('requires deliberate confirmation before replacing local terms with a checked newer revision', async () => {
  await negotiate(); state = { ...state, revision: 4 };
  await refresh(); await userEvent.click(screen.getByRole('button', { name: 'Check agreement' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Load latest saved agreement' }));
  expect(screen.getByLabelText('Section text')).toHaveProperty('value', 'Include the negotiated rainwater service.');
  expect(writes).toHaveLength(0);
  vi.mocked(window.confirm).mockReturnValue(true);
  await userEvent.click(screen.getByRole('button', { name: 'Load latest saved agreement' }));
  expect(screen.queryByText('Unsaved changes')).toBeNull();
  expect(screen.getByRole('button', { name: 'Save agreement' })).toHaveProperty('disabled', true);
  expect(screen.getAllByText(/Revision 4/).length).toBeGreaterThan(0);
  expect(writes).toHaveLength(0);
});

it.each([[403, 'FORBIDDEN'], [409, 'AGREEMENT_OPERATOR_CHANGED']] as const)(
  'hides the cached document if a save is definitively denied with %i %s', async (status, code) => {
  await negotiate();
  server.use(http.put('/api' + path, () => HttpResponse.json({ code, message: 'Agreement access removed' }, { status })));
  await userEvent.click(screen.getByRole('button', { name: 'Save agreement' }));
  await waitFor(() => expect(screen.queryByLabelText('Agreement total')).toBeNull());
  expect(qc.getQueryData(key)).toBeUndefined();
});

it.each([401, 403, 404])('hides cached terms after definitive %s and never resurrects them on a later transient failure or remount', async status => {
  const view = await negotiate();
  read = () => HttpResponse.json({ code: 'DOCUMENT_DENIED', message: 'Access unavailable' }, { status }); await refresh();
  await waitFor(() => expect(screen.queryByLabelText('Agreement total')).toBeNull());
  expect(screen.queryByLabelText('Section text')).toBeNull();
  if (status !== 401) {
    read = () => new HttpResponse(null, { status: 503 });
    await userEvent.click(screen.getByRole('button', { name: 'Check agreement' }));
  }
  expect(screen.queryByLabelText('Agreement total')).toBeNull();
  expect(qc.getQueryData(key)).toBeUndefined();
  const originalClient = qc; view.unmount();
  read = () => new HttpResponse(null, { status: 503 });
  setTokens({ accessToken: 'another-t', refreshToken: 'another-r' }); open(originalClient);
  await screen.findByRole('alert');
  expect(screen.queryByLabelText('Agreement total')).toBeNull();
});

it('blocks the previous operator and keeps the local terms when another authorized account appears', async () => {
  await negotiate();
  act(() => { qc.setQueryData(ME_KEY, user('owner')); });
  await waitFor(() => expect(screen.queryByLabelText('Section text')).toBeNull());
  expect(writes).toHaveLength(0);
  // Pass 7, 2.9: checking again as the other account says the other-login sentence once.
  server.use(http.get('/api/me', () => HttpResponse.json(user('owner'))));
  await userEvent.click(screen.getByRole('button', { name: 'Check agreement' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check agreement' })).toHaveProperty('disabled', false));
  expect(screen.getAllByText(RECOVERY.otherLogin('agreement'))).toHaveLength(1);
  expectEachMessageOnce(document.body);
});

it('recovers the shared identity query after a transient profile failure before enabling saved terms', async () => {
  await negotiate();
  server.use(http.get('/api/me', () => new HttpResponse(null, { status: 503 })));
  await act(async () => { await qc.invalidateQueries({ queryKey: ME_KEY }); });
  expect(qc.getQueryState(ME_KEY)?.error).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Save agreement' })).toHaveProperty('disabled', true);
  server.use(http.get('/api/me', () => HttpResponse.json(owner)));
  await userEvent.click(screen.getByRole('button', { name: 'Check agreement' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save agreement' })).toHaveProperty('disabled', false));
  expect(qc.getQueryState(ME_KEY)?.error).toBeNull();
  expect(screen.getByLabelText('Section text')).toHaveProperty('value', 'Include the negotiated rainwater service.');
  expect(writes).toHaveLength(0);
});

it.each([401, 403, 404])('keeps denied %s terms only in page memory and restores them after an explicit unchanged read by the same operator', async status => {
  await negotiate();
  // Isolate recovery while this page remains mounted. A full expired-session
  // logout removes Layout's Outlet and intentionally clears page-only memory.
  read = () => HttpResponse.json({ code: status === 401 ? 'INVALID_CREDENTIALS' : 'DENIED', message: 'Access unavailable' }, { status }); await refresh();
  await waitFor(() => expect(screen.queryByLabelText('Agreement total')).toBeNull());
  expect(screen.queryByText('Fictional premium roof service')).toBeNull();
  if (status === 401) setTokens({ accessToken: 'returned-t', refreshToken: 'returned-r' });
  read = () => new HttpResponse(null, { status: 503 });
  await userEvent.click(screen.getByRole('button', { name: 'Check agreement' }));
  expect(screen.queryByLabelText('Agreement total')).toBeNull();
  expect(qc.getQueryData(key)).toBeUndefined();
  read = undefined;
  await userEvent.click(screen.getByRole('button', { name: 'Check agreement' }));
  await restoredWording();
  await userEvent.click(screen.getByRole('tab', { name: 'Pricing' }));
  expect(screen.getByLabelText('Description')).toHaveProperty('value', 'Fictional premium roof service');
  expect(screen.getByLabelText('Unit price')).toHaveProperty('value', '5500.00');
  expect(writes).toHaveLength(0);
});

it('never restores hidden local terms to another operator or from a changed or wrong document', async () => {
  await negotiate();
  read = () => HttpResponse.json({ code: 'DENIED', message: 'Access unavailable' }, { status: 403 }); await refresh();
  await waitFor(() => expect(screen.queryByLabelText('Agreement total')).toBeNull());
  server.use(http.get('/api/me', () => HttpResponse.json(user('owner', '00000000-0000-4000-8000-000000000888'))));
  read = undefined;
  await userEvent.click(screen.getByRole('button', { name: 'Check agreement' }));
  expect(screen.queryByLabelText('Agreement total')).toBeNull();
  server.use(http.get('/api/me', () => HttpResponse.json(owner)));
  const original = state;
  state = { ...state, revision: 4 };
  await userEvent.click(screen.getByRole('button', { name: 'Check agreement' }));
  expect(screen.queryByLabelText('Agreement total')).toBeNull();
  state = { ...original, currentQuote: { ...quote, id: '00000000-0000-4000-8000-000000000999' } };
  await userEvent.click(screen.getByRole('button', { name: 'Check agreement' }));
  expect(screen.queryByLabelText('Agreement total')).toBeNull();
  expect(qc.getQueryData(key)).toBeUndefined();
  state = original;
  await userEvent.click(screen.getByRole('button', { name: 'Check agreement' }));
  await restoredWording();
  expect(writes).toHaveLength(0);
});

it('clears a stale Save error after an unchanged successful check without saving again', async () => {
  await negotiate();
  server.use(http.put('/api' + path, () => HttpResponse.json({ code: 'SAVE_UNAVAILABLE', message: 'Fictional save failed' }, { status: 503 })));
  await userEvent.click(screen.getByRole('button', { name: 'Save agreement' }));
  await screen.findByText('Fictional save failed');
  await userEvent.click(screen.getByRole('button', { name: 'Check agreement' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save agreement' })).toHaveProperty('disabled', false));
  expect(screen.queryByText('Fictional save failed')).toBeNull();
  expect(writes).toHaveLength(0);
  expect(screen.getByLabelText('Section text')).toHaveProperty('value', 'Include the negotiated rainwater service.');
});

it('hides retained terms when the same operator loses office access', async () => {
  await negotiate();
  act(() => { qc.setQueryData(ME_KEY, { ...owner, role: 'supervisor' }); });
  await waitFor(() => expect(screen.queryByLabelText('Agreement total')).toBeNull());
  expect(qc.getQueryData(key)).toBeUndefined();
});

it('blocks PDF export after a transient failure and enables it only after an unchanged successful check', async () => {
  open(); await screen.findByRole('button', { name: 'PDF for signing' });
  read = () => new HttpResponse(null, { status: 503 }); await refresh();
  expect(screen.getByRole('button', { name: 'PDF for signing' })).toHaveProperty('disabled', true);
  await userEvent.click(screen.getByRole('button', { name: 'PDF for signing' }));
  expect(pdf.build).not.toHaveBeenCalled();
  read = undefined; await userEvent.click(screen.getByRole('button', { name: 'Check agreement' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'PDF for signing' })).toHaveProperty('disabled', false));
  await userEvent.click(screen.getByRole('button', { name: 'PDF for signing' }));
  await waitFor(() => expect(pdf.build).toHaveBeenCalledTimes(1));
});

async function heldAgreementBuild() {
 let release!:(value:{save:typeof pdf.save})=>void;
 pdf.build.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
 const view=open();await userEvent.click(await screen.findByRole('button',{name:'PDF for signing'}));await waitFor(()=>expect(pdf.build).toHaveBeenCalledTimes(1));
 return {...view,release:()=>release({save:pdf.save})};
}
it.each(['account','role','inactive','token'] as const)('does not save an in-flight agreement PDF after %s changes during rendering',async change=>{
 const held=await heldAgreementBuild();
 await act(async()=>{if(change==='token')setTokens({accessToken:'other-session',refreshToken:'other-refresh'});else qc.setQueryData(ME_KEY,change==='account'?user('manager'):change==='role'?{...owner,role:'supervisor'}:{...owner,active:false});});
 await act(async()=>held.release());await waitFor(()=>expect(screen.queryByText('Downloading…')).toBeNull());expect(pdf.save).not.toHaveBeenCalled();expect(writes).toHaveLength(0);
});
it.each(['withdrawn','superseded','revision','signed','cancelledBooking'] as const)('rechecks server authority before saving a rendered signing PDF after %s',async change=>{
 const held=await heldAgreementBuild();state=change==='withdrawn'?{...state,currentQuote:{...quote,status:'cancelled'}}:change==='superseded'?{...state,currentQuote:{...quote,superseded:true}}:change==='revision'?{...state,revision:4}:change==='signed'?{...state,signedCopyOnFile:true}:{...state,editable:false,currentQuote:{...quote,booking:{id:quote.id,bookingNo:'FIC-CANCELLED',stage:'cancelled'}}};
 await act(async()=>held.release());await screen.findByRole('button',{name:'Check agreement'});expect(pdf.save).not.toHaveBeenCalled();expect(writes).toHaveLength(0);
});
it('blocks an old agreement response after an account change while the download GET is still waiting',async()=>{
 open();await screen.findByRole('button',{name:'PDF for signing'});let release!:()=>void,entered!:()=>void;const pending=new Promise<void>(r=>{release=r;}),ready=new Promise<void>(r=>{entered=r;});server.use(http.get('/api'+path,async()=>{entered();await pending;return HttpResponse.json(state);}));
 await userEvent.click(screen.getByRole('button',{name:'PDF for signing'}));await ready;await act(async()=>qc.setQueryData(ME_KEY,user('manager')));await act(async()=>release());await waitFor(()=>expect(screen.queryByRole('button',{name:'PDF for signing'})).toBeNull());expect(pdf.build).not.toHaveBeenCalled();expect(pdf.save).not.toHaveBeenCalled();
});
it('never downloads a rendered agreement after its editor unmounts',async()=>{const held=await heldAgreementBuild();held.unmount();await act(async()=>held.release());expect(pdf.save).not.toHaveBeenCalled();});
it('saves the exact unchanged signing PDF after successful final checks without writing a new revision',async()=>{open();await userEvent.click(await screen.findByRole('button',{name:'PDF for signing'}));await waitFor(()=>expect(pdf.save).toHaveBeenCalledTimes(1));expect(pdf.build.mock.calls[0]!.slice(1)).toEqual([state.draft,3,true]);expect(writes).toHaveLength(0);});
