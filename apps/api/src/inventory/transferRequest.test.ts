import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { journalEntries, numberSeries } from '../db/schema/accounting.js';
import { auditLog } from '../db/schema/documents.js';
import { stockTransfers } from '../db/schema/inventory.js';
import { projects } from '../db/schema/masters.js';
import { items, stockMovements } from '../db/schema/procurement.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
let w: BillWorld, itemId: string;
const read=(r:{statusCode:number;body:string;json():any},status=200)=>{expect(r.statusCode,r.body).toBe(status);return r.json();};
const go=(actor:Signed,method:'GET'|'POST'|'PATCH'|'PUT',url:string,body?:unknown)=>call(w.app,actor,method,url,body);
const payload=(extra:Record<string,unknown>={})=>({fromProjectId:w.projectId,toProjectId:w.otherProjectId,transferDate:todayIst(),vehicleNo:'MP04 TEST',note:'Fictional sealed material',lines:[{itemId,qty:'3.125'}],...extra});
const create=(key:string,body=payload(),actor=w.supervisor,expectedOperatorId=actor.id)=>go(actor,'POST','/api/stock-transfers',{...body,requestId:key,expectedOperatorId});
const lookup=(key:string,actor=w.supervisor,expectedOperatorId=actor.id)=>go(actor,'GET',`/api/stock-transfers/requests/${key}?expectedOperatorId=${expectedOperatorId}`);
const step=(saved:{id:string;updatedAt:string},action:string,actor=action==='submit'||action==='discard'?w.supervisor:w.manager,extra:object={})=>go(actor,'POST',`/api/stock-transfers/${saved.id}/${action}`,{...(action==='submit'?{expectedUpdatedAt:saved.updatedAt,expectedOperatorId:actor.id}:{}),...extra});
const count=async()=>Number((await w.db.execute<{n:number}>(sql`select count(*)::int as n from stock_transfers`)).rows[0]!.n);
const audits=(id:string)=>w.db.select().from(auditLog).where(eq(auditLog.entityId,id));
beforeAll(async()=>{w=await billWorld();itemId=read(await go(w.accountant,'POST','/api/items',{code:'TRANSFER-REQ',name:'Fictional transfer cement',category:'material',uom:'bag',gstBps:0}),201).id;
 await w.db.insert(stockMovements).values({projectId:w.projectId,itemId,date:todayIst(),type:'GRN_IN',qty:'100',unitCostPaise:10000,valuePaise:1000000,sourceType:'fictional-test',createdBy:w.owner.id});
},60000);afterAll(async()=>{await w?.ctx.close();});
it('rejects changed operator before creating or looking up a transfer',async()=>{
 const before=await count(),key=randomUUID();expect(read(await create(key,payload(),w.manager,w.supervisor.id),409).code).toBe('TRANSFER_OPERATOR_CHANGED');expect(read(await lookup(key,w.manager,w.supervisor.id),409).code).toBe('TRANSFER_OPERATOR_CHANGED');expect(await count()).toBe(before);
});
it('recovers one committed creation and exact replay without duplicate lines or audit',async()=>{
 const key=randomUUID(),first=read(await create(key),201),before=await audits(first.id),n=await count();
 expect(first).toMatchObject({requestId:key,createdBy:w.supervisor.id,status:'draft'});expect(first).not.toHaveProperty('replayed');
 expect(read(await lookup(key))).toMatchObject({id:first.id,requestId:key,createdBy:w.supervisor.id,updatedAt:first.updatedAt});
 expect(read(await create(key),201)).toMatchObject({id:first.id,requestId:key,replayed:true});expect(await count()).toBe(n);expect(await audits(first.id)).toEqual(before);
 expect(first).not.toHaveProperty('requestFingerprint');expect(read(await go(w.supervisor,'GET','/api/stock-transfers/'+first.id))).not.toHaveProperty('requestId');
});
it('canonicalizes decimal, UUID case, vehicle and note without changing the immutable intent',async()=>{
 const key=randomUUID(),first=read(await create(key,payload({vehicleNo:' mp04 test ',note:'  Fictional sealed material  ',lines:[{itemId,qty:'0003.125'}]})),201);
 expect(read(await create(key.toUpperCase(),payload({fromProjectId:w.projectId.toUpperCase(),toProjectId:w.otherProjectId.toUpperCase(),lines:[{itemId:itemId.toUpperCase(),qty:'3.125'}]}),w.supervisor,w.supervisor.id.toUpperCase()),201)).toMatchObject({id:first.id,replayed:true});
});
it.each(['source','destination','date','quantity','vehicle','note'])('refuses altered original %s with no additional transfer',async field=>{
 const key=randomUUID(),body=payload(),first=read(await create(key,body,w.manager),201),n=await count(),before=await audits(first.id);
 const changed=field==='source'?payload({fromProjectId:w.otherProjectId,toProjectId:w.projectId}):field==='destination'?payload({fromProjectId:w.otherProjectId,toProjectId:w.projectId}):field==='date'?payload({transferDate:'2026-01-01'}):field==='quantity'?payload({lines:[{itemId,qty:'4'}]}):field==='vehicle'?payload({vehicleNo:'MP04 OTHER'}):payload({note:'Fictional changed note'});
 expect(read(await create(key,changed,w.manager),409).code).toBe('TRANSFER_REQUEST_CHANGED');expect(await count()).toBe(n);expect(await audits(first.id)).toEqual(before);
});
it.each(['edited','submitted','posted','cancelled'])('replays the current %s record without replacing later contents or status',async state=>{
 const key=randomUUID(),body=payload();let current=read(await create(key,body),201);
 current=read(await go(w.supervisor,'PATCH','/api/stock-transfers/'+current.id,{note:'Fictional reviewed note',lines:[{itemId,qty:'2'}]}));
 if(state==='submitted'||state==='posted')current=read(await step(current,'submit'));
 if(state==='posted')current=read(await step(current,'approve'));
 if(state==='cancelled')current=read(await step(current,'discard'));
 const before=await audits(current.id);for(const saved of [read(await lookup(key)),read(await create(key,body),201)])expect(saved).toMatchObject({id:current.id,status:current.status,updatedAt:current.updatedAt,note:'Fictional reviewed note',lines:[{qty:'2.000'}]});expect(await audits(current.id)).toEqual(before);
});
it('performs exact replay before mutable project or item availability checks',async()=>{
 const key=randomUUID(),first=read(await create(key),201);
 try{await w.db.update(projects).set({status:'closed'}).where(eq(projects.id,w.projectId));await w.db.update(items).set({active:false}).where(eq(items.id,itemId));
 expect(read(await create(key),201)).toMatchObject({id:first.id,replayed:true});expect(read(await lookup(key))).toMatchObject({id:first.id});
 }finally{await w.db.update(projects).set({status:'active'}).where(eq(projects.id,w.projectId));await w.db.update(items).set({active:true}).where(eq(items.id,itemId));}
});
it('scopes nonce to creator and hides missing or inaccessible current transfers',async()=>{
 const key=randomUUID(),first=read(await create(key),201);expect(read(await lookup(key,w.manager),404).code).toBe('TRANSFER_REQUEST_NOT_FOUND');expect(read(await lookup(randomUUID()),404).code).toBe('TRANSFER_REQUEST_NOT_FOUND');
 const other=read(await create(key,payload(),w.manager),201);expect(other.id).not.toBe(first.id);
 try{read(await go(w.owner,'PUT',`/api/users/${w.supervisor.id}/projects`,{projectIds:[]}));expect(read(await lookup(key),404).code).toBe('TRANSFER_REQUEST_NOT_FOUND');expect(read(await create(key),404).code).toBe('TRANSFER_REQUEST_NOT_FOUND');}
 finally{read(await go(w.owner,'PUT',`/api/users/${w.supervisor.id}/projects`,{projectIds:[w.projectId]}));}
});
it('serializes concurrent first creates and lookups to the same original identity',async()=>{
 const key=randomUUID(),before=await count(),results=await Promise.all(Array.from({length:3},()=>create(key)));
 const copies=results.map(r=>read(r,201));expect(new Set(copies.map(r=>r.id)).size).toBe(1);expect(copies.filter(r=>r.replayed)).toHaveLength(2);expect(await count()).toBe(before+1);expect(await audits(copies[0].id)).toHaveLength(1);
});
it('keeps legacy create and workflow compatible and rejects unpaired request metadata',async()=>{
 const first=read(await go(w.supervisor,'POST','/api/stock-transfers',payload()),201);expect(first).not.toHaveProperty('requestId');read(await go(w.supervisor,'POST',`/api/stock-transfers/${first.id}/submit`,{}));
 expect((await go(w.supervisor,'POST','/api/stock-transfers',{...payload(),requestId:randomUUID()})).statusCode).toBe(400);expect((await go(w.supervisor,'POST','/api/stock-transfers',{...payload(),expectedOperatorId:w.supervisor.id})).statusCode).toBe(400);
 expect((await go(w.supervisor,'PATCH','/api/stock-transfers/'+first.id,{requestId:randomUUID()})).statusCode).toBe(400);
});
it('refuses stale conditional submission without status, numbering or audit changes',async()=>{
 const first=read(await create(randomUUID()),201);const changed=read(await go(w.supervisor,'PATCH','/api/stock-transfers/'+first.id,{note:'Fictional changed draft'}));expect(changed.updatedAt).not.toBe(first.updatedAt);
 const before=await audits(first.id),series=await w.db.select().from(numberSeries);
 expect(read(await step(first,'submit'),409).code).toBe('TRANSFER_CHANGED');expect(await audits(first.id)).toEqual(before);expect(await w.db.select().from(numberSeries)).toEqual(series);
 expect(read(await go(w.supervisor,'GET','/api/stock-transfers/'+first.id))).toMatchObject({status:'draft',docNo:null,note:'Fictional changed draft'});
 read(await step(changed,'submit'));expect(read(await step(changed,'submit'),409).code).toBe('INVALID_TRANSITION');
});
it('rejects conditional submit under another operator and posts a recovered transfer exactly once',async()=>{
 const key=randomUUID(),first=read(await create(key),201);
 expect(read(await step(first,'submit',w.manager,{expectedOperatorId:w.supervisor.id}),409).code).toBe('TRANSFER_OPERATOR_CHANGED');
 const recovered=read(await lookup(key)),submitted=read(await step(recovered,'submit')),posted=read(await step(submitted,'approve'));
 expect((await step(posted,'approve')).statusCode).toBe(409);expect(read(await create(key),201)).toMatchObject({id:first.id,status:'posted',replayed:true});
 const movements=await w.db.select().from(stockMovements).where(and(eq(stockMovements.sourceType,'stock_transfer'),eq(stockMovements.sourceId,first.id)));expect(movements).toHaveLength(2);expect(movements.map(m=>m.type).sort()).toEqual(['TRANSFER_IN','TRANSFER_OUT']);expect(movements.reduce((n,m)=>n+m.valuePaise,0)).toBe(0);
 expect(await w.db.select().from(journalEntries).where(and(eq(journalEntries.sourceType,'stock_transfer'),eq(journalEntries.sourceId,first.id)))).toHaveLength(1);
 expect(await w.db.select().from(stockTransfers).where(eq(stockTransfers.id,first.id))).toHaveLength(1);
});
it('requires access to the original sending site before a creator can retarget a saved draft',async()=>{
 const first=read(await create(randomUUID()),201),before=read(await go(w.supervisor,'GET','/api/stock-transfers/'+first.id));
 try{read(await go(w.owner,'PUT',`/api/users/${w.supervisor.id}/projects`,{projectIds:[w.otherProjectId]}));
 read(await go(w.supervisor,'GET','/api/stock-transfers/'+first.id));
 const result=await go(w.supervisor,'PATCH','/api/stock-transfers/'+first.id,{fromProjectId:w.otherProjectId,toProjectId:w.projectId,note:'Fictional retargeted draft'});
 expect(read(result,403).code).toBe('PROJECT_FORBIDDEN');
 expect(read(await go(w.owner,'GET','/api/stock-transfers/'+first.id))).toMatchObject({fromProjectId:before.fromProjectId,toProjectId:before.toProjectId,note:before.note,updatedAt:before.updatedAt});
 }finally{read(await go(w.owner,'PUT',`/api/users/${w.supervisor.id}/projects`,{projectIds:[w.projectId]}));}
 const allowed=read(await go(w.supervisor,'PATCH','/api/stock-transfers/'+first.id,{note:'Fictional source-reviewed draft'}));expect(allowed.note).toBe('Fictional source-reviewed draft');
});
it('rejects an otherwise-authorized stale draft before executing submit business hooks',async()=>{
 const first=read(await create(randomUUID()),201),changed=read(await go(w.supervisor,'PATCH','/api/stock-transfers/'+first.id,{lines:[{itemId,qty:'999'}]}));
 expect(read(await step(first,'submit'),409).code).toBe('TRANSFER_CHANGED');expect(read(await step(changed,'submit'),422).code).toBe('INSUFFICIENT_STOCK');
});
it('advances PATCH revisions monotonically beyond an ahead-of-clock stored timestamp',async()=>{
 const first=read(await create(randomUUID()),201);await w.db.update(stockTransfers).set({updatedAt:new Date('2050-01-01T00:00:00.000Z')}).where(eq(stockTransfers.id,first.id));
 const a=read(await go(w.supervisor,'PATCH','/api/stock-transfers/'+first.id,{note:'Fictional first edit'})),b=read(await go(w.supervisor,'PATCH','/api/stock-transfers/'+first.id,{note:'Fictional second edit'}));
 expect(Date.parse(a.updatedAt)).toBeGreaterThan(Date.parse('2050-01-01T00:00:00.000Z'));expect(Date.parse(b.updatedAt)).toBeGreaterThan(Date.parse(a.updatedAt));
});
it.each(['create','lookup','replay'])('rechecks assignment after a queued %s obtains the original request lock',async operation=>{
 const key=randomUUID();if(operation!=='create')read(await create(key),201);
 let release!:()=>void,entered!:()=>void;const acquired=new Promise<void>(r=>{entered=r;}),untilRelease=new Promise<void>(r=>{release=r;});
 const holding=w.db.transaction(async tx=>{await tx.execute(sql`select pg_advisory_xact_lock(hashtext('transfer_create_request'),hashtext(${w.supervisor.id+':'+key}))`);entered();await untilRelease;});await acquired;
 const pending=operation==='lookup'?lookup(key):create(key);
 try{const deadline=Date.now()+5000;let waiting=false;while(Date.now()<deadline){const r=await w.db.execute<{waiting:boolean}>(sql`select exists(select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and query like '%transfer_create_request%') as waiting`);if(r.rows[0]!.waiting){waiting=true;break;}await new Promise(r=>setTimeout(r,10));}expect(waiting).toBe(true);
 read(await go(w.owner,'PUT',`/api/users/${w.supervisor.id}/projects`,{projectIds:[]}));
 }finally{release();await holding;}
 try{const r=await pending;expect(r.statusCode,r.body).toBe(operation==='create'?403:404);}finally{read(await go(w.owner,'PUT',`/api/users/${w.supervisor.id}/projects`,{projectIds:[w.projectId]}));}
});
// Code check 14 Dec, M-7: submit compared revisions as strings, so the same instant written
// with an offset was refused as a change.
it('accepts the saved revision written with a time zone offset and still refuses an older one',async()=>{
 const saved=read(await create(randomUUID()),201);
 const ist=new Date(Date.parse(saved.updatedAt)+330*60000).toISOString().replace('Z','+05:30');
 expect(Date.parse(ist)).toBe(Date.parse(saved.updatedAt));
 const older=new Date(Date.parse(saved.updatedAt)-1).toISOString();
 expect(read(await go(w.supervisor,'POST',`/api/stock-transfers/${saved.id}/submit`,{expectedUpdatedAt:older,expectedOperatorId:w.supervisor.id}),409).code).toBe('TRANSFER_CHANGED');
 expect(read(await go(w.supervisor,'POST',`/api/stock-transfers/${saved.id}/submit`,{expectedUpdatedAt:ist,expectedOperatorId:w.supervisor.id})).status).toBe('submitted');
});
