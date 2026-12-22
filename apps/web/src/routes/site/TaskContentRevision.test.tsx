import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { makeRouter } from '../../router';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { testQueryClient, expectEachMessageOnceOnPage } from '../../test-utils';
import type { Project } from '../masters/types';
import type { ProjectTask } from './types';

// Pass 7 (4.9): whatever state a test ends in, the screen says each thing once.
afterEach(() => expectEachMessageOnceOnPage());
const server = setupServer(),
  a = { ...PROJECT, id: newId(), code: 'FIC-A', name: 'Fictional original site' },
  b = { ...PROJECT, id: newId(), code: 'FIC-B', name: 'Fictional other site' };
const staff = { ...user('supervisor'), projectIds: [a.id, b.id] },
  task: ProjectTask = {
    id: newId(),
    projectId: a.id,
    name: 'Original fictional task',
    code: 'TASK-A',
    active: true,
    createdAt: '2026-12-13T01:00:00.000Z',
    labourDays: '0.0',
    lastWorked: null,
  };
let projects: Project[], writes: Array<{ method: string; url: string; body: unknown }>, failRead: boolean, currentUser: typeof staff;
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  localStorage.setItem('aghora.attendance.project', a.id);
  projects = [a, b];
  writes = [];
  failRead = false;
  currentUser = staff;
  server.use(
    http.get('/api/me', () => HttpResponse.json(currentUser)),
    http.get('/api/projects', () => (failRead ? new HttpResponse(null, { status: 503 }) : HttpResponse.json(projects))),
    http.get('/api/projects/:id/tasks', ({ params }) => HttpResponse.json(params.id === a.id ? [task] : [])),
    http.get('/api/projects/:id/task-costs', () => HttpResponse.json({ projectId: a.id, from: '2026-12-01', to: '2026-12-13', tasks: [], totalPaise: 0 })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.post('/api/projects/:id/tasks', async ({ request, params }) => {
      const body = await request.json();
      writes.push({ method: 'POST', url: new URL(request.url).pathname, body });
      return HttpResponse.json({ ...task, ...(body as object), id: newId(), projectId: params.id }, { status: 201 });
    }),
    http.patch('/api/projects/:id/tasks/:taskId', async ({ request }) => {
      const body = await request.json();
      writes.push({ method: 'PATCH', url: new URL(request.url).pathname, body });
      return HttpResponse.json({ ...task, ...(body as object) });
    }),
  );
});
function open() {
  const qc = testQueryClient();
  const router = makeRouter(qc, createMemoryHistory({ initialEntries: ['/labour/tasks'] }));
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return qc;
}
async function edit(existing = false) {
  await userEvent.click(await screen.findByRole('button', { name: existing ? 'Edit Original fictional task' : 'New task' }));
  const d = within(await screen.findByRole('dialog'));
  await userEvent.clear(d.getByLabelText('Name'));
  await userEvent.type(d.getByLabelText('Name'), 'Keep this local task');
  await userEvent.clear(d.getByLabelText('Code (optional)'));
  await userEvent.type(d.getByLabelText('Code (optional)'), 'KEEP-1');
  return d;
}
it('keeps a saved task closed when retaining entered values after review', async () => {
  let saved = { ...task }, seen: unknown[] = [];
  server.use(
    http.get('/api/projects/:id/tasks', () => failRead ? new HttpResponse(null, { status: 503 }) : HttpResponse.json([saved])),
    http.patch('/api/projects/:id/tasks/:taskId', async ({ request }) => {
      const body = await request.json() as { expected?: unknown };
      seen.push(body);
      if (JSON.stringify(body.expected) !== JSON.stringify({name:saved.name,code:saved.code,active:saved.active})) return HttpResponse.json({ code:'TASK_CHANGED',message:'The saved task changed. Review it before saving.' }, {status:409});
      const {expected: _expected,...fields}=body; saved={...saved,...fields}; return HttpResponse.json(saved);
    }),
  );
  open(); const d=await edit(true); saved={...saved,name:'Saved closed task',code:'CLOSED',active:false};
  await userEvent.click(d.getByRole('button',{name:'Save'}));
  await d.findByText('Task changed while editing');
  expect(d.getByLabelText('Name')).toHaveProperty('value','Keep this local task');
  expect(d.getByLabelText('Code (optional)')).toHaveProperty('value','KEEP-1');
  expect(d.getByRole('button',{name:'Save'})).toHaveProperty('disabled',true);
  failRead=true; await userEvent.click(d.getByRole('button',{name:'Check saved task'}));
  await d.findByText('Could not check saved task');
  expect(d.queryByRole('button',{name:'Keep my edits'})).toBeNull();
  failRead=false; await userEvent.click(d.getByRole('button',{name:'Check saved task'}));
  await d.findByText('Saved closed task');
  expect(d.queryByText('The saved task changed. Review it before saving.')).toBeNull();
  expect(d.queryByText(/Check the saved task before saving again/)).toBeNull();
  await userEvent.click(d.getByRole('button',{name:'Keep my edits'}));
  expect(seen).toHaveLength(1);
  expect(d.getByLabelText('Name')).toHaveProperty('value','Keep this local task');
  await userEvent.click(d.getByRole('button',{name:'Save'}));
  await waitFor(()=>expect(seen).toHaveLength(2));
  expect(seen[1]).toMatchObject({name:'Keep this local task',code:'KEEP-1',active:false,expected:{name:'Saved closed task',code:'CLOSED',active:false}});
});
it('adopts the saved task only by explicit action without posting', async()=>{
 let saved={...task};
 server.use(http.get('/api/projects/:id/tasks',()=>HttpResponse.json([saved])),http.patch('/api/projects/:id/tasks/:taskId',()=>HttpResponse.json({code:'TASK_CHANGED',message:'Changed'},{status:409})));
 open(); const d=await edit(true); saved={...saved,name:'Current saved task',code:'CURRENT',active:false};
 await userEvent.click(d.getByRole('button',{name:'Save'})); await d.findByText('Task changed while editing');
 await userEvent.click(d.getByRole('button',{name:'Check saved task'}));
 await userEvent.click(await d.findByRole('button',{name:'Use saved task'}));
 expect(d.getByLabelText('Name')).toHaveProperty('value','Current saved task');
 expect(d.getByLabelText('Code (optional)')).toHaveProperty('value','CURRENT');
 expect(d.getByLabelText('Active (offered when marking attendance)')).toHaveProperty('checked',false);
 expect(writes).toHaveLength(0);
});
it('holds a background content change and keeps only fields actually edited after review', async()=>{
 let saved={...task};
 server.use(http.get('/api/projects/:id/tasks',()=>HttpResponse.json([saved])));
 const qc=open(); const d=await edit(true);
 // Code was returned to its opening value, so a colleague's newer code must survive.
 await userEvent.clear(d.getByLabelText('Code (optional)')); await userEvent.type(d.getByLabelText('Code (optional)'),task.code!.toLowerCase());
 saved={...saved,code:'NEW-CODE',active:false};
 await act(async()=>{await qc.refetchQueries({queryKey:['tasks']}); qc.setQueryData(['tasks',a.id],[saved]);});
 await d.findByText('Task changed while editing');
 expect(d.getByRole('button',{name:'Save'})).toHaveProperty('disabled',true);
 await userEvent.click(d.getByRole('button',{name:'Check saved task'}));
 await userEvent.click(await d.findByRole('button',{name:'Keep my edits'}));
 expect(d.getByLabelText('Name')).toHaveProperty('value','Keep this local task');
 expect(d.getByLabelText('Code (optional)')).toHaveProperty('value','NEW-CODE');
 expect(d.getByLabelText('Active (offered when marking attendance)')).toHaveProperty('checked',false);
 expect(writes).toHaveLength(0);
 // Reactivation is a fresh deliberate input after the comparison.
 await userEvent.click(d.getByLabelText('Active (offered when marking attendance)'));
 await userEvent.click(d.getByRole('button',{name:'Save'}));
 await waitFor(()=>expect(writes).toHaveLength(1));
 expect(writes[0]).toMatchObject({body:{active:true,expected:{name:task.name,code:'NEW-CODE',active:false}}});
});
it('does not offer an old successful comparison after a subsequent denied check', async()=>{
 let saved={...task,active:true};
 server.use(http.get('/api/projects/:id/tasks',()=>failRead ? HttpResponse.json({code:'PROJECT_FORBIDDEN',message:'Site unavailable'},{status:403}) : HttpResponse.json([saved])),
 http.patch('/api/projects/:id/tasks/:taskId',()=>HttpResponse.json({code:'TASK_CHANGED',message:'Changed'},{status:409})));
 open();const d=await edit(true);saved={...saved,active:false};
 await userEvent.click(d.getByRole('button',{name:'Save'}));await d.findByText('Task changed while editing');
 await userEvent.click(d.getByRole('button',{name:'Check saved task'}));await d.findByRole('button',{name:'Keep my edits'});
 failRead=true;await userEvent.click(d.getByRole('button',{name:'Check saved task'}));await d.findByText('Could not check saved task');
 expect(d.queryByRole('button',{name:'Keep my edits'})).toBeNull();expect(d.queryByRole('button',{name:'Use saved task'})).toBeNull();
 expect(d.getByRole('button',{name:'Save'})).toHaveProperty('disabled',true);expect(d.getByLabelText('Name')).toHaveProperty('value','Keep this local task');
});
it.each(['actor', 'site'])('conceals and invalidates the saved comparison after %s eligibility loss until explicit recheck', async kind=>{
 let saved={...task};
 server.use(http.get('/api/projects/:id/tasks',()=>HttpResponse.json([saved])),
 http.patch('/api/projects/:id/tasks/:taskId',()=>HttpResponse.json({code:'TASK_CHANGED',message:'Changed'},{status:409})));
 const qc=open();const d=await edit(true);saved={...saved,name:'Private saved comparison',code:'PRIVATE',active:false};
 await userEvent.click(d.getByRole('button',{name:'Save'}));await d.findByText('Task changed while editing');
 await userEvent.click(d.getByRole('button',{name:'Check saved task'}));await d.findByText('Private saved comparison');
 await act(async()=>{if(kind==='actor')qc.setQueryData(['me'],{...staff,id:newId()});else qc.setQueryData(['projects'],[b]);});
 await waitFor(()=>expect(d.queryByText('Private saved comparison')).toBeNull());
 expect(d.queryByText('PRIVATE')).toBeNull();
 expect(d.getByLabelText('Name')).toHaveProperty('value','Keep this local task');
 await act(async()=>{qc.setQueryData(['me'],staff);qc.setQueryData(['projects'],[a,b]);});
 expect(d.queryByText('Private saved comparison')).toBeNull();
 expect(d.queryByRole('button',{name:'Keep my edits'})).toBeNull();
 await userEvent.click(d.getByRole('button',{name:'Check original site'}));
 await userEvent.click(await d.findByRole('button',{name:'Continue on original site'}));
 expect(d.queryByText('Private saved comparison')).toBeNull();
 await userEvent.click(d.getByRole('button',{name:'Check saved task'}));
 await d.findByText('Private saved comparison');
 expect(writes).toHaveLength(0);
});
it.each(['assignment', 'role'])('rechecks fresh same-ID %s after a delayed saved-task read', async kind=>{
 let saved={...task}, hold=false, reads=0, release!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 server.use(http.get('/api/projects/:id/tasks',async()=>{reads++;if(hold)await gate;return HttpResponse.json([saved]);}),
 http.patch('/api/projects/:id/tasks/:taskId',()=>HttpResponse.json({code:'TASK_CHANGED',message:'Changed'},{status:409})));
 const qc=open();const d=await edit(true);saved={...saved,name:'Private delayed comparison',code:'DELAYED',active:false};
 await userEvent.click(d.getByRole('button',{name:'Save'}));await d.findByText('Task changed while editing');
 hold=true;const before=reads;await userEvent.click(d.getByRole('button',{name:'Check saved task'}));await waitFor(()=>expect(reads).toBeGreaterThan(before));
 currentUser=kind==='assignment'?{...staff,projectIds:[b.id]}:{...staff,role:'accountant'};
 release();await d.findByText(/site access or role changed while this task was open/);
 expect(d.queryByText('Private delayed comparison')).toBeNull();expect(d.queryByText('DELAYED')).toBeNull();
 expect(d.queryByRole('button',{name:'Keep my edits'})).toBeNull();
 expect(d.getByRole('button',{name:'Save'})).toHaveProperty('disabled',true);
 expect(qc.getQueryData(['me'])).toMatchObject(currentUser);
 expect(d.getByLabelText('Name')).toHaveProperty('value','Keep this local task');expect(writes).toHaveLength(0);
});


