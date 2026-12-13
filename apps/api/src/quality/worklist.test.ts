import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { auditLog } from '../db/schema/documents.js';
import { userProjects } from '../db/schema/identity.js';
import { qaTemplates, qaInspections, qaInspectionItems, snags, handovers, dlpTickets, rectifications } from '../db/schema/quality.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
let w: BillWorld, template: typeof qaTemplates.$inferSelect;
const path='/api/quality/worklist', today=todayIst();
const day=(offset:number)=>new Date(Date.parse(today+'T00:00:00Z')+offset*86400000).toISOString().slice(0,10);
beforeAll(async()=>{w=await billWorld();[template]=await w.db.select().from(qaTemplates).limit(1) as [typeof qaTemplates.$inferSelect];},60000);
afterAll(async()=>{await w?.ctx.close();});
beforeEach(async()=>{await w.db.delete(rectifications);await w.db.delete(dlpTickets);await w.db.delete(snags);await w.db.delete(handovers);await w.db.delete(qaInspectionItems);await w.db.delete(qaInspections);});
async function get(who:Signed=w.owner){const r=await call(w.app,who,'GET',path);expect(r.statusCode,r.body).toBe(200);expect(r.headers['cache-control']).toBe('no-store');return r.json();}
async function inspection(status:'draft'|'submitted'|'posted'|'cancelled',result:'pass'|'fail'='fail',projectId=w.projectId,inspectionDate=day(-200)){
 const [r]=await w.db.insert(qaInspections).values({projectId,templateId:template.id,templateName:'Fictional checklist',stage:template.stage,inspectionDate,location:'Fictional roof',status,result,docNo:status==='draft'?null:'FIC-QA-'+randomUUID(),createdBy:w.supervisor.id}).returning();return r!;
}
async function snag(status:'open'|'fixed'|'closed'='open',dueDate:string|null=null,projectId=w.projectId,severity:'major'|'critical'='major'){
 const [r]=await w.db.insert(snags).values({projectId,docNo:'FIC-SNG-'+randomUUID(),unit:'Fictional unit',unitKey:randomUUID(),location:'Fictional wall',description:'Fictional snag for worklist',category:'civil',severity,assigneeType:'user',assigneeUserId:w.supervisor.id,status,dueDate,closedAt:status==='closed'?new Date():null,createdBy:w.supervisor.id}).returning();return r!;
}
async function handover(status:'draft'|'submitted'|'posted'|'cancelled'='posted',projectId=w.projectId){
 const unit=randomUUID();const [r]=await w.db.insert(handovers).values({projectId,unit,unitKey:unit,handoverDate:day(-30),receivedBy:'Fictional resident',dlpMonths:12,dlpEndsOn:day(300),checklist:[],status,docNo:status==='posted'?'FIC-HO-'+randomUUID():null,createdBy:w.manager.id}).returning();return r!;
}
async function ticket(status:'open'|'fixed'|'closed'='open',dueDate=day(-1),projectId=w.projectId){const h=await handover('posted',projectId);const [r]=await w.db.insert(dlpTickets).values({projectId,handoverId:h.id,docNo:'FIC-DLP-'+randomUUID(),reportedOn:day(-3),reportedBy:'Fictional resident',description:'Fictional client defect',category:'civil',severity:'critical',status,dueDate,closedAt:status==='closed'?new Date():null,createdBy:w.manager.id}).returning();return r!;}
async function fix(subjectType:'snag'|'dlp_ticket',subjectId:string,status:'draft'|'submitted'|'posted'|'cancelled'='submitted',projectId=w.projectId){const [r]=await w.db.insert(rectifications).values({subjectType,subjectId,projectId,note:'Fictional repair',status,createdBy:w.supervisor.id}).returning();return r!;}
it('includes all current sources, historical unresolved failures, due today and undated work without including completed or cancelled records',async()=>{
 const old=await inspection('posted'),submitted=await inspection('submitted','pass');await inspection('draft');await inspection('cancelled');await inspection('posted','pass');
 const resolved=await inspection('posted');await w.db.update(qaInspections).set({resolvedBy:submitted.id}).where(eq(qaInspections.id,resolved.id));
 await w.db.insert(qaInspectionItems).values([{inspectionId:old.id,lineNo:1,text:'Fictional critical failure',critical:true,result:'fail'},{inspectionId:submitted.id,lineNo:1,text:'Fictional critical passing check',critical:true,result:'pass'}]);
 const dueToday=await snag('open',today),undated=await snag('open',null),fixed=await snag('fixed',day(-1),w.projectId,'critical'),repair=await fix('snag',fixed.id);await snag('closed',day(-2));
 const t=await ticket('fixed'),tf=await fix('dlp_ticket',t.id);await ticket('closed');const ho=await handover('submitted');await handover('draft');await handover('cancelled');
 const r=await get();expect(r.asOf).toBe(today);expect(r.items).toHaveLength(7);expect(r.items).toEqual(expect.arrayContaining([
 expect.objectContaining({id:old.id,kind:'inspection',state:'open',dueDate:null,critical:true,fixId:null}),
 expect.objectContaining({id:submitted.id,kind:'inspection',state:'review',critical:false}),
 expect.objectContaining({id:dueToday.id,kind:'snag',state:'open',dueDate:today}),
 expect.objectContaining({id:undated.id,kind:'snag',dueDate:null}),
 expect.objectContaining({id:fixed.id,kind:'snag',state:'review',fixId:repair.id,critical:true}),
 expect.objectContaining({id:t.id,kind:'ticket',state:'review',fixId:tf.id,dueDate:day(-1)}),
 expect.objectContaining({id:ho.id,kind:'handover',state:'review',dueDate:null,critical:false})]));expect(r.items.every((x:{title:string})=>x.title.length>0)).toBe(true);
});
it('links only the live fix once per source, retaining reopened work and excluding historical repairs',async()=>{
 const s=await snag();await fix('snag',s.id,'cancelled');await fix('snag',s.id,'posted');const current=await fix('snag',s.id,'draft');const t=await ticket();
 const r=await get();expect(r.items.filter((x:{id:string})=>x.id===s.id)).toEqual([expect.objectContaining({kind:'snag',state:'open',fixId:current.id})]);expect(r.items.find((x:{id:string})=>x.id===t.id)).toMatchObject({kind:'ticket',state:'open',fixId:null});
});
it('scopes every item and project to current supervisor assignments without exposing an inaccessible fix or widening the existing summary',async()=>{
 const local=await snag(),foreign=await snag('fixed',today,w.otherProjectId);await fix('snag',foreign.id,'submitted',w.otherProjectId);await inspection('submitted','fail',w.otherProjectId);await ticket('open',today,w.otherProjectId);await handover('submitted',w.otherProjectId);
 const r=await get(w.supervisor);expect(r.projects.map((p:{id:string})=>p.id)).toEqual([w.projectId]);expect(r.items.map((i:{id:string})=>i.id)).toEqual([local.id]);expect((await call(w.app,w.supervisor,'GET','/api/quality/summary')).statusCode).toBe(403);
 await w.db.delete(userProjects).where(eq(userProjects.userId,w.supervisor.id));try{expect(await get(w.supervisor)).toMatchObject({projects:[],items:[]});}finally{await w.db.insert(userProjects).values({userId:w.supervisor.id,projectId:w.projectId});}
});
it.each(['owner','manager','accountant'] as const)('matches existing office read access for %s without granting any workflow action',async role=>{
 const s=await snag('open',today,w.otherProjectId);const r=await get(w[role]);expect(r.items).toContainEqual(expect.objectContaining({id:s.id,projectId:w.otherProjectId}));expect(r.projects.some((p:{id:string})=>p.id===w.otherProjectId)).toBe(true);expect(Object.keys(r).sort()).toEqual(['asOf','items','projects']);
});
it('requires authentication, uses a single consistent read transaction and produces no writes or financial fields',async()=>{
 const s=await snag();const before=await w.db.select().from(auditLog);const spy=vi.spyOn(w.db,'transaction');try{const r=await get();expect(spy).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:'repeatable read',accessMode:'read only'});expect(r.items.find((i:{id:string})=>i.id===s.id)).not.toHaveProperty('amountPaise');}finally{spy.mockRestore();}expect(await w.db.select().from(auditLog)).toEqual(before);expect((await w.app.inject({method:'GET',url:path})).statusCode).toBe(401);
});

