import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { attendanceDays } from '../db/schema/site.js';
import { auditLog } from '../db/schema/documents.js';
import { todayIst } from '../approvals/workflow.js';
let w: BillWorld;
beforeAll(async()=>{w=await billWorld();},60000);
afterAll(async()=>{await w?.ctx.close();});
const path=()=>`/api/projects/${w.projectId}/attendance/${todayIst()}/day`;
it('rejects a changed operator before opening or altering an attendance day',async()=>{
 const before=await w.db.select().from(attendanceDays);const audits=await w.db.select().from(auditLog).where(eq(auditLog.entity,'attendance_days'));
 const r=await call(w.app,w.manager,'POST',path(),{expectedOperatorId:w.supervisor.id,lat:23,lng:77});expect(r.statusCode,r.body).toBe(409);expect(r.json().code).toBe('ATTENDANCE_OPERATOR_CHANGED');expect(await w.db.select().from(attendanceDays)).toEqual(before);expect(await w.db.select().from(auditLog).where(eq(auditLog.entity,'attendance_days'))).toEqual(audits);
});
it('accepts matching normalized operator without storing it, and preserves legacy opening',async()=>{
 const r=await call(w.app,w.supervisor,'POST',path(),{expectedOperatorId:w.supervisor.id.toUpperCase(),lat:23,lng:77});expect(r.statusCode,r.body).toBe(200);expect(r.json().day).toMatchObject({projectId:w.projectId,lat:23,lng:77});expect(r.json().day).not.toHaveProperty('expectedOperatorId');const legacy=await call(w.app,w.supervisor,'POST',path(),{});expect(legacy.statusCode,legacy.body).toBe(200);expect(legacy.json().day.id).toBe(r.json().day.id);
});
it('rejects malformed operator and keeps original project and writer guards',async()=>{
 expect((await call(w.app,w.supervisor,'POST',path(),{expectedOperatorId:'invalid'})).statusCode).toBe(400);
 expect((await call(w.app,w.accountant,'POST',path(),{expectedOperatorId:w.accountant.id})).statusCode).toBe(403);
 expect((await call(w.app,w.supervisor,'POST',path().replace(w.projectId,w.otherProjectId),{expectedOperatorId:w.supervisor.id})).statusCode).toBe(403);
});
it.each(['site','role'] as const)('rechecks %s after waiting on the operator before any day update',async change=>{
 const {users,userProjects}=await import('../db/schema/identity.js');const {and,sql}=await import('drizzle-orm');
 const before=await w.db.select().from(attendanceDays);const audits=await w.db.select().from(auditLog).where(eq(auditLog.entity,'attendance_days'));
 let enter!:()=>void,release!:()=>void;const entered=new Promise<void>(r=>{enter=r;}),hold=new Promise<void>(r=>{release=r;});
 const holding=w.db.transaction(async tx=>{await tx.select().from(users).where(eq(users.id,w.supervisor.id)).for('update');enter();await hold;if(change==='site')await tx.delete(userProjects).where(and(eq(userProjects.userId,w.supervisor.id),eq(userProjects.projectId,w.projectId)));else await tx.update(users).set({role:'accountant'}).where(eq(users.id,w.supervisor.id));});await entered;
 const pending=call(w.app,w.supervisor,'POST',path(),{expectedOperatorId:w.supervisor.id,lat:24,lng:78});
 try{let waiting=false;const deadline=Date.now()+5000;while(Date.now()<deadline){const r=await w.db.execute<{waiting:boolean}>(sql`select exists(select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and query like '%users%for share%') as waiting`);if(r.rows[0]?.waiting){waiting=true;break;}await new Promise(r=>setTimeout(r,10));}expect(waiting).toBe(true);}finally{release();await holding;}
 try{const r=await pending;expect(r.statusCode,r.body).toBe(change==='site'?403:409);expect(await w.db.select().from(attendanceDays)).toEqual(before);expect(await w.db.select().from(auditLog).where(eq(auditLog.entity,'attendance_days'))).toEqual(audits);}finally{await w.db.update(users).set({role:'supervisor'}).where(eq(users.id,w.supervisor.id));if(change==='site')await w.db.insert(userProjects).values({userId:w.supervisor.id,projectId:w.projectId});}
});
