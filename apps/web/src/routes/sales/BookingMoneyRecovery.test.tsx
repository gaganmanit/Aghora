import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, testQueryClient } from '../../test-utils';
import { RECOVERY } from '@aghora/shared';
import { makeRouter } from '../../router';
import { todayIst } from '../../workflow';
import type { BookingDetail } from './types';
const server=setupServer(), owner=user('owner'), voucherId=newId();
let b:BookingDetail, actor=owner, sent:Array<Record<string,unknown>>, checks:URL[], lookup:{voucherId:string|null;kind?:string;status?:string}, readStatus:number;
beforeAll(()=>server.listen({onUnhandledFrame:'error'}));afterAll(()=>server.close());afterEach(()=>{server.resetHandlers();vi.restoreAllMocks();});
function booking(): BookingDetail {
  return {
    id: newId(), bookingNo: 'BK/26-27/001', kind: 'unit', projectId: PROJECT.id,
    unitId: null, clientPartyId: newId(), leadId: null, quotationId: null, tier: null,
    channelPartnerId: null, stage: 'booked', bookingDate: todayIst(), holdUntil: null,
    agreementDate: todayIst(), agreementValuePaise: 100_000, gstBps: 500,
    tokenAmountPaise: null, registeredOn: null, notes: null, cancelledAt: null,
    cancelReason: null, createdAt: '2026-12-12T05:00:00.000Z',
    client: { id: newId(), name: 'Fictional buyer', phone: null, address: null, gstin: null, pan: null, stateCode: '23' },
    project: { ...PROJECT, siteAddress: 'Fictional site', stateCode: '23' },
    unit: null, lead: null, quotation: null, channelPartner: null, receipts: [], commission: null,
    stages: [{
      id: newId(), lineNo: 1, name: 'Plinth', bps: 10000, amountPaise: 100_000,
      gstPaise: 5_000, dueDate: null, demandedAt: '2026-12-12T05:00:00.000Z',
      invoiceId: newId(), invoiceNo: 'SI/26-27/0001', invoiceStatus: 'cancelled',
      invoiceDate: todayIst(), invoiceTotalPaise: 105_000, state: 'pending',
    }],
    money: { agreementValuePaise: 100_000, gstPaise: 5_000, contractTotalPaise: 105_000,
      demandedPaise: 105000, receivedPaise: 0, advanceHeldPaise: 50000, adjustedPaise: 0, outstandingPaise: 105000, collectedPaise: 0 },
  };
}

