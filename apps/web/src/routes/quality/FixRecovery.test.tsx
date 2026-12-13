import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError, setTokens, type ApiInit } from '../../api';
vi.mock('../../api', async original => { const actual = await original<typeof import('../../api')>(); return { ...actual, api: vi.fn(actual.api) }; });
let originalApi: typeof api;
let view: ReturnType<typeof render>;
let navigation: ReturnType<typeof createRouter>;
import { ME_KEY } from '../../auth';
import { newId, PROJECT, user } from '../../test-fixtures';
import { testQueryClient } from '../../test-utils';
import type { Attachment } from '../../workflow';
import { FixesCard } from './FixesCard';
import { FixRecoveryDialog } from './FixRecoveryDialog';
import { docKey, type Fix } from './types';
const server=setupServer(),owner=user('owner'),subjectId=newId(),fixId=newId();
const date='2026-12-13T06:00:00.000Z',photo=new File(['fictional repair photo'],'fictional-repair.jpg',{type:'image/jpeg'});
let subjectRevision=date,assignment='Fictional repair operator';
let successPrefix=0,storeFailed=true,networkFailure=false;
let actor=owner,qc:QueryClient,fix:Fix|null,uploads:number,creates:number,submits:number,failUpload:boolean,failSubmit:boolean,loseCreate:boolean;
let uploaded=new Map<string,Attachment>(),uploadKeys:string[],submitBodies:Array<{body:Record<string,unknown>;header:string|null}>,lookupKeys:string[];
const subject=()=>({id:subjectId,projectId:PROJECT.id,status:fix?.status==='posted'?'closed':fix?.status==='submitted'?'fixed':'open',updatedAt:subjectRevision,assigneeType:'user',assigneeUserId:owner.id,assigneeContractorId:null,assigneeName:assignment,fixes:fix?[fix]:[]});
const detail=()=>({...fix!,subjectType:'snag',subjectId,projectId:PROJECT.id,subject:subject()});
beforeAll(async()=>{originalApi=(await vi.importActual<typeof import('../../api')>('../../api')).api;server.listen({onUnhandledFrame:'error'});});afterAll(()=>server.close());afterEach(()=>{server.resetHandlers();vi.restoreAllMocks();});
beforeEach(()=>{
 vi.spyOn(URL,'createObjectURL').mockImplementation(()=> 'blob:repair-'+newId());
 localStorage.clear();setTokens({accessToken:'t',refreshToken:'r'});actor=owner;successPrefix=0;storeFailed=true;networkFailure=false;subjectRevision=date;assignment='Fictional repair operator';fix=null;uploads=0;creates=0;submits=0;failUpload=true;failSubmit=false;loseCreate=false;uploaded=new Map();uploadKeys=[];lookupKeys=[];submitBodies=[];
 server.use(
  http.get('/api/me',()=>HttpResponse.json(actor)),
  http.get('/api/snags/'+subjectId,()=>HttpResponse.json(subject())),
  http.post('/api/snags/'+subjectId+'/fixes',async({request})=>{creates++;const b=await request.json() as {note:string};fix={id:fixId,note:b.note,status:'draft',createdBy:owner.id,byName:owner.name,createdAt:date,updatedAt:date,attachments:[],history:[]};return loseCreate?new HttpResponse(null,{status:503}):HttpResponse.json({...subject(),createdFixId:fixId},{status:201});}),
  http.get('/api/rectifications/'+fixId,()=>HttpResponse.json(detail())),
  http.get('/api/files/requests/:requestId',({params,request})=>{const u=new URL(request.url);expect(u.searchParams.get('docType')).toBe('rectification');expect(u.searchParams.get('docId')).toBe(fixId);expect(u.searchParams.get('expectedOperatorId')).toBe(owner.id);lookupKeys.push(String(params.requestId));return HttpResponse.json({attachment:uploaded.get(String(params.requestId))??null});}),
  http.post('/api/rectifications/'+fixId+'/submit',async({request})=>{submits++;submitBodies.push({body:await request.json() as Record<string,unknown>,header:request.headers.get('if-match')});fix={...fix!,status:'submitted',updatedAt:'2026-12-13T06:01:00.000Z'};return failSubmit?new HttpResponse(null,{status:503}):HttpResponse.json(subject());}),
  http.get('/api/files/:id',()=>new HttpResponse(new Uint8Array([1,2,3]),{headers:{'content-type':'image/jpeg'}})),
 );
 vi.mocked(api).mockImplementation(async function<T>(path:string,init?:ApiInit):Promise<T>{
  if(path!=='/api/files'||init?.method!=='POST')return originalApi<T>(path,init);
  uploads++;const form=init.body as FormData;expect(form.get('docType')).toBe('rectification');expect(form.get('docId')).toBe(fixId);if(form.get('requestId'))expect(form.get('expectedOperatorId')).toBe(owner.id);const selected=form.get('file') as File;expect(selected).toBeInstanceOf(File);
  const key=String(form.get('requestId'));uploadKeys.push(key);const attachment=uploaded.get(key)??{id:newId(),filename:selected.name,mime:selected.type,size:selected.size,uploadedBy:owner.id,at:date};const failed=failUpload&&uploads>successPrefix;if(!failed||storeFailed){uploaded.set(key,attachment);fix!.attachments=[...new Map([...fix!.attachments,...uploaded.values()].map(a=>[a.id,a])).values()];}
  if(failed&&networkFailure)throw new TypeError('Failed to fetch');
  if(failed)throw new ApiError(503,'OFFLINE','Fictional upload response interrupted');
  return attachment as T;
 });
});
async function open(routed=false){qc=testQueryClient();qc.setQueryData(ME_KEY,owner);qc.setQueryData(docKey('snag',subjectId),subject());const card=<FixesCard subject="snag" subjectId={subjectId} projectId={PROJECT.id} status="open" fixes={[]}/>;
if(routed){const root=createRootRoute({component:()=> <Outlet/>});const start=createRoute({getParentRoute:()=>root,path:'/',component:()=>card});const away=createRoute({getParentRoute:()=>root,path:'/analytics',component:()=> <p>Other view</p>});navigation=createRouter({routeTree:root.addChildren([start,away]),history:createMemoryHistory({initialEntries:['/']})});view=render(<QueryClientProvider client={qc}><RouterProvider router={navigation}/></QueryClientProvider>);}else view=render(<QueryClientProvider client={qc}>{card}</QueryClientProvider>);
await userEvent.click(await screen.findByRole('button',{name:'Record fix'}));const dialog=within(screen.getByRole('dialog',{name:'Record the fix'}));await userEvent.type(dialog.getByLabelText('What was done'),'Fictional sealed joints');await userEvent.upload(dialog.getByLabelText(/Take a photo/),photo);return dialog;}
async function interrupted(){const dialog=await open();await userEvent.click(dialog.getByRole('button',{name:'Mark fixed'}));await waitFor(()=>expect(uploads).toBe(1));return dialog;}

