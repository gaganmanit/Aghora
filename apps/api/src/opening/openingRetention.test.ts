import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RETENTION_PAYABLE_ACCOUNT } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { retentionBalance } from '../accounting/retention.js';
import { retentionHeld } from '../contracts/retentionDue.js';
import { accounts } from '../db/schema/accounting.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { contractor } from '../test/workOrders.js';

/**
 * Pass 11 review M-5: retention held from a contractor before the ERP goes in the party dues,
 * with the contractor and the site, so it shows on the contractor's page and in Retention held,
 * and can be released from there. 2150 is refused in "Other ledgers". Names are fictional.
 */

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

let w: BillWorld;
let bank: string;
let retention: string;
let mistri: string;
let openingId: string;

async function put(section: string, rows: unknown[]) {
  const current = ok(await call(w.app, w.accountant, 'GET', '/api/opening-balances/current'));
  return call(w.app, w.accountant, 'PUT', `/api/opening-balances/${openingId}/sections/${section}`, { rows, expectedRevision: current.opening.updatedAt });
}

beforeAll(async () => {
  w = await billWorld();
  retention = (await systemAccount(w.db, RETENTION_PAYABLE_ACCOUNT)).id;
  const group = await systemAccount(w.db, '1120');
  const [b] = await w.db
    .insert(accounts)
    .values({ code: '1121', name: 'HDFC Bank ••4321 (fictional)', kind: 'asset', parentId: group.id, isCashBank: true })
    .returning({ id: accounts.id });
  bank = b!.id;
  mistri = await contractor(w, 'Ramesh Mistri (fictional)', 'ABCPR1234K');
  openingId = ok(await call(w.app, w.accountant, 'POST', '/api/opening-balances', { asOf: '2026-12-01', requestId: randomUUID() }), 201).opening.id;
  ok(await put('cash_bank', [{ accountId: bank, debitPaise: 3_000_000 }]));
}, 120_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('retention held before the ERP', () => {
  it('is refused in "Other ledgers": it goes in the party dues', async () => {
    const res = await put('ledgers', [{ accountId: retention, projectId: w.projectId, creditPaise: 3_000_000 }]);
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json()).toMatchObject({ code: 'OPENING_USE_SECTION' });
    expect(res.json().message).toContain('Old dues');
  });

  it('needs a project', async () => {
    const res = await put('party_dues', [{ partyId: mistri, creditPaise: 3_000_000, ref: { kind: 'retention_held' } }]);
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json()).toMatchObject({ code: 'OPENING_ROW_PROJECT' });
  });

  it('is held against the contractor and the site once the opening posts', async () => {
    ok(await put('party_dues', [{ partyId: mistri, projectId: w.projectId, creditPaise: 3_000_000, ref: { kind: 'retention_held' } }]));
    for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
      ok(await call(w.app, user, 'POST', `/api/opening-balances/${openingId}/${action}`, {}));
    }
    const { available } = await retentionBalance(w.db, retention, { projectId: w.projectId, partyId: mistri }, '2026-12-01');
    expect(available).toBe(3_000_000n);
    expect((await retentionHeld(w.db, '2026-12-02')).find((r) => r.partyId === mistri)).toMatchObject({ projectId: w.projectId, heldPaise: 3_000_000 });
    expect(ok(await call(w.app, w.accountant, 'GET', `/api/contractors/${mistri}`))).toMatchObject({ retentionHeldPaise: 3_000_000 });
  });
});