beforeEach(()=>{
 localStorage.clear();sessionStorage.clear();setTokens({accessToken:'fictional-money',refreshToken:'fictional-money-refresh'});
 b=booking();actor=owner;sent=[];checks=[];lookup={voucherId:null};readStatus=200;
 server.use(http.get('/api/me',()=>HttpResponse.json(actor)),http.get('/api/bookings/:id',()=>readStatus===200?HttpResponse.json(b):HttpResponse.json({code:'UNAVAILABLE',message:'Booking read interrupted'},{status:readStatus})),
 http.get('/api/settings',()=>HttpResponse.json(SETTINGS)),http.get('/api/accounts',()=>HttpResponse.json(Object.values(ACCOUNTS))),
 http.get('/api/notifications/unread-count',()=>HttpResponse.json({count:0})),http.get('/api/approvals/inbox',()=>HttpResponse.json([])),
 http.get('/api/bookings/:id/money-requests/:requestId',({request})=>{checks.push(new URL(request.url));return HttpResponse.json(lookup);}),
 http.post('/api/bookings/:id/receipts',async({request})=>{sent.push(await request.json() as Record<string,unknown>);return HttpResponse.error();}),
 http.post('/api/bookings/:id/adjust-advance',async({request})=>{sent.push(await request.json() as Record<string,unknown>);return HttpResponse.error();}));
});
function mount(){const qc=testQueryClient();const router=makeRouter(qc,createMemoryHistory({initialEntries:['/bookings/'+b.id]}));const view=render(<QueryClientProvider client={qc}><RouterProvider router={router}/></QueryClientProvider>);return{qc,...view};}
async function receipt(){await userEvent.click(await screen.findByRole('button',{name:'Record receipt'}));const d=within(await screen.findByRole('dialog',{name:'Record money received'}));await userEvent.clear(d.getByLabelText(/Amount/));await userEvent.type(d.getByLabelText(/Amount/),'250');await userEvent.selectOptions(d.getByLabelText('Into'),ACCOUNTS.cash.id);await userEvent.type(d.getByLabelText('Narration (optional)'),'Fictional receipt intent');return d;}
it('recovers an interrupted receipt through the exact request without another write',async()=>{
 lookup={voucherId,kind:'payment',status:'draft'};mount();const d=await receipt();await userEvent.click(d.getByRole('button',{name:'Create receipt'}));
 const link=await d.findByRole('link',{name:'Open voucher'});expect(link.getAttribute('href')).toBe('/vouchers/'+voucherId);expect(sent).toHaveLength(1);expect(d.queryByRole('alert')).toBeNull();
 expect(sent[0]).toMatchObject({expectedOperatorId:owner.id,amountPaise:25000});expect(sent[0]!.requestId).toMatch(/^[\da-f-]{36}$/i);
 expect(checks[0]!.pathname).toBe(`/api/bookings/${b.id}/money-requests/${sent[0]!.requestId}`);expect(checks[0]!.searchParams.get('expectedOperatorId')).toBe(owner.id);
});
it('freezes receipt intent and retries only deliberately after a confirmed absence',async()=>{
 mount();const d=await receipt();await userEvent.click(d.getByRole('button',{name:'Create receipt'}));await d.findByRole('button',{name:'Retry receipt request'});
 expect(d.getByLabelText(/Amount/).matches(':disabled')).toBe(true);expect(d.getByLabelText('Narration (optional)')).toHaveProperty('value','Fictional receipt intent');expect(sent).toHaveLength(1);
 server.use(http.post('/api/bookings/:id/receipts',async({request})=>{sent.push(await request.json() as Record<string,unknown>);return HttpResponse.json({voucherId,replayed:true});}));
 await userEvent.click(d.getByRole('button',{name:'Retry receipt request'}));await d.findByRole('link',{name:'Open voucher'});expect(sent[1]).toEqual(sent[0]);
});
it('keeps adjustment recovery available after closing when its ordinary action disappears',async()=>{
 const {qc}=mount();await screen.findByRole('button',{name:'Record receipt'});await userEvent.click(screen.getAllByRole('button',{name:'More'}).find(button=>button.getAttribute('aria-haspopup')==='menu')!);await userEvent.click(await screen.findByRole('menuitem',{name:'Adjust advance against demands'}));
 let d=within(await screen.findByRole('dialog',{name:'Adjust the advance'}));await userEvent.click(d.getByRole('button',{name:'Create journal'}));await d.findByRole('button',{name:'Retry adjustment request'});
 await userEvent.click(d.getAllByRole('button',{name:'Cancel'})[0]!);b={...b,money:{...b.money,advanceHeldPaise:0,outstandingPaise:0}};await act(async()=>{qc.setQueryData(['sales','booking',b.id],b);await qc.invalidateQueries({queryKey:['sales']});});
 await userEvent.click(await screen.findByRole('button',{name:'Check advance adjustment request'}));d=within(await screen.findByRole('dialog',{name:'Adjust the advance'}));
 expect(d.queryByRole('button',{name:'Retry adjustment request'})).toBeNull();lookup={voucherId,kind:'advance_adjustment',status:'posted'};
 await userEvent.click(await d.findByRole('button',{name:'Check saved request'}));await d.findByRole('link',{name:'Open voucher'});expect(sent).toHaveLength(1);
});
it('restores receipt recovery after reload on a cancelled booking without offering creation',async()=>{
 const key=crypto.randomUUID();sessionStorage.setItem(`aghora.booking-money.${owner.id}.${b.id}.receipt`,key);b.stage='cancelled';lookup={voucherId,kind:'token',status:'cancelled'};
 mount();await userEvent.click(await screen.findByRole('button',{name:'Check receipt request'}));const d=within(await screen.findByRole('dialog'));
 await d.findByRole('link',{name:'Open voucher'});expect(d.queryByRole('button',{name:'Create receipt'})).toBeNull();expect(sent).toHaveLength(0);expect(checks[0]!.pathname).toContain(key);
});
it('blocks stale cached actor creation and retains its opaque reference',async()=>{
 const {qc}=mount();const d=await receipt();actor=user('owner');setTokens({accessToken:'fictional-other-money',refreshToken:'fictional-other-refresh'});
 await userEvent.click(d.getByRole('button',{name:'Create receipt'}));await waitFor(()=>expect(qc.isMutating()).toBe(0));expect(sent).toHaveLength(0);await d.findByText('You signed in as someone else');expect(d.queryByLabelText('Narration (optional)')).toBeNull();
 // Pass 7, 2.9: the other-login sentence is said once, in the body, not again in a banner.
 expect(document.body.textContent!.split(RECOVERY.otherLogin('booking payment')).length-1).toBe(1);expectEachMessageOnce(document.body);
 const refs=Array.from({length:sessionStorage.length},(_,i)=>sessionStorage.getItem(sessionStorage.key(i)!)!);expect(refs).toHaveLength(1);expect(refs[0]).toMatch(/^[\da-f-]{36}$/i);
});
it('does not disclose a delayed recovery result after an account change',async()=>{
 let release!:()=>void,requested=false;const held=new Promise<void>(resolve=>{release=resolve;});server.use(http.get('/api/bookings/:id/money-requests/:requestId',async()=>{requested=true;await held;return HttpResponse.json({voucherId,kind:'payment',status:'draft'});}));
 const {qc}=mount();const d=await receipt();await userEvent.click(d.getByRole('button',{name:'Create receipt'}));await waitFor(()=>expect(requested).toBe(true));actor=user('owner');await act(async()=>{qc.setQueryData(['me'],actor);});
 await act(async()=>{release();await held;});await waitFor(()=>expect(qc.isMutating()).toBe(0));expect(d.queryByRole('link',{name:'Open voucher'})).toBeNull();expect(sent).toHaveLength(1);
});
it('keeps entered receipt through a transient background booking failure and makes no automatic write',async()=>{
 const {qc}=mount();const d=await receipt();readStatus=503;await act(async()=>{await qc.refetchQueries({queryKey:['sales']});});
 expect(d.getByLabelText('Narration (optional)')).toHaveProperty('value','Fictional receipt intent');expect(screen.queryByRole('dialog')).not.toBeNull();expect(sent).toHaveLength(0);
 readStatus=200;await userEvent.click(await d.findByRole('button',{name:'Check booking'}));await waitFor(()=>expect(d.getByRole('button',{name:'Create receipt'})).toHaveProperty('disabled',false));expect(sent).toHaveLength(0);
});
it('creates an ordinary receipt once and stores no financial fields in its recovery reference',async()=>{
 server.use(http.post('/api/bookings/:id/receipts',async({request})=>{sent.push(await request.json() as Record<string,unknown>);return HttpResponse.json({voucherId},{status:201});}));
 mount();const d=await receipt();await userEvent.click(d.getByRole('button',{name:'Create receipt'}));await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
 expect(sent).toHaveLength(1);expect(sent[0]).toMatchObject({kind:'payment',amountPaise:25000,narration:'Fictional receipt intent',expectedOperatorId:owner.id});expect(sessionStorage.length).toBe(0);
});
it('creates an ordinary advance journal with no receipt-only fields',async()=>{
 server.use(http.post('/api/bookings/:id/adjust-advance',async({request})=>{sent.push(await request.json() as Record<string,unknown>);return HttpResponse.json({voucherId},{status:201});}));
 mount();await screen.findByRole('button',{name:'Record receipt'});await userEvent.click(screen.getAllByRole('button',{name:'More'}).find(button=>button.getAttribute('aria-haspopup')==='menu')!);await userEvent.click(await screen.findByRole('menuitem',{name:'Adjust advance against demands'}));
 const d=within(await screen.findByRole('dialog',{name:'Adjust the advance'}));await userEvent.click(d.getByRole('button',{name:'Create journal'}));await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
 expect(sent).toHaveLength(1);expect(sent[0]).toMatchObject({amountPaise:50000,expectedOperatorId:owner.id});for(const field of ['kind','cashBankAccountId','narration'])expect(sent[0]).not.toHaveProperty(field);
});
it('restores an absent receipt reference after reload and requires re-entry and explicit retry using that same reference',async()=>{
 const key=crypto.randomUUID();sessionStorage.setItem(`aghora.booking-money.${owner.id}.${b.id}.receipt`,key);
 mount();await userEvent.click(await screen.findByRole('button',{name:'Check receipt request'}));const d=within(await screen.findByRole('dialog'));
 await d.findByRole('button',{name:'Retry receipt request'});expect(sent).toHaveLength(0);
 await userEvent.clear(d.getByLabelText(/Amount/));await userEvent.type(d.getByLabelText(/Amount/),'300');await userEvent.selectOptions(d.getByLabelText('Into'),ACCOUNTS.cash.id);
 server.use(http.post('/api/bookings/:id/receipts',async({request})=>{sent.push(await request.json() as Record<string,unknown>);return HttpResponse.json({voucherId},{status:201});}));
 await userEvent.click(d.getByRole('button',{name:'Retry receipt request'}));await d.findByRole('link',{name:'Open voucher'});
 expect(sent).toHaveLength(1);expect(sent[0]).toMatchObject({requestId:key,amountPaise:30000});
});
it('keeps the same request in memory when storage is denied and recovers it after closing the dialog',async()=>{
 mount();let d=await receipt();vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw new Error('Fictional denied storage');});
 await userEvent.click(d.getByRole('button',{name:'Create receipt'}));await d.findByRole('button',{name:'Retry receipt request'});const key=String(sent[0]!.requestId);
 expect(d.getByText(/could not store the recovery reference/)).toBeTruthy();await userEvent.click(d.getByRole('button',{name:'Cancel'}));
 await userEvent.click(await screen.findByRole('button',{name:'Check receipt request'}));d=within(await screen.findByRole('dialog'));
 await d.findByRole('button',{name:'Retry receipt request'});expect(checks.at(-1)!.pathname).toContain(key);expect(sent).toHaveLength(1);
});
it('retains editable input after a definitive receipt validation refusal',async()=>{
 server.use(http.post('/api/bookings/:id/receipts',async({request})=>{sent.push(await request.json() as Record<string,unknown>);return HttpResponse.json({code:'BAD_DATE',message:'Review the receipt date.'},{status:422});}));
 mount();const d=await receipt();await userEvent.click(d.getByRole('button',{name:'Create receipt'}));await d.findByText('Review the receipt date.');
 expect(d.getByLabelText(/Amount/).matches(':disabled')).toBe(false);expect(d.getByLabelText('Narration (optional)')).toHaveProperty('value','Fictional receipt intent');expect(sessionStorage.length).toBe(0);expect(checks).toHaveLength(0);
});
it('holds a request on operator mismatch without clearing its reference or trying a write again',async()=>{
 server.use(http.post('/api/bookings/:id/receipts',async({request})=>{sent.push(await request.json() as Record<string,unknown>);return HttpResponse.json({code:'BOOKING_MONEY_OPERATOR_CHANGED',message:'Return to the original account.'},{status:409});}));
 mount();const d=await receipt();await userEvent.click(d.getByRole('button',{name:'Create receipt'}));await d.findByText('You signed in as someone else');
 expect(sessionStorage.getItem(`aghora.booking-money.${owner.id}.${b.id}.receipt`)).toBe(sent[0]!.requestId);expect(d.queryByLabelText('Narration (optional)')).toBeNull();expect(sent).toHaveLength(1);expect(checks).toHaveLength(0);
});
it('keeps a late successful receipt unresolved when the token silently changed during its POST',async()=>{
 let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});server.use(http.post('/api/bookings/:id/receipts',async({request})=>{sent.push(await request.json() as Record<string,unknown>);await held;return HttpResponse.json({voucherId},{status:201});}));
 const {qc}=mount();const d=await receipt();await userEvent.click(d.getByRole('button',{name:'Create receipt'}));await waitFor(()=>expect(sent).toHaveLength(1));
 actor=user('owner');setTokens({accessToken:'fictional-late-money',refreshToken:'fictional-late-money-refresh'});await act(async()=>{release();await held;});await waitFor(()=>expect(qc.isMutating()).toBe(0));
 expect(screen.queryByRole('dialog')).not.toBeNull();expect(d.queryByRole('link',{name:'Open voucher'})).toBeNull();expect(sessionStorage.getItem(`aghora.booking-money.${owner.id}.${b.id}.receipt`)).toBe(sent[0]!.requestId);expect(sent).toHaveLength(1);
});
it('requires an explicit saved-request check when the original account regains permission',async()=>{
 const {qc}=mount();const d=await receipt();await userEvent.click(d.getByRole('button',{name:'Create receipt'}));await d.findByRole('button',{name:'Retry receipt request'});
 await act(async()=>{qc.setQueryData(['me'],{...owner,role:'manager'});});await waitFor(()=>expect(d.queryByLabelText('Narration (optional)')).toBeNull());
 await act(async()=>{qc.setQueryData(['me'],owner);});expect(d.queryByLabelText('Narration (optional)')).toBeNull();const before=checks.length;
 await userEvent.click(d.getByRole('button',{name:'Check saved request'}));await d.findByRole('button',{name:'Retry receipt request'});expect(checks).toHaveLength(before+1);expect(sent).toHaveLength(1);expect(d.getByLabelText('Narration (optional)')).toHaveProperty('value','Fictional receipt intent');
});
it('does not accept a saved request belonging to the other booking money operation',async()=>{
 lookup={voucherId,kind:'advance_adjustment',status:'draft'};mount();const d=await receipt();await userEvent.click(d.getByRole('button',{name:'Create receipt'}));
 await d.findByText(/unexpected answer about this booking payment/);expect(d.queryByRole('link',{name:'Open voucher'})).toBeNull();expect(d.queryByRole('button',{name:'Retry receipt request'})).toBeNull();expect(sent).toHaveLength(1);
});

