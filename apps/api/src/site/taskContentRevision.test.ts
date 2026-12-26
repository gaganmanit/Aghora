import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLog } from '../db/schema/documents.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
let w: BillWorld;
let serial = 0;
beforeAll(async () => { w = await billWorld(); }, 60_000);
afterAll(async () => { await w?.ctx.close(); });
const body = (r: { body: string }) => JSON.parse(r.body);
const state = (t: { name: string; code: string | null; active: boolean }) => ({ name: t.name, code: t.code, active: t.active });
async function task() {
 const r = await call(w.app, w.supervisor, 'POST', `/api/projects/${w.projectId}/tasks`, { name: `Fictional task ${++serial}`, code: `FIC-${serial}` });
 expect(r.statusCode, r.body).toBe(201); return body(r);
}
it.each([{name:'Changed saved name'}, {code:'SAVED-CODE'}, {active:false}])('refuses stale content after %j without overwriting the saved task', async change => {
 const t = await task(), path = `/api/projects/${w.projectId}/tasks/${t.id}`;
 expect((await call(w.app,w.supervisor,'PATCH',path,change)).statusCode).toBe(200);
 const stale = await call(w.app,w.supervisor,'PATCH',path,{name:'Local rename',code:t.code,active:true,expected:state(t)});
 expect(stale.statusCode,stale.body).toBe(409); expect(body(stale).code).toBe('TASK_CHANGED');
 const rows=body(await call(w.app,w.supervisor,'GET',`/api/projects/${w.projectId}/tasks`));
 expect(rows.find((r:{id:string})=>r.id===t.id)).toMatchObject({...state(t),...change});
});
it('accepts the exact reviewed state and preserves legacy partial saves',async()=>{
 const t=await task(),path=`/api/projects/${w.projectId}/tasks/${t.id}`;
 const first=await call(w.app,w.supervisor,'PATCH',path,{name:'Reviewed rename',expected:state(t)});
 expect(first.statusCode,first.body).toBe(200);
 const legacy=await call(w.app,w.supervisor,'PATCH',path,{active:false}); expect(legacy.statusCode,legacy.body).toBe(200);
 expect(body(legacy)).toMatchObject({name:'Reviewed rename',active:false});
});
it('allows only one competing save from the same opening state',async()=>{
 const t=await task(),path=`/api/projects/${w.projectId}/tasks/${t.id}`;
 const replies=await Promise.all(['First local rename','Second local rename'].map(name=>call(w.app,w.supervisor,'PATCH',path,{name,expected:state(t)})));
 expect(replies.map(r=>r.statusCode).sort()).toEqual([200,409]);
});
it('keeps project and writer restrictions ahead of stale content',async()=>{
 const t=await task();
 expect((await call(w.app,w.supervisor,'PATCH',`/api/projects/${w.otherProjectId}/tasks/${t.id}`,{active:false,expected:state(t)})).statusCode).toBe(403);
 expect((await call(w.app,w.accountant,'PATCH',`/api/projects/${w.projectId}/tasks/${t.id}`,{active:false,expected:state(t)})).statusCode).toBe(403);
});


it.each(['POST', 'PATCH'] as const)('rejects a changed operator on %s before task writes or audit changes', async method => {
 const t = await task(), base = `/api/projects/${w.projectId}/tasks`, path = method === 'PATCH' ? base + '/' + t.id : base;
 const audits = () => w.db.select().from(auditLog).where(eq(auditLog.entity, 'project_tasks'));
 const before = await audits();
 const payload = method === 'PATCH'
   ? { name: 'Wrong operator rename', active: false, expected: state(t), expectedOperatorId: w.supervisor.id }
   : { name: 'Wrong operator creation', expectedOperatorId: w.supervisor.id };
 const mismatch = await call(w.app, w.manager, method, path, payload);
 expect(mismatch.statusCode, mismatch.body).toBe(409); expect(body(mismatch).code).toBe('TASK_OPERATOR_CHANGED');
 expect(await audits()).toEqual(before);
 const rows = body(await call(w.app, w.manager, 'GET', base));
 expect(rows.find((row: {id: string}) => row.id === t.id)).toMatchObject(state(t));
 expect(rows.some((row: {name: string}) => row.name === 'Wrong operator creation')).toBe(false);
});
it('accepts matching normalized operators without retaining the guard in task rows or audit payloads', async () => {
 const path = `/api/projects/${w.projectId}/tasks`;
 const created = await call(w.app, w.supervisor, 'POST', path, { name: 'Bound fictional task ' + ++serial, expectedOperatorId: w.supervisor.id.toUpperCase() });
 expect(created.statusCode, created.body).toBe(201); const t = body(created);
 expect(t).not.toHaveProperty('expectedOperatorId');
 const patched = await call(w.app, w.supervisor, 'PATCH', path + '/' + t.id, { code: 'BOUND', expected: state(t), expectedOperatorId: w.supervisor.id });
 expect(patched.statusCode, patched.body).toBe(200); expect(body(patched)).not.toHaveProperty('expectedOperatorId');
 const audits = await w.db.select().from(auditLog).where(eq(auditLog.entityId, t.id));
 expect(audits).toHaveLength(2);
 for (const audit of audits) { if (audit.before) expect(audit.before).not.toHaveProperty('expectedOperatorId'); if (audit.after) expect(audit.after).not.toHaveProperty('expectedOperatorId'); }
 const malformed = await call(w.app, w.supervisor, 'PATCH', path + '/' + t.id, { name: 'Invalid guard', expectedOperatorId: 'not-a-uuid' });
 expect(malformed.statusCode).toBe(400);
 expect(await w.db.select().from(auditLog).where(eq(auditLog.entityId, t.id))).toEqual(audits);
});