it.each([false, true])('binds the %s task draft to its opening operator when tokens change before cached identity', async existing => {
 const attempts: Array<Record<string, unknown>> = [];
 const guard = async (request: Request, creating: boolean) => {
   const payload = await request.json() as Record<string, unknown>; attempts.push(payload);
   expect(request.headers.get('authorization')).toBe('Bearer ' + (currentUser.id === staff.id ? 'original-operator-token' : 'different-operator-token'));
   if (payload.expectedOperatorId !== undefined && payload.expectedOperatorId !== currentUser.id) return HttpResponse.json({ code: 'TASK_OPERATOR_CHANGED', message: 'The signed-in operator changed. Check the original site and operator before saving.' }, { status: 409 });
   writes.push({ method: request.method, url: new URL(request.url).pathname, body: payload });
   return HttpResponse.json({ ...task, ...payload, id: existing ? task.id : newId() }, { status: creating ? 201 : 200 });
 };
 server.use(http.post('/api/projects/:id/tasks', ({ request }) => guard(request, true)), http.patch('/api/projects/:id/tasks/:taskId', ({ request }) => guard(request, false)));
 const qc = open(), d = await edit(existing);
 currentUser = { ...staff, id: newId() };
 act(() => { setTokens({ accessToken: 'different-operator-token', refreshToken: 'different-operator-refresh' }); });
 expect(qc.getQueryData(['me'])).toMatchObject({ id: staff.id });
 await userEvent.click(d.getByRole('button', { name: existing ? 'Save' : 'Add task' }));
 await waitFor(() => expect(attempts).toHaveLength(1));
 expect(attempts[0]).toMatchObject({ expectedOperatorId: staff.id });
 await d.findByText('The signed-in operator changed. Check the original site and operator before saving.');
 expect(writes).toHaveLength(0); expect(d.getByLabelText('Name')).toHaveProperty('value', 'Keep this local task');
 expect(d.getByLabelText('Code (optional)')).toHaveProperty('value', 'KEEP-1');
 expect(d.getByRole('button', { name: existing ? 'Save' : 'Add task' })).toHaveProperty('disabled', true);
 expect(d.queryByRole('button', { name: 'Keep my edits' })).toBeNull();
 await userEvent.click(d.getByRole('button', { name: 'Check original site' }));
 await d.findByText('Original site is unavailable');
 expect(d.queryByRole('button', { name: 'Continue on original site' })).toBeNull();
 currentUser = staff; act(() => { setTokens({ accessToken: 'original-operator-token', refreshToken: 'original-operator-refresh' }); });
 await userEvent.click(d.getByRole('button', { name: 'Check original site' }));
 await userEvent.click(await d.findByRole('button', { name: 'Continue on original site' }));
 expect(writes).toHaveLength(0); expect(attempts).toHaveLength(1);
 if (existing) {
   expect(d.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
   await userEvent.click(d.getByRole('button', { name: 'Check saved task' }));
   await userEvent.click(await d.findByRole('button', { name: 'Keep my edits' }));
 }
 await userEvent.click(d.getByRole('button', { name: existing ? 'Save' : 'Add task' }));
 await waitFor(() => expect(writes).toHaveLength(1)); expect(attempts).toHaveLength(2);
 expect(writes[0]).toMatchObject({ body: { expectedOperatorId: staff.id, name: 'Keep this local task', code: 'KEEP-1' } });
});