it('removes cached buyer and booking amounts when a preflight discovers loss of office access', async () => {
  const { qc } = mount();
  const d = await receipt();
  actor = { ...owner, role: 'supervisor' };
  await userEvent.click(d.getByRole('button', { name: 'Create receipt' }));
  await waitFor(() => expect(qc.getQueryData(['me'])).toMatchObject({ role: 'supervisor' }));
  await waitFor(() => expect(screen.queryAllByText(/Fictional buyer/)).toHaveLength(0));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByText(/Plinth/)).toBeNull();
  expect(qc.getQueryData(['sales', 'booking', b.id])).toBeUndefined();
  expect(sent).toHaveLength(0);
  expect(checks).toHaveLength(0);
});

// Pass 7, 2.6: TDS the client deducted is sent with the gross amount and its section.
it('sends the TDS the client deducted with its section',async()=>{
 lookup={voucherId,kind:'payment',status:'draft'};mount();const d=await receipt();
 await userEvent.type(d.getByLabelText('TDS deducted by the client'),'2.50');
 expect(d.getByRole('button',{name:'Create receipt'})).toHaveProperty('disabled',true);
 await userEvent.selectOptions(d.getByLabelText('TDS section'),'194-IA');
 expect(d.getByText('Bank gets ₹247.50; ₹2.50 goes to TDS receivable. The client is credited ₹250.00.')).toBeTruthy();
 await userEvent.click(d.getByRole('button',{name:'Create receipt'}));
 await d.findByRole('link',{name:'Open voucher'});
 expect(sent[0]).toMatchObject({amountPaise:25000,tdsPaise:250,tdsSection:'194-IA'});
});