it('retains a known repair and photo after a lost upload response and resumes without duplicate create or upload',async()=>{
 const d=await interrupted();expect(d.getByLabelText('What was done')).toHaveProperty('value','Fictional sealed joints');expect(d.getByRole('img',{name:'Photo 1'})).toBeTruthy();
 await userEvent.click(await d.findByRole('button',{name:'Check saved repair'}));await d.findByRole('button',{name:'Continue checked repair'});expect(creates).toBe(1);expect(submits).toBe(0);expect(lookupKeys).toEqual(uploadKeys);
 await userEvent.click(d.getByRole('button',{name:'Continue checked repair'}));await userEvent.click(d.getByRole('button',{name:'Mark fixed'}));await d.findByText('Repair submitted for checking.');
 expect(creates).toBe(1);expect(uploads).toBe(1);expect(submits).toBe(1);expect(submitBodies[0]).toEqual({body:{expectedOperatorId:owner.id,expectedSubjectUpdatedAt:date,expectedAttachmentIds:[...uploaded.values()].map(file=>file.id)},header:JSON.stringify(date)});
 expect(d.queryByText('Repair accepted.')).toBeNull();
});
it('retries a confirmed missing photo only by explicit action using its original request key',async()=>{
 const d=await interrupted();uploaded.clear();fix!.attachments=[];failUpload=false;
 await userEvent.click(await d.findByRole('button',{name:'Check saved repair'}));await d.findByRole('button',{name:'Continue checked repair'});expect(uploads).toBe(1);
 await userEvent.click(d.getByRole('button',{name:'Continue checked repair'}));expect(uploads).toBe(1);await userEvent.click(d.getByRole('button',{name:'Mark fixed'}));await d.findByText('Repair submitted for checking.');expect(creates).toBe(1);expect(uploadKeys).toHaveLength(2);expect(uploadKeys[1]).toBe(uploadKeys[0]);
});
it('reads a lost submit response truthfully without submitting a second time',async()=>{
 failUpload=false;failSubmit=true;const d=await open();await userEvent.click(d.getByRole('button',{name:'Mark fixed'}));await waitFor(()=>expect(submits).toBe(1));await userEvent.click(await d.findByRole('button',{name:'Check saved repair'}));await d.findByText('Repair submitted for checking.');expect(d.queryByRole('button',{name:'Mark fixed'})).toBeNull();expect(submits).toBe(1);expect(d.queryByText('Repair accepted.')).toBeNull();
});
it('never adopts a note-matching repair when the create response has no exact known identity',async()=>{
 loseCreate=true;const d=await open();await userEvent.click(d.getByRole('button',{name:'Mark fixed'}));await d.findByRole('button',{name:'Check saved repair'});await userEvent.click(d.getByRole('button',{name:'Check saved repair'}));await d.findByText(/The creation response was not confirmed/);expect(creates).toBe(1);expect(uploads).toBe(0);expect(submits).toBe(0);expect(d.queryByRole('button',{name:'Continue checked repair'})).toBeNull();
});
it.each(['operator','role','site'] as const)('hides retained evidence on changed %s and restores only after successful same-operator scoped reads',async(reason)=>{
 const d=await interrupted();actor=reason==='operator'?user('owner'):reason==='role'?{...owner,role:'accountant'}:{...owner,role:'supervisor',projectIds:[]};
 await userEvent.click(await d.findByRole('button',{name:'Check saved repair'}));await waitFor(()=>expect(screen.queryByLabelText('What was done')).toBeNull());expect(screen.queryByRole('img',{name:'Photo 1'})).toBeNull();
 server.use(http.get('/api/me',()=>new HttpResponse(null,{status:503})));await userEvent.click(screen.getByRole('button',{name:'Check saved repair'}));await waitFor(()=>expect(screen.queryByLabelText('What was done')).toBeNull());
 actor=owner;server.use(http.get('/api/me',()=>HttpResponse.json(actor)));await userEvent.click(screen.getByRole('button',{name:'Check saved repair'}));expect(await screen.findByLabelText('What was done')).toHaveProperty('value','Fictional sealed joints');expect(creates).toBe(1);expect(submits).toBe(0);
});
it('does not adopt a different creator, subject or project during a known repair check',async()=>{
 const d=await interrupted();server.use(http.get('/api/rectifications/'+fixId,()=>HttpResponse.json({...detail(),subjectId:newId(),createdBy:newId(),projectId:newId()})));
 await userEvent.click(await d.findByRole('button',{name:'Check saved repair'}));await d.findByText(/saved repair could not be confirmed/i);expect(d.queryByRole('button',{name:'Continue checked repair'})).toBeNull();expect(d.getByRole('img',{name:'Photo 1'})).toBeTruthy();expect(submits).toBe(0);
});


