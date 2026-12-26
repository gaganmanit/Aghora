import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens, type SessionUser } from '../../api';
import { ME_KEY } from '../../auth';
import { uploadAttachment } from '../../components/Attachments';
import { currentPosition } from '../../geolocation';
import { newId, PROJECT, user } from '../../test-fixtures';
import { testQueryClient, expectEachMessageOnceOnPage } from '../../test-utils';
import type { Attachment } from '../../workflow';
import { GroupPhoto } from './GroupPhoto';
import type { AttendanceDayRecord } from './types';

// Pass 7 (4.9): whatever state a test ends in, the screen says each thing once.
afterEach(() => expectEachMessageOnceOnPage());
vi.mock('../../geolocation', () => ({ currentPosition: vi.fn() }));
vi.mock('../../components/Attachments', () => ({ uploadAttachment: vi.fn(), AttachmentList: ({ files }: {files: Attachment[]}) => <div>{files.map(f => <span key={f.id}>Saved {f.filename}</span>)}</div> }));
const server = setupServer(), owner = user('owner'), date = '2026-12-13';
const first = new File(['first-photo'], 'fictional-a.jpg', {type:'image/jpeg'}), second = new File(['second-photo'], 'fictional-b.jpg', {type:'image/jpeg'});
let current: SessionUser, day: AttendanceDayRecord | null, createBodies: unknown[], lookups: number, readsFail: boolean;
let receipts: Map<string, Attachment>, failCode: number, uploadMode: 'reject'|'lost'|'ok';
const photo = (f: File): Attachment => ({id:newId(),filename:f.name,mime:f.type,size:f.size,uploadedBy:owner.id,at:'2026-12-13T01:00:00.000Z'});
const makeDay = (): AttendanceDayRecord => ({id:newId(),projectId:PROJECT.id,date,lat:null,lng:null,note:null,open:true,attachments:[]});
beforeAll(() => server.listen({onUnhandledFrame:'error'}));
afterAll(() => server.close());
afterEach(() => { server.resetHandlers(); vi.clearAllMocks(); });
beforeEach(() => {
 localStorage.clear(); setTokens({accessToken:'fictional',refreshToken:'fictional'});
 current = owner; day=makeDay(); createBodies=[];lookups=0;readsFail=false;receipts=new Map();failCode=503;uploadMode='reject';
 vi.mocked(currentPosition).mockResolvedValue(undefined);
 vi.mocked(uploadAttachment).mockImplementation(async (_type,_id,f,key) => {
  const saved=photo(f);
  if(uploadMode==='ok'||uploadMode==='lost'){day!.attachments.push(saved);receipts.set(key!,saved);}
  if(uploadMode!=='ok') {const {ApiError}=await import('../../api');throw new ApiError(failCode,'UPLOAD_FAILED','Upload interrupted');}
  return saved;
 });
 server.use(http.get('/api/me',()=>HttpResponse.json(current)),
  http.get('/api/projects/:id/attendance/:date/day',({params})=>readsFail?new HttpResponse(null,{status:503}):HttpResponse.json({day:params.id===PROJECT.id&&params.date===date?day:null})),
  http.post('/api/projects/:id/attendance/:date/day',async({request})=>{createBodies.push(await request.json());day=makeDay();return HttpResponse.json({day});}),
  http.get('/api/files/requests/:requestId',({params,request})=>{lookups++;expect(new URL(request.url).searchParams.get('expectedOperatorId')).toBe(owner.id);return HttpResponse.json({attachment:receipts.get(String(params.requestId))??null});}));
});
function mount(){const qc=testQueryClient();qc.setQueryData(ME_KEY,owner);const props={projectId:PROJECT.id,date,canMark:true};const view=render(<QueryClientProvider client={qc}><GroupPhoto {...props}/></QueryClientProvider>);return{qc,...view,change:(p:Partial<typeof props>)=>view.rerender(<QueryClientProvider client={qc}><GroupPhoto {...props} {...p}/></QueryClientProvider>)};}
async function checkedButton() {const button=await screen.findByRole('button',{name:'Check group photos'});await waitFor(()=>expect((button as HTMLButtonElement).disabled).toBe(false));return button;}
async function pick(files=[first,second]) {await waitFor(()=>expect(document.querySelector('input[type=file]')).not.toBeNull());fireEvent.change(document.querySelector('input[type=file]')!,{target:{files}});}
it('retains selected photos after interruption and resumes the same file and opaque key only after explicit read-only check',async()=>{
 mount();await pick();await checkedButton();expect(screen.getByText(first.name)).toBeTruthy();expect(uploadAttachment).toHaveBeenCalledTimes(1);
 const original=vi.mocked(uploadAttachment).mock.calls[0]!;expect(original[3]).toMatch(/^[0-9a-f-]{36}$/);expect(original[4]).toBe(owner.id);
 await userEvent.click(await checkedButton());await screen.findByRole('button',{name:'Continue group photos'});expect(uploadAttachment).toHaveBeenCalledTimes(1);expect(lookups).toBe(1);
 uploadMode='ok';await userEvent.click(screen.getByRole('button',{name:'Continue group photos'}));await waitFor(()=>expect(uploadAttachment).toHaveBeenCalledTimes(3));expect(vi.mocked(uploadAttachment).mock.calls[1]![2]).toBe(first);expect(vi.mocked(uploadAttachment).mock.calls[1]![3]).toBe(original[3]);expect(createBodies).toEqual([]);
});
it('recognizes the exact saved upload request and deliberately skips it without resending or guessing filenames',async()=>{
 uploadMode='lost';mount();await pick();await checkedButton();await userEvent.click(await checkedButton());await screen.findByRole('button',{name:'Continue group photos'});expect(uploadAttachment).toHaveBeenCalledTimes(1);
 uploadMode='ok';await userEvent.click(screen.getByRole('button',{name:'Continue group photos'}));await waitFor(()=>expect(uploadAttachment).toHaveBeenCalledTimes(2));expect(vi.mocked(uploadAttachment).mock.calls[1]![2]).toBe(second);expect(day!.attachments).toHaveLength(2);
});
it('keeps a known day and files after day creation then failed upload without creating another day',async()=>{
 day=null;mount();await pick([first]);await checkedButton();expect(createBodies).toEqual([{expectedOperatorId:owner.id}]);uploadMode='ok';await userEvent.click(await checkedButton());await userEvent.click(await screen.findByRole('button',{name:'Continue group photos'}));await waitFor(()=>expect(uploadAttachment).toHaveBeenCalledTimes(2));expect(createBodies).toHaveLength(1);
});
it('retains the selected photo while GPS is pending and refuses a changed actor before opening the day',async()=>{
 day=null;let release!:(value:undefined)=>void;vi.mocked(currentPosition).mockReturnValue(new Promise(resolve=>{release=resolve;}));const v=mount();await pick([first]);await waitFor(()=>expect(currentPosition).toHaveBeenCalledTimes(1));current=user('manager');act(()=>v.qc.setQueryData(ME_KEY,current));release(undefined);await waitFor(()=>expect(screen.queryByText('Checking or uploading group photos…')).toBeNull());expect(screen.queryByText(first.name)).toBeNull();expect(screen.getByText(/Unsent group photos were removed/)).toBeTruthy();expect(createBodies).toEqual([]);expect(uploadAttachment).not.toHaveBeenCalled();
});
it('blocks retargeting selected photos to another site or day and requires a check after returning',async()=>{
 const v=mount();await pick([first]);await checkedButton();v.change({date:'2026-12-12'});expect(screen.queryByRole('button',{name:'Continue group photos'})).toBeNull();v.change({});await userEvent.click(await checkedButton());await screen.findByRole('button',{name:'Continue group photos'});expect(uploadAttachment).toHaveBeenCalledTimes(1);
});
it('holds recovery through failed reads and closed days with all files preserved',async()=>{
 mount();await pick([first]);await checkedButton();readsFail=true;await userEvent.click(await checkedButton());await waitFor(()=>expect((screen.getByRole('button',{name:'Check group photos'}) as HTMLButtonElement).disabled).toBe(false));expect(screen.queryByRole('button',{name:'Continue group photos'})).toBeNull();readsFail=false;day!.open=false;await userEvent.click(await checkedButton());await screen.findByText('This attendance day is no longer open for photos.');expect(screen.getByText(first.name)).toBeTruthy();expect(uploadAttachment).toHaveBeenCalledTimes(1);
});
it.each([413,415])('allows replacing definitively rejected photo HTTP %s with a new opaque upload key',async status=>{
 failCode=status;mount();await pick([first]);await checkedButton();const key=vi.mocked(uploadAttachment).mock.calls[0]![3];await userEvent.click(await checkedButton());await userEvent.click(await screen.findByRole('button',{name:'Replace rejected photo'}));uploadMode='ok';await pick([second]);await waitFor(()=>expect(uploadAttachment).toHaveBeenCalledTimes(2));expect(vi.mocked(uploadAttachment).mock.calls[1]![3]).not.toBe(key);
});
it('hides saved photos and blocks continuation when the original operator loses role or project eligibility',async()=>{
 const v=mount();await pick([first]);await checkedButton();await userEvent.click(await checkedButton());await screen.findByRole('button',{name:'Continue group photos'});current={...owner,role:'accountant'};act(()=>v.qc.setQueryData(ME_KEY,current));await waitFor(()=>expect(screen.queryByRole('button',{name:'Continue group photos'})).toBeNull());expect(screen.getByText(first.name)).toBeTruthy();current=owner;act(()=>v.qc.setQueryData(ME_KEY,owner));expect(screen.queryByRole('button',{name:'Continue group photos'})).toBeNull();
});
it('does not accept a receipt that is not yet visible on the exact day and preserves its key for another check',async()=>{
 uploadMode='lost';mount();await pick([first]);await checkedButton();const saved=day!.attachments.pop()!;await userEvent.click(await checkedButton());await waitFor(()=>expect(lookups).toBe(1));expect(screen.queryByRole('button',{name:'Continue group photos'})).toBeNull();day!.attachments.push(saved);await userEvent.click(await checkedButton());await screen.findByRole('button',{name:'Continue group photos'});expect(uploadAttachment).toHaveBeenCalledTimes(1);
});
it('keeps unsent files after replacing a rejected photo and never resends the acknowledged prefix',async()=>{
 let attempts=0;vi.mocked(uploadAttachment).mockImplementation(async(_type,_id,f,key)=>{attempts++;if(attempts===2){const {ApiError}=await import('../../api');throw new ApiError(415,'UNSUPPORTED_TYPE','Photo type unsupported');}const saved=photo(f);day!.attachments.push(saved);receipts.set(key!,saved);return saved;});
 mount();await pick();await checkedButton();expect(uploadAttachment).toHaveBeenCalledTimes(2);await userEvent.click(await checkedButton());await userEvent.click(await screen.findByRole('button',{name:'Replace rejected photo'}));const replacement=new File(['replacement'],'replacement.jpg',{type:'image/jpeg'});await pick([replacement]);await waitFor(()=>expect(screen.queryByRole('region',{name:'Group photo recovery'})).toBeNull());expect(vi.mocked(uploadAttachment).mock.calls.map(c=>c[2])).toEqual([first,second,replacement]);
});
it('still shows saved photos to an authorised read-only operator without offering uploads',async()=>{
 current={...owner,role:'accountant'};day!.attachments=[photo(first)];const qc=testQueryClient();qc.setQueryData(ME_KEY,current);render(<QueryClientProvider client={qc}><GroupPhoto projectId={PROJECT.id} date={date} canMark={false}/></QueryClientProvider>);expect(await screen.findByText('Saved '+first.name)).toBeTruthy();expect(document.querySelector('input[type=file]')).toBeNull();
});
it('blocks continuation if a delayed status check sees the same supervisor lose the original site',async()=>{
 current={...owner,role:'supervisor',projectIds:[PROJECT.id]};const v=mount();act(()=>v.qc.setQueryData(ME_KEY,current));await pick([first]);await checkedButton();let release!:()=>void;const wait=new Promise<void>(r=>{release=r;});server.use(http.get('/api/files/requests/:requestId',async()=>{await wait;return HttpResponse.json({attachment:null});}));
 await userEvent.click(await checkedButton());current={...current,projectIds:[]};act(()=>v.qc.setQueryData(ME_KEY,current));release();await waitFor(()=>expect(screen.queryByText('Checking or uploading group photos…')).toBeNull());expect(screen.queryByRole('button',{name:'Continue group photos'})).toBeNull();expect(uploadAttachment).toHaveBeenCalledTimes(1);expect(screen.getByText(first.name)).toBeTruthy();
});
it('holds a mismatched saved day and retains files without upload retries',async()=>{
 mount();await pick([first]);await checkedButton();day={...makeDay(),projectId:newId()};await userEvent.click(await checkedButton());await checkedButton();expect(screen.queryByRole('button',{name:'Continue group photos'})).toBeNull();expect(uploadAttachment).toHaveBeenCalledTimes(1);
});

