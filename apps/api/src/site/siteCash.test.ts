import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry } from '../accounting/posting.js';
import { parties } from '../db/schema/masters.js';
import { labourBalance } from '../labour/wages.js';
import { billWorld, call, entryLines, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

/** Pass 8, 3.7: site cash spends and kharchi, recorded on the phone and approved in the office. */
let w: BillWorld;
let labourer: string;
const A: Record<string, string> = {};
const go = (u: Signed, method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown) => call(w.app, u, method, url, body);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const photo = (u: Signed, id: string) => upload(w.app, u, { docType: 'site_cash', docId: id }, { filename: 'bill.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
/** Submit (the maker), verify (the manager) and approve (the accountant): the maker-checker path. */
async function approve(id: string, maker: Signed = w.supervisor) {
  ok(await go(maker, 'POST', `/api/site-cash/${id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/site-cash/${id}/verify`, {}));
  return ok(await go(w.accountant, 'POST', `/api/site-cash/${id}/approve`, {}));
}
/** No supervisor reply carries money other than site cash (3.9). */
const noOtherMoney = (body: string) => expect(body).not.toMatch(/ratePaise|billedPaise|heldPaise/);

beforeAll(async () => {
  w = await billWorld();
  for (const code of ['1150', '1160', '5100', '5400', '5500', '5600', '5800']) A[code] = (await systemAccount(w.db, code)).id;
  const [b] = await w.db.insert(parties).values({ type: 'labour', name: 'Bhola (labourer)' }).returning({ id: parties.id });
  labourer = b!.id;
  // The office gave the site ₹5,000 of imprest (an ordinary contra from cash).
  await w.db.transaction((tx) =>
    postEntry(tx, {
      date: '2026-12-01', prefix: 'CV', sourceType: 'imprest_fixture', sourceId: randomUUID(), narration: 'Imprest to site',
      lines: [
        { accountId: A['1160']!, projectId: w.projectId, debitPaise: 500_000 },
        { accountId: w.A['1110']!, creditPaise: 500_000 },
      ],
    }, w.owner),
  );
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('site cash', () => {
  it('approved spend posts to the head', async () => {
    const e = ok(await go(w.supervisor, 'POST', '/api/site-cash', { projectId: w.projectId, date: '2026-12-05', kind: 'spend', accountId: A['5500'], amountPaise: 120_000, note: 'Diesel for the mixer' }), 201);
    expect(e).toMatchObject({ status: 'draft', kind: 'spend', amountPaise: 120_000, docNo: null });
    ok(await photo(w.supervisor, e.id), 201);
    // A supervisor makes and submits; they cannot check their own entry.
    ok(await go(w.supervisor, 'POST', `/api/site-cash/${e.id}/submit`, {}));
    expect((await go(w.supervisor, 'POST', `/api/site-cash/${e.id}/verify`, {})).statusCode).toBe(403);
    ok(await go(w.manager, 'POST', `/api/site-cash/${e.id}/verify`, {}));
    // The accountant approves (maker-checker: the manager checked, the accountant posts).
    const posted = ok(await go(w.accountant, 'POST', `/api/site-cash/${e.id}/approve`, {}));
    expect(posted.status).toBe('posted');
    expect(posted.docNo).toMatch(/^SC\/26-27\/\d{5}$/);
    expect(await entryLines(w.db, posted.journalEntryId)).toEqual([
      expect.objectContaining({ code: '1160', credit: 120_000, projectId: w.projectId }),
      expect.objectContaining({ code: '5500', debit: 120_000, projectId: w.projectId }),
    ]);
  });

  it('kharchi is a labour advance', async () => {
    const e = ok(await go(w.supervisor, 'POST', '/api/site-cash', { projectId: w.projectId, date: '2026-12-06', kind: 'kharchi', labourPartyId: labourer, amountPaise: 50_000 }), 201);
    const posted = await approve(e.id);
    expect(await entryLines(w.db, posted.journalEntryId)).toEqual([
      expect.objectContaining({ code: '1150', debit: 50_000, partyId: labourer, projectId: w.projectId }),
      expect.objectContaining({ code: '1160', credit: 50_000, projectId: w.projectId }),
    ]);
    expect((await labourBalance(w.db, labourer)).advancesPaise).toBe(50_000);
  });

  it('spend without a photo cannot be submitted', async () => {
    const e = ok(await go(w.supervisor, 'POST', '/api/site-cash', { projectId: w.projectId, date: '2026-12-06', kind: 'spend', accountId: A['5600'], amountPaise: 30_000, note: 'Auto fare' }), 201);
    const res = ok(await go(w.supervisor, 'POST', `/api/site-cash/${e.id}/submit`, {}), 422);
    expect(res).toMatchObject({ code: 'PHOTO_REQUIRED', message: ERROR_MESSAGES.SITE_CASH_PHOTO });
  });

  it('supervisor cannot read another site', async () => {
    const other = ok(await go(w.manager, 'POST', '/api/site-cash', { projectId: w.otherProjectId, date: '2026-12-06', kind: 'spend', accountId: A['5100'], amountPaise: 10_000, note: 'Nails' }), 201);
    expect((await go(w.supervisor, 'GET', `/api/site-cash/${other.id}`)).statusCode).toBe(404);
    expect((await go(w.supervisor, 'GET', `/api/projects/${w.otherProjectId}/site-cash`)).statusCode).toBe(404);
    expect((await go(w.supervisor, 'POST', '/api/site-cash', { projectId: w.otherProjectId, date: '2026-12-06', kind: 'kharchi', labourPartyId: labourer, amountPaise: 100 })).statusCode).toBe(403);
    const list = await go(w.supervisor, 'GET', '/api/site-cash');
    expect(ok(list).map((r: { projectId: string }) => r.projectId)).not.toContain(w.otherProjectId);
  });

  it('wrong head refused', async () => {
    const res = ok(await go(w.supervisor, 'POST', '/api/site-cash', { projectId: w.projectId, date: '2026-12-06', kind: 'spend', accountId: A['5800'], amountPaise: 10_000, note: 'Printer ink' }), 422);
    expect(res).toMatchObject({ code: 'SITE_CASH_HEAD', message: ERROR_MESSAGES.SITE_CASH_HEAD });
  });

  it('the supervisor sees the cash held at their own site and no other money', async () => {
    const res = await go(w.supervisor, 'GET', `/api/projects/${w.projectId}/site-cash`);
    const body = ok(res);
    // ₹5,000 given, ₹1,200 diesel and ₹500 kharchi approved.
    expect(body.cashHeldPaise).toBe(330_000);
    expect(body.heads.map((h: { code: string }) => h.code)).toEqual(['5100', '5400', '5500', '5600']);
    expect(body.entries.length).toBeGreaterThanOrEqual(3);
    noOtherMoney(res.body);
    noOtherMoney((await go(w.supervisor, 'GET', '/api/site-cash')).body);
    // The office sees every site.
    expect(ok(await go(w.accountant, 'GET', `/api/projects/${w.otherProjectId}/site-cash`)).entries).toHaveLength(1);
  });
});
