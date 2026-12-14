import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { rectifications, snags } from '../db/schema/quality.js';
import { auditLog } from '../db/schema/documents.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';
let w: BillWorld;
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
beforeAll(async () => { w = await billWorld(); }, 60_000);
afterAll(async () => { await w?.ctx.close(); });
async function subject() {
  return ok(await call(w.app, w.supervisor, 'POST', '/api/snags', { projectId: w.projectId, unit: 'Fictional repair unit', location: 'Fictional wall', description: 'Fictional repair evidence', category: 'tiling', severity: 'minor', assigneeType: 'user', assigneeUserId: w.supervisor.id }), 201);
}
async function start(s: { id: string }) {
  const saved = ok(await call(w.app, w.supervisor, 'POST', '/api/snags/' + s.id + '/fixes', { note: 'Fictional sealed joint' }), 201);
  return saved.fixes.find((f: {status:string}) => f.status === 'draft');
}
const submit = (id: string, revision?: string, body: object = {}, actor: Signed = w.supervisor) => w.app.inject({ method: 'POST', url: '/api/rectifications/' + id + '/submit', headers: { authorization: 'Bearer ' + actor.token, ...(revision ? { 'if-match': JSON.stringify(revision) } : {}) }, payload: body });
const photo = (id: string) => upload(w.app, w.supervisor, {docType:'rectification',docId:id}, {filename:'fictional-repair.jpg',content:SAMPLE.jpeg,contentType:'image/jpeg'}).then(r => ok(r,201));

it('returns the exact newly created fix ID and a private no-store consistent detail with actor and revisions', async () => {
  const s = await subject();
  const created = ok(await call(w.app,w.supervisor,'POST','/api/snags/'+s.id+'/fixes',{note:'Fictional identified repair',expectedOperatorId:w.supervisor.id,expectedSubjectUpdatedAt:s.updatedAt}),201);
  expect(created.createdFixId).toMatch(/^[\da-f-]{36}$/);
  const response = await call(w.app,w.supervisor,'GET','/api/rectifications/'+created.createdFixId);
  const detail = ok(response);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(detail).toMatchObject({id:created.createdFixId,createdBy:w.supervisor.id,projectId:w.projectId,subjectType:'snag',subjectId:s.id,note:'Fictional identified repair'});
  expect(detail.updatedAt).toBe(created.fixes.find((f:{id:string})=>f.id===created.createdFixId).updatedAt);
  expect(detail.subject.id).toBe(s.id);
});

it('rejects an old fix revision after a sent-back repair without changing its status or audit', async () => {
  const s=await subject(), f=await start(s); await photo(f.id);
  ok(await submit(f.id));
  ok(await call(w.app,w.manager,'POST','/api/rectifications/'+f.id+'/reject',{comment:'Fictional additional repair needed'}));
  const before=await w.db.select().from(auditLog).where(eq(auditLog.entityId,f.id));
  const stale=ok(await submit(f.id,f.updatedAt),409); expect(stale.code).toBe('RECTIFICATION_CHANGED');
  expect((await w.db.select().from(rectifications).where(eq(rectifications.id,f.id)))[0]!.status).toBe('draft');
  expect(await w.db.select().from(auditLog).where(eq(auditLog.entityId,f.id))).toEqual(before);
});

it('blocks create and known-draft submission after the saved subject assignment changes', async () => {
  const s=await subject(), changed=new Date(Date.parse(s.updatedAt)+60000);
  await w.db.update(snags).set({assigneeUserId:w.manager.id,updatedAt:changed}).where(eq(snags.id,s.id));
  const staleCreate=ok(await call(w.app,w.supervisor,'POST','/api/snags/'+s.id+'/fixes',{note:'Fictional stale assignment',expectedSubjectUpdatedAt:s.updatedAt}),409);
  expect(staleCreate.code).toBe('RECTIFICATION_SUBJECT_CHANGED');
  const f=await start(s); await photo(f.id);
  ok(await submit(f.id,f.updatedAt,{expectedSubjectUpdatedAt:s.updatedAt}),409);
  expect((await w.db.select().from(rectifications).where(eq(rectifications.id,f.id)))[0]!.status).toBe('draft');
});

