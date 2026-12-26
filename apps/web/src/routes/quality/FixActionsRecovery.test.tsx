import { focusManager, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { StrictMode } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { RECOVERY } from '@aghora/shared';
import { setTokens } from '../../api';
import { ME_KEY } from '../../auth';
import { newId, PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, testQueryClient } from '../../test-utils';
import { FixesCard } from './FixesCard';
import { docKey, type Fix } from './types';
vi.mock('./FixRecoveryDialog',()=>({FixRecoveryDialog:({existingFixId,subjectId,projectId}:{existingFixId?:string;subjectId:string;projectId:string})=><div role="dialog" aria-label="Existing repair recovery" data-subject={subjectId} data-project={projectId}>{existingFixId}<input aria-label="Local repair evidence"/></div>}));
const server=setupServer(),owner=user('owner'),creator=user('supervisor'),subjectId=newId(),fixId=newId();
const r1='2026-12-13T01:00:00.000Z',r2='2026-12-13T01:00:01.000Z',s1='2026-12-13T00:00:00.000Z',s2='2026-12-13T00:00:01.000Z';
type Record=Fix&{projectId:string;subjectId:string;subjectType:'snag'};
let actor=owner,repair:Record,subjectRevision:string,assignment:string,writes:Array<{action:string;body:unknown;revision:string|null}>,reads:number,failAfter:boolean;
const photo=(filename:string)=>({id:newId(),filename,mime:'image/jpeg',size:12,uploadedBy:creator.id,at:r1});
const subject=()=>({id:subjectId,projectId:PROJECT.id,status:repair.status==='posted'?'closed':repair.status==='submitted'?'fixed':'open',updatedAt:subjectRevision,assigneeName:assignment,fixes:repair.status==='cancelled'?[]:[repair]});
const detail=()=>({...repair,subject:subject()});
beforeAll(()=>server.listen({onUnhandledFrame:'error'}));afterAll(()=>server.close());afterEach(()=>{server.resetHandlers();vi.restoreAllMocks();});
beforeEach(()=>{
 localStorage.clear();sessionStorage.clear();setTokens({accessToken:'repair-original',refreshToken:'repair-refresh'});actor=owner;subjectRevision=s1;assignment='Original repair team';writes=[];reads=0;failAfter=false;
 globalThis.URL.createObjectURL??=()=> 'blob:repair-preview';globalThis.URL.revokeObjectURL??=()=>{};
 repair={id:fixId,note:'Initial repair evidence',status:'submitted',createdBy:creator.id,byName:creator.name,createdAt:r1,updatedAt:r1,attachments:[photo('original-after.jpg')],history:[],projectId:PROJECT.id,subjectId,subjectType:'snag'};
 server.use(http.get('/api/me',()=>HttpResponse.json(actor)),
  http.get('/api/settings/:key',({params})=>HttpResponse.json({key:params.key,value:params.key==='approval.owner_self_approve'?true:null})),
  http.get('/api/rectifications/'+fixId,()=>{reads++;return HttpResponse.json(detail());}),
  http.get('/api/snags/'+subjectId,()=>HttpResponse.json(subject())),
  http.get('/api/files/:id',()=>new HttpResponse(new Uint8Array([0xff,0xd8,0xff]),{headers:{'content-type':'image/jpeg'}})),
  http.post('/api/rectifications/'+fixId+'/:action',async({request,params})=>{
   const body=await request.json();writes.push({action:String(params.action),body,revision:request.headers.get('if-match')});
   repair={...repair,status:params.action==='approve'?'posted':params.action==='discard'?'cancelled':'draft',updatedAt:r2};
   return failAfter?HttpResponse.json({code:'UNAVAILABLE',message:'Interrupted repair response'},{status:503}):HttpResponse.json(subject());
  }));
});
function mount(strict=false){const qc=testQueryClient();qc.setQueryData(ME_KEY,actor);qc.setQueryData(docKey('snag',subjectId),subject());const card=<QueryClientProvider client={qc}><FixesCard subject="snag" subjectId={subjectId} projectId={PROJECT.id} status={subject().status as 'fixed'|'open'|'closed'} fixes={[structuredClone(repair)]}/></QueryClientProvider>;render(strict?<StrictMode>{card}</StrictMode>:card);return qc;}
const dialog=()=>within(screen.getByRole('dialog'));
async function open(){await userEvent.click(await screen.findByRole('button',{name:'Accept fix'}));await waitFor(()=>expect(dialog().getByRole('button',{name:'Accept'}).matches(':disabled')).toBe(false));return dialog();}
async function check(){const d=dialog();await waitFor(()=>expect(d.getByRole('button',{name:'Check current repair'}).matches(':disabled')).toBe(false));await userEvent.click(d.getByRole('button',{name:'Check current repair'}));await waitFor(()=>expect(d.getByRole('button',{name:'Check current repair'}).matches(':disabled')).toBe(false));}
// main.tsx renders the app in StrictMode, so the dev build mounts, cleans up and mounts the review
// dialog again. The read that started on the first mount must not be refused as another login.
it('opens the review for the same reviewer when React runs the mount effects twice',async()=>{
 mount(true);const d=await open();expect(d.queryByText(/opened by a different login/)).toBeNull();await d.findByRole('region',{name:'Current saved repair'});
 await userEvent.click(d.getByRole('button',{name:'Accept'}));
 await waitFor(()=>expect(writes).toEqual([expect.objectContaining({action:'approve',revision:JSON.stringify(r1),body:expect.objectContaining({expectedOperatorId:owner.id})})]));await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
});
it('pins the actor and both displayed revisions on approval',async()=>{
 mount();const d=await open();await d.findByRole('region',{name:'Current saved repair'});await userEvent.type(d.getByLabelText('Comment (optional)'),'Checked the finished joints');await userEvent.click(d.getByRole('button',{name:'Accept'}));
 await waitFor(()=>expect(writes).toEqual([{action:'approve',revision:JSON.stringify(r1),body:{comment:'Checked the finished joints',expectedOperatorId:owner.id,expectedSubjectUpdatedAt:s1,expectedAttachmentIds:repair.attachments.map(a=>a.id)}}]));await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
});
it('shows changed repair evidence and requires deliberate review before accepting a resubmitted revision',async()=>{
 mount();const d=await open();await userEvent.type(d.getByLabelText('Comment (optional)'),'Keep this review comment');
 repair={...repair,note:'Replacement repair evidence',updatedAt:r2,attachments:[photo('replacement-after.jpg')]};
 await userEvent.click(d.getByRole('button',{name:'Accept'}));await d.findByText('Replacement repair evidence');expect(writes).toEqual([]);expect(d.getByRole('button',{name:'Accept'}).matches(':disabled')).toBe(true);
 await d.findByTitle('replacement-after.jpg');expect(d.getByLabelText('Comment (optional)')).toHaveProperty('value','Keep this review comment');
 await userEvent.click(d.getByRole('button',{name:'Continue with reviewed repair'}));await userEvent.click(d.getByRole('button',{name:'Accept'}));await waitFor(()=>expect(writes).toHaveLength(1));expect(writes[0]).toMatchObject({revision:JSON.stringify(r2),body:{expectedOperatorId:owner.id}});
});
it('requires a new assignment review while retaining the comment',async()=>{
 mount();const d=await open();await userEvent.type(d.getByLabelText('Comment (optional)'),'My existing note');subjectRevision=s2;assignment='Replacement repair team';await userEvent.click(d.getByRole('button',{name:'Accept'}));
 await d.findByText(/Replacement repair team/);expect(writes).toEqual([]);await userEvent.click(d.getByRole('button',{name:'Continue with reviewed repair'}));await userEvent.click(d.getByRole('button',{name:'Accept'}));await waitFor(()=>expect(writes).toHaveLength(1));expect(writes[0]).toMatchObject({body:{expectedSubjectUpdatedAt:s2,comment:'My existing note'}});
});
it('refuses a silent operator switch and keeps the original comment privately for the original actor',async()=>{
 const qc=mount();const d=await open();await userEvent.type(d.getByLabelText('Comment (optional)'),'Original operator review');actor=user('manager');await userEvent.click(d.getByRole('button',{name:'Accept'}));
 await waitFor(()=>expect(d.queryByLabelText('Comment (optional)')).toBeNull());expect(writes).toEqual([]);expect(d.queryByRole('region',{name:'Current saved repair'})).toBeNull();
 actor=owner;act(()=>qc.setQueryData(ME_KEY,owner));await check();await waitFor(()=>expect(d.getByLabelText('Comment (optional)')).toHaveProperty('value','Original operator review'));expect(writes).toEqual([]);
});
it('review dialog states the other-login message once',async()=>{
 mount();const d=await open();actor=user('manager');await userEvent.click(d.getByRole('button',{name:'Accept'}));
 await waitFor(()=>expect(d.queryByLabelText('Comment (optional)')).toBeNull());expect(writes).toEqual([]);
 expectEachMessageOnce(document.body);expect(screen.getAllByText(RECOVERY.otherLogin('repair review'))).toHaveLength(1);
});
it('does not overwrite a newer same-ID permission loss with a delayed account reply',async()=>{
 let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});let waiting=false;
 server.use(http.get('/api/me',async()=>{waiting=true;const old={...owner};await held;return HttpResponse.json(old);}));
 const qc=mount();await userEvent.click(await screen.findByRole('button',{name:'Accept fix'}));await waitFor(()=>expect(waiting).toBe(true));actor={...owner,role:'accountant'};act(()=>qc.setQueryData(ME_KEY,actor));release();
 await waitFor(()=>expect(dialog().getByRole('button',{name:'Check current repair'}).matches(':disabled')).toBe(false));expect(qc.getQueryData(ME_KEY)).toMatchObject({role:'accountant'});expect(dialog().queryByRole('region',{name:'Current saved repair'})).toBeNull();expect(writes).toEqual([]);
});
it('checks a lost successful approval without another write or a false second approval',async()=>{
 failAfter=true;mount();const d=await open();await userEvent.click(d.getByRole('button',{name:'Accept'}));await d.findByText('Interrupted repair response');expect(writes).toHaveLength(1);await check();await d.findByText(/Current repair status: posted/);expect(d.getByRole('button',{name:'Accept'}).matches(':disabled')).toBe(true);expect(writes).toHaveLength(1);
});
it('offers existing creator drafts only through retained repair recovery, with no unkeyed file picker or blind submit',async()=>{
 repair={...repair,status:'draft',createdBy:owner.id,byName:owner.name};mount();expect(screen.queryByLabelText('Add a photo or PDF')).toBeNull();expect(screen.queryByRole('button',{name:'Mark fixed'})).toBeNull();await userEvent.click(screen.getByRole('button',{name:'Continue repair'}));expect(screen.getByRole('dialog',{name:'Existing repair recovery'}).textContent).toBe(fixId);expect(writes).toEqual([]);
});
it('refuses a repair response from another site',async()=>{
 repair={...repair,projectId:newId()};mount();await userEvent.click(await screen.findByRole('button',{name:'Accept fix'}));await dialog().findByText(/unexpected answer|could not check/);expect(dialog().getByRole('button',{name:'Accept'}).matches(':disabled')).toBe(true);expect(writes).toEqual([]);
});
it('blocks synchronous duplicate acceptance while the guarded request is in flight',async()=>{
 let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});server.use(http.post('/api/rectifications/'+fixId+'/approve',async({request})=>{writes.push({action:'approve',body:await request.json(),revision:request.headers.get('if-match')});await held;repair={...repair,status:'posted',updatedAt:r2};return HttpResponse.json(subject());}));
 mount();const d=await open();const accept=d.getByRole('button',{name:'Accept'});act(()=>{fireEvent.click(accept);fireEvent.click(accept);});await waitFor(()=>expect(writes).toHaveLength(1));release();await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());expect(writes).toHaveLength(1);
});