it('reviews changed assignment before deliberately continuing the same known repair',async()=>{
 const d=await interrupted();subjectRevision='2026-12-13T06:02:00.000Z';assignment='Fictional new repair supervisor';
 await userEvent.click(await d.findByRole('button',{name:'Check saved repair'}));await d.findByText('Current assignment: Fictional new repair supervisor');expect(submits).toBe(0);
 await userEvent.click(d.getByRole('button',{name:'Continue checked repair'}));expect(submits).toBe(0);await userEvent.click(d.getByRole('button',{name:'Mark fixed'}));await d.findByText('Repair submitted for checking.');expect(submitBodies[0]!.body.expectedSubjectUpdatedAt).toBe(subjectRevision);
});
it('does not resurrect denied private entries after a later transient read failure',async()=>{
 const d=await interrupted();server.use(http.get('/api/rectifications/'+fixId,()=>new HttpResponse(null,{status:403})));
 await userEvent.click(await d.findByRole('button',{name:'Check saved repair'}));await waitFor(()=>expect(screen.queryByLabelText('What was done')).toBeNull());
 server.use(http.get('/api/rectifications/'+fixId,()=>new HttpResponse(null,{status:503})));await userEvent.click(screen.getByRole('button',{name:'Check saved repair'}));await waitFor(()=>expect(screen.queryByLabelText('What was done')).toBeNull());expect(screen.queryByRole('img',{name:'Photo 1'})).toBeNull();expect(submits).toBe(0);
 server.use(http.get('/api/rectifications/'+fixId,()=>HttpResponse.json(detail())));await userEvent.click(screen.getByRole('button',{name:'Check saved repair'}));expect(await screen.findByLabelText('What was done')).toHaveProperty('value','Fictional sealed joints');
});


