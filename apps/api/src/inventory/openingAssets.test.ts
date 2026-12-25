import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { accounts, journalLines } from '../db/schema/accounting.js';
import { auditLog } from '../db/schema/documents.js';
import { siteAssets } from '../db/schema/inventory.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

/** Pass 11, 3.2 (research S2): tools and machines the firm already owns, a section of the opening. Names are fictional. */

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const fails = (res: { statusCode: number; body: string }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(JSON.parse(res.body).code).toBe(code);
};

interface World extends BillWorld {
  partner: string;
  openingId: string;
}

let current: World | null = null;
afterEach(async () => {
  await current?.ctx.close();
  current = null;
});

async function world(): Promise<World> {
  const w = await billWorld();
  const partner = ok(await call(w.app, w.owner, 'POST', '/api/parties', { type: 'partner', name: 'Mr C. Rao (fictional)', profitShareBps: 10_000 }), 201);
  const opening = ok(await call(w.app, w.accountant, 'POST', '/api/opening-balances', { asOf: '2026-12-01', requestId: randomUUID() }), 201);
  current = { ...w, partner: partner.id, openingId: opening.opening.id };
  return current;
}

async function putSection(w: World, section: string, rows: unknown[], user: Signed = w.accountant) {
  const now = ok(await call(w.app, w.accountant, 'GET', '/api/opening-balances/current'));
  return call(w.app, user, 'PUT', `/api/opening-balances/${w.openingId}/sections/${section}`, { rows, expectedRevision: now.opening.updatedAt });
}

function assetRow(w: World, name: string, category: 'tool' | 'machinery', costPaise: number, qty = 1) {
  return {
    projectId: w.projectId,
    debitPaise: costPaise,
    ref: { name, category, qty, makeModel: 'Fictional make', acquiredOn: '2026-06-15', custodianType: 'user', custodianUserId: w.supervisor.id },
  };
}

const THREE = (w: World) => [
  assetRow(w, 'Concrete mixer, half bag', 'machinery', 4_500_000),
  assetRow(w, 'Needle vibrator', 'machinery', 1_800_000),
  assetRow(w, 'Scaffolding set', 'tool', 6_000_000),
];

async function approve(w: World) {
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    ok(await call(w.app, user, 'POST', `/api/opening-balances/${w.openingId}/${action}`));
  }
}

async function postThree(w: World) {
  ok(await putSection(w, 'assets', THREE(w)));
  ok(await putSection(w, 'partners', [{ partyId: w.partner, creditPaise: 12_300_000, ref: { ledger: 'capital' } }]));
  await approve(w);
}

async function ledger(w: World, code: string) {
  const [row] = await w.db
    .select({ paise: sql<string>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::text` })
    .from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(eq(accounts.code, code));
  return Number(row!.paise);
}

describe('tools and machines owned before the ERP', () => {
  it('three assets appear in the register and the ledgers equal their sum', async () => {
    const w = await world();
    await postThree(w);
    expect(await ledger(w, '1210')).toBe(6_300_000);
    expect(await ledger(w, '1220')).toBe(6_000_000);
    const register = ok(await call(w.app, w.manager, 'GET', '/api/assets'));
    expect(register).toHaveLength(3);
    for (const a of register) expect(a).toMatchObject({ costInBooks: true, capitalised: true, source: 'direct', condition: 'active' });
    expect(register.map((a: { costPaise: number }) => a.costPaise).sort()).toEqual([1_800_000, 4_500_000, 6_000_000]);
    const rows = await w.db.select({ openingId: siteAssets.openingId }).from(siteAssets);
    expect(rows.every((r) => r.openingId === w.openingId)).toBe(true);
  });

  it('a tool under the threshold is refused', async () => {
    const w = await world();
    // Twenty spades at ₹400 each: ₹8,000 in all, but under ₹5,000 a piece.
    fails(await putSection(w, 'assets', [assetRow(w, 'Spades', 'tool', 800_000, 20)]), 422, 'OPENING_ASSET_BELOW_THRESHOLD');
    const res = await putSection(w, 'assets', [assetRow(w, 'Spades', 'tool', 800_000, 20)]);
    expect(res.json().message).toBe('Row 1: Tools under ₹5,000 a piece are not capitalised. Enter them as opening stock.');
  });

  it('cancel removes them while they have not moved', async () => {
    const w = await world();
    await postThree(w);
    ok(await call(w.app, w.owner, 'POST', `/api/opening-balances/${w.openingId}/cancel`, { comment: 'Wrong start date' }));
    expect(await ledger(w, '1210')).toBe(0);
    expect(await ledger(w, '1220')).toBe(0);
    const register = ok(await call(w.app, w.manager, 'GET', '/api/assets?condition=active'));
    expect(register).toHaveLength(0);
    const removed = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'site_assets'), eq(auditLog.action, 'remove')));
    expect(removed).toHaveLength(3);
  });

  it('a moved asset stops the cancel', async () => {
    const w = await world();
    await postThree(w);
    const [mixer] = await w.db.select({ id: siteAssets.id }).from(siteAssets).where(eq(siteAssets.name, 'Concrete mixer, half bag'));
    ok(await call(w.app, w.manager, 'POST', `/api/assets/${mixer!.id}/transfer`, { toProjectId: w.otherProjectId, date: '2026-12-20', custodianType: 'user', custodianUserId: w.manager.id }));
    fails(await call(w.app, w.owner, 'POST', `/api/opening-balances/${w.openingId}/cancel`, { comment: 'Wrong start date' }), 409, 'OPENING_ASSETS_MOVED');
  });
});