it('keeps the opening existing-draft dialog and local evidence when background refresh removes or replaces the live repair',async()=>{
 repair={...repair,status:'draft',createdBy:owner.id,byName:owner.name};const qc=testQueryClient();qc.setQueryData(ME_KEY,owner);qc.setQueryData(docKey('snag',subjectId),subject());
 const props={subject:'snag' as const,subjectId,projectId:PROJECT.id,status:'open' as const,fixes:[repair]};
 const view=render(<QueryClientProvider client={qc}><FixesCard {...props}/></QueryClientProvider>);
 await userEvent.click(screen.getByRole('button',{name:'Continue repair'}));await userEvent.type(screen.getByLabelText('Local repair evidence'),'Keep unconfirmed after-photo B');
 view.rerender(<QueryClientProvider client={qc}><FixesCard {...props} fixes={[]}/></QueryClientProvider>);
 expect(screen.getByLabelText('Local repair evidence')).toHaveProperty('value','Keep unconfirmed after-photo B');
 const replacement={...repair,id:newId(),status:'submitted' as const};view.rerender(<QueryClientProvider client={qc}><FixesCard {...props} fixes={[replacement]}/></QueryClientProvider>);
 expect(screen.getByRole('dialog',{name:'Existing repair recovery'}).textContent).toBe(fixId);expect(screen.getByLabelText('Local repair evidence')).toHaveProperty('value','Keep unconfirmed after-photo B');expect(writes).toEqual([]);
});