it('pins the opening operator for creation and submit and retains legacy headerless callers', async () => {
  const s=await subject();
  expect(ok(await call(w.app,w.supervisor,'POST','/api/snags/'+s.id+'/fixes',{note:'Fictional other actor',expectedOperatorId:w.manager.id}),409).code).toBe('RECTIFICATION_OPERATOR_CHANGED');
  const f=await start(s); await photo(f.id);
  expect(ok(await submit(f.id,f.updatedAt,{expectedOperatorId:w.manager.id}),409).code).toBe('RECTIFICATION_OPERATOR_CHANGED');
  ok(await submit(f.id));
  expect(ok(await call(w.app,w.supervisor,'GET','/api/rectifications/'+f.id)).status).toBe('submitted');
});

it('rejects malformed conditional headers and preserves project and creator permission gates', async () => {
  const s=await subject(),f=await start(s);await photo(f.id);
  const malformed=await w.app.inject({method:'POST',url:'/api/rectifications/'+f.id+'/submit',headers:{authorization:'Bearer '+w.supervisor.token,'if-match':'*'},payload:{}});
  ok(malformed,400);
  expect((await submit(f.id,f.updatedAt,{},w.accountant)).statusCode).toBe(403);
  expect((await submit(f.id,f.updatedAt,{},w.manager)).statusCode).toBe(403);
});


it('allows only one concurrent conditional submit and keeps its single approval event', async () => {
 const s=await subject(),f=await start(s);await photo(f.id);
 const responses=await Promise.all([submit(f.id,f.updatedAt),submit(f.id,f.updatedAt)]);
 expect(responses.map(r=>r.statusCode).sort()).toEqual([200,409]);
 expect(responses.find(r=>r.statusCode===409)!.json().code).toBe('RECTIFICATION_CHANGED');
 const detail=ok(await call(w.app,w.supervisor,'GET','/api/rectifications/'+f.id));
 expect(detail.subject.fixes.find((r:{id:string})=>r.id===f.id).history.filter((h:{action:string})=>h.action==='submit')).toHaveLength(1);
});

it.each(['submit', 'discard'] as const)('refuses %s when a second photo arrived after the evidence review', async action => {
  const s = await subject(), f = await start(s);
  const first = await photo(f.id);
  const reviewed = { expectedAttachmentIds: [first.id], expectedOperatorId: w.supervisor.id };
  const second = await photo(f.id);
  const before = await w.db.select().from(auditLog).where(eq(auditLog.entityId, f.id));
  const path = '/api/rectifications/' + f.id;
  const stale = await call(w.app, w.supervisor, 'POST', path + '/' + action, reviewed);
  expect([stale.statusCode, stale.json().code]).toEqual([409, 'RECTIFICATION_EVIDENCE_CHANGED']);
  const detail = ok(await call(w.app, w.supervisor, 'GET', path));
  expect(detail.status).toBe('draft');
  expect(detail.attachments).toHaveLength(2);
  expect(detail.subject.status).toBe('open');
  expect(await w.db.select().from(auditLog).where(eq(auditLog.entityId, f.id))).toEqual(before);
  const duplicate = await call(w.app, w.supervisor, 'POST', path + '/' + action, { ...reviewed, expectedAttachmentIds: [first.id, first.id] });
  expect(duplicate.statusCode).toBe(409);
  const current = await call(w.app, w.supervisor, 'POST', path + '/' + action, {
    ...reviewed, expectedAttachmentIds: [second.id, first.id.toUpperCase()],
  });
  expect(current.statusCode, current.body).toBe(200);
});