it('retains one read point when a defect and its live fix change between source reads',async()=>{
 const {qualityWorklistSnapshot}=await import('./worklist.js');const s=await snag('open',today);
 const snapshot=await w.db.transaction(async tx=>{
  await tx.execute(sql`select id from users where id=${w.owner.id}`);
  await w.db.transaction(async write=>{await write.update(snags).set({status:'fixed',dueDate:day(-1)}).where(eq(snags.id,s.id));await write.insert(rectifications).values({subjectType:'snag',subjectId:s.id,projectId:w.projectId,note:'Fictional concurrently submitted repair',status:'submitted',createdBy:w.supervisor.id});});
  return qualityWorklistSnapshot(tx,w.owner.id,today);
 },{isolationLevel:'repeatable read',accessMode:'read only'});
 expect(snapshot.items).toContainEqual(expect.objectContaining({id:s.id,state:'open',dueDate:today,fixId:null}));
 const current=await get();expect(current.items).toContainEqual(expect.objectContaining({id:s.id,state:'review',dueDate:day(-1),fixId:expect.any(String)}));
});
it('does not link a repair with a mismatched project even to an office viewer',async()=>{
 const s=await snag();await fix('snag',s.id,'submitted',w.otherProjectId);const r=await get();expect(r.items.find((i:{id:string})=>i.id===s.id)).toMatchObject({fixId:null,state:'open'});
});