it('does not create a repair after unmounting during the initial scoped read',async()=>{
 const d=await open();let release!:(value:Response)=>void;let waiting=false;
 server.use(http.get('/api/snags/'+subjectId,()=>{waiting=true;return new Promise<Response>(resolve=>{release=resolve;});}));
 await userEvent.click(d.getByRole('button',{name:'Mark fixed'}));await waitFor(()=>expect(waiting).toBe(true));
 view.unmount();await act(async()=>{release(HttpResponse.json(subject()));});
 expect(creates).toBe(0);expect(uploads).toBe(0);expect(submits).toBe(0);
});
it('synchronously blocks a repeated Mark fixed click within the same event turn',async()=>{
 const d=await open();const button=d.getByRole('button',{name:'Mark fixed'});
 act(()=>{fireEvent.click(button);fireEvent.click(button);});await d.findByRole('button',{name:'Check saved repair'});
 expect(creates).toBe(1);expect(uploads).toBe(1);expect(submits).toBe(0);
});


it('confirms closing incomplete repair evidence and Escape keeps the form open when cancelled',async()=>{
 const d=await interrupted(),confirmation=vi.spyOn(window,'confirm').mockReturnValue(false);
 await userEvent.click(d.getAllByRole('button',{name:'Close'})[0]!);expect(confirmation).toHaveBeenCalled();expect(d.getByRole('img',{name:'Photo 1'})).toBeTruthy();
 await userEvent.keyboard('{Escape}');expect(confirmation).toHaveBeenCalledTimes(2);expect(d.getByLabelText('What was done')).toHaveProperty('value','Fictional sealed joints');
 confirmation.mockReturnValue(true);await userEvent.click(d.getAllByRole('button',{name:'Close'})[0]!);await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());expect(creates).toBe(1);expect(uploads).toBe(1);expect(submits).toBe(0);
});
it('blocks navigation away from pending repair evidence unless explicitly confirmed',async()=>{
 await open(true);const confirmation=vi.spyOn(window,'confirm').mockReturnValue(false);
 act(()=>{void navigation.navigate({to:'/analytics'});});await waitFor(()=>expect(confirmation).toHaveBeenCalled());expect(screen.getByRole('img',{name:'Photo 1'})).toBeTruthy();expect(screen.queryByText('Other view')).toBeNull();
 confirmation.mockReturnValue(true);act(()=>{void navigation.navigate({to:'/analytics'});});expect(await screen.findByText('Other view')).toBeTruthy();expect(creates).toBe(0);
});
it('requests a native unload check while local photos remain and performs no writes',async()=>{
 await open();const unload=new Event('beforeunload',{cancelable:true});window.dispatchEvent(unload);expect(unload.defaultPrevented).toBe(true);expect(creates).toBe(0);expect(uploads).toBe(0);
});