it('keeps a send-back reason and pins its actor, repair revision, subject revision and evidence',async()=>{
 mount();await userEvent.click(screen.getByRole('button',{name:'Not fixed'}));const d=dialog();await waitFor(()=>expect(d.getByRole('button',{name:'Send back'}).matches(':disabled')).toBe(false));
 await userEvent.click(d.getByRole('button',{name:'Send back'}));await d.findByText('Enter a reason');expect(writes).toEqual([]);await userEvent.type(d.getByLabelText('What is still wrong'),'Water still seeps through the joint');await userEvent.click(d.getByRole('button',{name:'Send back'}));
 await waitFor(()=>expect(writes).toEqual([{action:'reject',revision:JSON.stringify(r1),body:{comment:'Water still seeps through the joint',expectedOperatorId:owner.id,expectedSubjectUpdatedAt:s1,expectedAttachmentIds:repair.attachments.map(a=>a.id)}}]));
});
it('guards draft discard with the exact reviewed evidence and opening operator',async()=>{
 repair={...repair,status:'draft',createdBy:owner.id};mount();await userEvent.click(screen.getByRole('button',{name:'Discard draft'}));const d=dialog();await waitFor(()=>expect(d.getByRole('button',{name:'Discard draft'}).matches(':disabled')).toBe(false));await userEvent.click(d.getByRole('button',{name:'Discard draft'}));
 await waitFor(()=>expect(writes).toEqual([{action:'discard',revision:JSON.stringify(r1),body:{expectedOperatorId:owner.id,expectedSubjectUpdatedAt:s1,expectedAttachmentIds:repair.attachments.map(a=>a.id)}}]));await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
});
it('shows refreshed evidence on focus but never adopts it for approval without explicit review',async()=>{
 mount();const d=await open();await userEvent.type(d.getByLabelText('Comment (optional)'),'Keep my focus-time review');repair={...repair,updatedAt:r2,note:'Fresh evidence from another tab',attachments:[photo('fresh-after.jpg')]};
 await act(async()=>{focusManager.setFocused(false);focusManager.setFocused(true);});await d.findByText('Fresh evidence from another tab');expect(d.getByRole('button',{name:'Accept'}).matches(':disabled')).toBe(true);expect(d.getByLabelText('Comment (optional)')).toHaveProperty('value','Keep my focus-time review');expect(writes).toEqual([]);expect(d.getByRole('button',{name:'Continue with reviewed repair'})).toBeTruthy();
});
it('holds an atomic evidence conflict and requires fresh evidence review without losing the comment',async()=>{
 let conflict=true;server.use(http.post('/api/rectifications/'+fixId+'/approve',async({request})=>{writes.push({action:'approve',body:await request.json(),revision:request.headers.get('if-match')});if(conflict){repair={...repair,attachments:[...repair.attachments,photo('additional-after.jpg')]};return HttpResponse.json({code:'RECTIFICATION_EVIDENCE_CHANGED',message:'The repair evidence changed. Check the current repair.'},{status:409});}repair={...repair,status:'posted',updatedAt:r2};return HttpResponse.json(subject());}));
 mount();const d=await open();await userEvent.type(d.getByLabelText('Comment (optional)'),'Review survives evidence conflict');await userEvent.click(d.getByRole('button',{name:'Accept'}));await d.findByText('The repair evidence changed. Check the current repair.');expect(d.getByRole('button',{name:'Accept'}).matches(':disabled')).toBe(true);expect(d.queryByRole('region',{name:'Current saved repair'})).toBeNull();
 await check();await d.findByTitle('additional-after.jpg');expect(d.getByLabelText('Comment (optional)')).toHaveProperty('value','Review survives evidence conflict');expect(d.getByRole('button',{name:'Accept'}).matches(':disabled')).toBe(true);conflict=false;await userEvent.click(d.getByRole('button',{name:'Continue with reviewed repair'}));await userEvent.click(d.getByRole('button',{name:'Accept'}));await waitFor(()=>expect(writes).toHaveLength(2));expect(writes[1]).toMatchObject({body:{expectedAttachmentIds:repair.attachments.map(a=>a.id)}});
});