it('keeps denied saved photos concealed after a 503 and remount until a successful explicit access refresh',async()=>{
 day!.attachments=[photo(first)];const v=mount();await screen.findByText('Saved '+first.name);
 let status=403;server.use(http.get('/api/projects/:id/attendance/:date/day',()=>status===200?HttpResponse.json({day}):HttpResponse.json({code:'DENIED_OR_UNAVAILABLE',message:'Photo access check failed'},{status})));
 await act(async()=>{await v.qc.refetchQueries({queryKey:['attendance-day',PROJECT.id,date]});});
 await waitFor(()=>expect(screen.queryByText('Saved '+first.name)).toBeNull());status=503;
 await act(async()=>{await v.qc.refetchQueries({queryKey:['attendance-day',PROJECT.id,date]});});
 await waitFor(()=>expect(screen.queryByText('Saved '+first.name)).toBeNull());v.unmount();
 render(<QueryClientProvider client={v.qc}><GroupPhoto projectId={PROJECT.id} date={date} canMark/></QueryClientProvider>);
 await screen.findByText('Photo access check failed');expect(screen.queryByText('Saved '+first.name)).toBeNull();
 status=200;await userEvent.click(await screen.findByRole('button',{name:'Retry group photo access'}));await screen.findByText('Saved '+first.name);
});

it('clears unsent files on an operator change and does not restore them when the original operator returns',async()=>{
 const v=mount();await pick([first]);await checkedButton();current=user('manager');act(()=>v.qc.setQueryData(ME_KEY,current));
 await waitFor(()=>expect(screen.queryByRole('region',{name:'Group photo recovery'})).toBeNull());
 expect(screen.queryByText(first.name)).toBeNull();await screen.findByText(/Unsent group photos were removed/);
 current=owner;act(()=>v.qc.setQueryData(ME_KEY,owner));await waitFor(()=>expect(screen.queryByRole('region',{name:'Group photo recovery'})).toBeNull());expect(uploadAttachment).toHaveBeenCalledTimes(1);
});