it.each(['operator','role','site'] as const)('never publishes an older identity read over a newer %s restriction',async(reason)=>{
 const d=await open();let release!:(value:Response)=>void;let waiting=false;
 server.use(http.get('/api/me',()=>{waiting=true;return new Promise<Response>(resolve=>{release=resolve;});}));
 await userEvent.click(d.getByRole('button',{name:'Mark fixed'}));await waitFor(()=>expect(waiting).toBe(true));
 const newer=reason==='operator'?user('owner'):reason==='role'?{...owner,role:'accountant'}:{...owner,role:'supervisor',projectIds:[]};
 await act(async()=>{qc.setQueryData(ME_KEY,newer);});await act(async()=>{release(HttpResponse.json(owner));});
 await waitFor(()=>expect(screen.getByRole('button',{name:'Check saved repair'})).toHaveProperty('disabled',false));
 expect(qc.getQueryData(ME_KEY)).toEqual(newer);expect(screen.queryByLabelText('What was done')).toBeNull();expect(creates).toBe(0);expect(uploads).toBe(0);
});


it.each(['submitted','posted'] as const)('keeps the unsent second photo available after another tab makes the repair %s',async status=>{
 successPrefix=1;storeFailed=false;const d=await open();const second=new File(['fictional second view'],'fictional-second.jpg',{type:'image/jpeg'});await userEvent.upload(d.getByLabelText(/Take another photo/),second);
 await userEvent.click(d.getByRole('button',{name:'Mark fixed'}));await waitFor(()=>expect(uploads).toBe(2));await d.findByRole('button',{name:'Check saved repair'});
 fix={...fix!,status,updatedAt:'2026-12-13T06:03:00.000Z'};
 await userEvent.click(d.getByRole('button',{name:'Check saved repair'}));await d.findByText(status==='submitted'?'Repair submitted for checking.':'Repair accepted.');
 const download=await d.findByRole('link',{name:'Download fictional-second.jpg'});expect(download.getAttribute('download')).toBe(second.name);expect(download.getAttribute('href')).toMatch(/^blob:/);
 expect(d.queryByRole('button',{name:'Mark fixed'})).toBeNull();expect(creates).toBe(1);expect(uploads).toBe(2);expect(submits).toBe(0);
 const confirmation=vi.spyOn(window,'confirm').mockReturnValue(false);await userEvent.click(d.getAllByRole('button',{name:'Close'})[0]!);expect(confirmation).toHaveBeenCalled();expect(d.getByRole('link',{name:'Download fictional-second.jpg'})).toBeTruthy();
 const unload=new Event('beforeunload',{cancelable:true});window.dispatchEvent(unload);expect(unload.defaultPrevented).toBe(true);
 await userEvent.click(d.getByRole('button',{name:'Discard local photos'}));expect(d.getByRole('link',{name:'Download fictional-second.jpg'})).toBeTruthy();
 confirmation.mockReturnValue(true);await userEvent.click(d.getByRole('button',{name:'Discard local photos'}));expect(d.queryByRole('link',{name:'Download fictional-second.jpg'})).toBeNull();
 const afterDiscard=new Event('beforeunload',{cancelable:true});window.dispatchEvent(afterDiscard);expect(afterDiscard.defaultPrevented).toBe(false);expect(uploads).toBe(2);expect(submits).toBe(0);
});
function existingFix(){fix={id:fixId,note:'Fictional sent-back repair',status:'draft',createdBy:owner.id,byName:owner.name,createdAt:date,updatedAt:date,attachments:[{id:newId(),filename:'fictional-existing.jpg',mime:'image/jpeg',size:8,uploadedBy:owner.id,at:date}],history:[]};}
async function openExisting(id=fixId){qc=testQueryClient();qc.setQueryData(ME_KEY,owner);qc.setQueryData(docKey('snag',subjectId),subject());view=render(<QueryClientProvider client={qc}><FixRecoveryDialog subject="snag" subjectId={subjectId} projectId={PROJECT.id} existingFixId={id} onClose={()=>view.unmount()}/></QueryClientProvider>);return within(await screen.findByRole('dialog',{name:'Record the fix'}));}
it('loads the exact existing draft and can submit its saved evidence without creating another repair or reuploading',async()=>{
 existingFix();const d=await openExisting();await waitFor(()=>expect(d.getByLabelText('What was done')).toHaveProperty('value',fix!.note));expect(d.getByLabelText('What was done')).toHaveProperty('readOnly',true);await d.findByRole('img',{name:'fictional-existing.jpg'});
 await waitFor(()=>expect(d.getByRole('button',{name:'Mark fixed'})).toHaveProperty('disabled',false));await userEvent.click(d.getByRole('button',{name:'Mark fixed'}));await d.findByText('Repair submitted for checking.');expect(creates).toBe(0);expect(uploads).toBe(0);expect(submits).toBe(1);
});
it.each([true,false])('retains keyed recovery on an existing draft when the first upload was stored=%s',async stored=>{
 storeFailed=stored;existingFix();const d=await openExisting();await waitFor(()=>expect(d.getByLabelText('What was done')).toHaveProperty('value',fix!.note));await userEvent.upload(d.getByLabelText(/Take a photo/),photo);await userEvent.click(d.getByRole('button',{name:'Mark fixed'}));await waitFor(()=>expect(uploads).toBe(1));
 await userEvent.click(await d.findByRole('button',{name:'Check saved repair'}));await userEvent.click(await d.findByRole('button',{name:'Continue checked repair'}));failUpload=false;await userEvent.click(d.getByRole('button',{name:'Mark fixed'}));await d.findByText('Repair submitted for checking.');expect(creates).toBe(0);expect(uploads).toBe(stored?1:2);if(!stored)expect(uploadKeys[1]).toBe(uploadKeys[0]);expect(submits).toBe(1);
});
it('does not display or adopt a foreign creator when opening an exact existing repair ID',async()=>{
 existingFix();fix!.createdBy=newId();const d=await openExisting();await d.findByText(/saved repair could not be confirmed/i);expect(d.getByLabelText('What was done')).toHaveProperty('value','');expect(d.queryByRole('img',{name:'fictional-existing.jpg'})).toBeNull();expect(creates).toBe(0);expect(uploads).toBe(0);expect(submits).toBe(0);
});
it('uses specific interrupted-response guidance while preserving server validation messages',async()=>{
 networkFailure=true;const d=await interrupted();await d.findByText('The repair response was interrupted.');expect(d.queryByText('Something went wrong. Check your connection and try again.')).toBeNull();expect(d.getByLabelText('What was done')).toHaveProperty('value','Fictional sealed joints');
});


it.each(['','invalid-id'])('fails closed for invalid existing repair id %s without creating a replacement',async id=>{
 existingFix();const d=await openExisting(id);await d.findByText(/saved repair could not be confirmed/i);expect(d.getByRole('button',{name:'Mark fixed'})).toHaveProperty('disabled',true);expect(creates).toBe(0);expect(uploads).toBe(0);expect(submits).toBe(0);
});
