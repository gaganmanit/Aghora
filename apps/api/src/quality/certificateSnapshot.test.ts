import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { parties, projects } from '../db/schema/masters.js';
import { setSetting } from '../masters/settings.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

let w: BillWorld;
beforeAll(async () => { w = await billWorld(); }, 60_000);
afterAll(async () => { await w?.ctx.close(); });

function ok(response: { statusCode: number; body: string }, status = 200) {
  expect(response.statusCode, response.body).toBe(status);
  return JSON.parse(response.body);
}
const path = (id: string) => '/api/handovers/' + id;
const read = async (id: string) => ok(await call(w.app, w.owner, 'GET', path(id)));
const issue = async (id: string) => ok(await call(w.app, w.owner, 'POST', path(id) + '/approve', {}));
async function prepare(unit: string) {
  const draft = ok(await call(w.app, w.manager, 'POST', '/api/handovers', {
    projectId: w.projectId, unit, handoverDate: '2026-12-11', receivedBy: 'Fictional recipient',
    dlpMonths: 12, checklist: [{ label: 'Entry keys', handed: true }],
  }), 201);
  const submitted = ok(await call(w.app, w.manager, 'POST', path(draft.id) + '/submit', {}));
  return { draft, submitted };
}
async function cover(unit: string, item: string) {
  return ok(await call(w.app, w.manager, 'POST', '/api/warranties', {
    projectId: w.projectId, unit, item, category: 'pump', vendorId: w.vendorId,
    startDate: '2026-12-11', periodMonths: 24, reference: 'Fictional reference',
  }), 201);
}

it('keeps nulls and empty warranty schedules as issued, independent of the current register', async () => {
  const { draft, submitted } = await prepare('Villa 21');
  const issued = await issue(draft.id);
  const after = await cover('Villa 21', 'Added later');
  const detail = await read(draft.id);
  expect(detail.warranties).toMatchObject([{ id: after.id }]);
  expect(detail.certificateSnapshot).toMatchObject({ version: 1, clientName: null, clientAddress: null, closedSnags: 0, warranties: [] });
  expect(detail.certificateSnapshot).toEqual(issued.certificateSnapshot);
  expect(draft.certificateSnapshot).toBeNull();
  expect(submitted.certificateSnapshot).toBeNull();
  const list = ok(await call(w.app, w.owner, 'GET', '/api/handovers'));
  expect(list.find((row: { id: string }) => row.id === draft.id)).not.toHaveProperty('certificateSnapshot');
});

it('takes the snapshot at issue and retains company, site, customer and warranty details after withdrawal', async () => {
  const { draft } = await prepare('Villa 22');
  await w.db.update(projects).set({ clientPartyId: w.clientId }).where(eq(projects.id, w.projectId));
  await w.db.update(parties).set({ address: 'At issue' }).where(eq(parties.id, w.clientId));
  const active = await cover('villa   22', 'Original pump');
  const issued = await issue(draft.id);
  const recorded = issued.certificateSnapshot;
  expect(recorded).toEqual({
    version: 1, projectCode: issued.projectCode, projectName: issued.projectName, siteAddress: issued.siteAddress,
    clientName: issued.clientName, clientAddress: 'At issue', company: issued.company, warranties: issued.warranties, closedSnags: 0,
  });
  expect(recorded.warranties).toMatchObject([{ id: active.id, vendorName: active.vendorName, reference: 'Fictional reference' }]);
  await setSetting(w.db, 'company.name', 'New fictional company');
  await w.db.update(parties).set({ name: 'Changed customer', address: null }).where(eq(parties.id, w.clientId));
  await w.db.update(parties).set({ name: 'Changed supplier' }).where(eq(parties.id, w.vendorId));
  await w.db.update(projects).set({ name: 'Changed site', siteAddress: 'New address' }).where(eq(projects.id, w.projectId));
  ok(await call(w.app, w.manager, 'PATCH', '/api/warranties/' + active.id, { active: false }));
  const detail = await read(draft.id);
  expect(detail).toMatchObject({ company: { name: 'New fictional company' }, clientName: 'Changed customer', projectName: 'Changed site', warranties: [] });
  expect(detail.certificateSnapshot).toEqual(recorded);
  expect((await call(w.app, w.owner, 'POST', path(draft.id) + '/approve', {})).statusCode).toBe(409);
  const cancelled = ok(await call(w.app, w.owner, 'POST', path(draft.id) + '/cancel', { comment: 'Fictional withdrawal' }));
  expect(cancelled.status).toBe('cancelled');
  expect((await read(draft.id)).certificateSnapshot).toEqual(recorded);
});

it('leaves a refused issue without a number or snapshot and excludes defects entered later', async () => {
  const { draft } = await prepare('Villa 23');
  const snag = async (unit: string) => ok(await call(w.app, w.supervisor, 'POST', '/api/snags', {
    projectId: w.projectId, unit, location: 'Utility room', description: 'Fictional damaged tile', category: 'tiling',
    severity: 'major', assigneeType: 'contractor', assigneeContractorId: w.contractorId,
  }), 201);
  await snag('villa 23');
  expect((await call(w.app, w.owner, 'POST', path(draft.id) + '/approve', {})).statusCode).toBe(409);
  expect(await read(draft.id)).toMatchObject({ status: 'submitted', docNo: null, issuedAt: null, certificateSnapshot: null });
  const other = await prepare('Villa 24');
  await issue(other.draft.id);
  await snag('Villa 24');
  expect(await read(other.draft.id)).toMatchObject({ snags: { total: 1 }, certificateSnapshot: { closedSnags: 0 } });
});
