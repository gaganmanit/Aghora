import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemAccount } from '../accounting/accounts.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

/** Pass 9, 3.7: the accountant, who approves site cash, finds it in the Approvals inbox. */
let w: BillWorld;
let diesel: string;
const go = (u: Signed, method: 'GET' | 'POST', url: string, body?: unknown) => call(w.app, u, method, url, body);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const inbox = async (u: Signed) => ok(await go(u, 'GET', '/api/approvals/inbox')) as Array<{ docType: string; id: string; status: string }>;
const ids = async (u: Signed) => (await inbox(u)).filter((d) => d.docType === 'site_cash').map((d) => d.id);

async function spend(note: string): Promise<string> {
  const e = ok(await go(w.supervisor, 'POST', '/api/site-cash', { projectId: w.projectId, date: '2026-12-05', kind: 'spend', accountId: diesel, amountPaise: 12_000, note }), 201);
  ok(await upload(w.app, w.supervisor, { docType: 'site_cash', docId: e.id }, { filename: 'bill.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
  ok(await go(w.supervisor, 'POST', `/api/site-cash/${e.id}/submit`, {}));
  return e.id;
}

beforeAll(async () => {
  w = await billWorld();
  diesel = (await systemAccount(w.db, '5500')).id;
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('accountant inbox', () => {
  let checked: string;
  let submitted: string;

  it('checked site cash waits for the accountant', async () => {
    checked = await spend('Fictional diesel for the mixer');
    ok(await go(w.manager, 'POST', `/api/site-cash/${checked}/verify`, {}));
    const items = await inbox(w.accountant);
    expect(items).toEqual([expect.objectContaining({ docType: 'site_cash', id: checked, status: 'verified' })]);
    // Not the supervisor's: they have no inbox.
    expect((await go(w.supervisor, 'GET', '/api/approvals/inbox')).statusCode).toBe(403);
  });

  it('not before it is checked', async () => {
    submitted = await spend('Fictional auto fare');
    expect(await ids(w.accountant)).toEqual([checked]);
  });

  it('owner and manager inboxes are unchanged', async () => {
    // The manager checks submitted entries; the owner approves checked ones.
    expect(await ids(w.manager)).toEqual([submitted]);
    expect(await ids(w.owner)).toContain(checked);
    // Once the accountant approves, it leaves every inbox.
    ok(await go(w.accountant, 'POST', `/api/site-cash/${checked}/approve`, {}));
    expect(await ids(w.accountant)).toEqual([]);
    expect(await ids(w.owner)).not.toContain(checked);
  });
});
