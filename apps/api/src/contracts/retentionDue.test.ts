import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { ERROR_MESSAGES } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry } from '../accounting/posting.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { contractor, issuedWorkOrder } from '../test/workOrders.js';

/** Pass 8, 3.6: retention held per contractor and site, when it falls due, and Release. */
let w: BillWorld;
let gupta: string;
let verma: string;
const go = (u: Signed, method: 'GET' | 'POST', url: string, body?: unknown) => call(w.app, u, method, url, body);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

/** Retention withheld from `partyId` on the main site, as an RA bill would post it. */
async function hold(partyId: string, amount: number) {
  const retention = (await systemAccount(w.db, '2150')).id;
  await w.db.transaction((tx) =>
    postEntry(tx, {
      date: '2026-09-10', prefix: 'JV', sourceType: 'retention_fixture', sourceId: randomUUID(), narration: 'Retention withheld',
      lines: [
        { accountId: w.A['5100']!, projectId: w.projectId, debitPaise: amount },
        { accountId: retention, projectId: w.projectId, partyId, creditPaise: amount },
      ],
    }, w.owner),
  );
}
const rowOf = async (partyId: string, u: Signed = w.accountant) =>
  (ok(await go(u, 'GET', '/api/contracts/retention-held')).rows as Array<Record<string, unknown>>).find((r) => r.partyId === partyId && r.projectId === w.projectId);

beforeAll(async () => {
  w = await billWorld();
  gupta = await contractor(w, 'Gupta Masonry', 'ABCPG1234K');
  verma = await contractor(w, 'Verma Plaster', 'ABCPV1234K');
  const wo = await issuedWorkOrder(w, gupta, 'Brickwork', { woDate: '2026-06-01' });
  ok(await go(w.owner, 'POST', `/api/work-orders/${wo.id}/close`, { reason: 'Work complete' }));
  await w.db.execute(sql`update work_orders set closed_at = '2026-10-01T06:00:00Z' where id = ${wo.id}`);
  await issuedWorkOrder(w, verma, 'Plaster', { woDate: '2026-06-01' });
  await hold(gupta, 4_500_000);
  await hold(verma, 2_000_000);
  // A unit handed over on 1 Jan 2026 with 12 months' defect liability: DLP ends 31 Dec 2026.
  const h = ok(await go(w.manager, 'POST', '/api/handovers', {
    projectId: w.projectId, unit: 'Villa 1', handoverDate: '2026-01-01', receivedBy: 'Client', dlpMonths: 12, checklist: [{ label: 'Keys', handed: true }],
  }), 201);
  ok(await go(w.manager, 'POST', `/api/handovers/${h.id}/submit`, {}));
  ok(await go(w.owner, 'POST', `/api/handovers/${h.id}/approve`, {}));
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('retention held and due for release', () => {
  it('due after the DLP', async () => {
    expect(await rowOf(gupta)).toMatchObject({
      partyName: 'Gupta Masonry', projectCode: expect.any(String), heldPaise: 4_500_000, allOrdersClosed: true,
      lastClosedOn: '2026-10-01', dlpEndsOn: '2026-12-31', dueOn: '2026-12-31', openSnags: 0, openDlpTickets: 0,
    });
  });

  it('open order means not due', async () => {
    expect(await rowOf(verma)).toMatchObject({ heldPaise: 2_000_000, allOrdersClosed: false, lastClosedOn: null, dueOn: null });
  });

  it('open snag needs a reason', async () => {
    ok(await go(w.supervisor, 'POST', '/api/snags', {
      projectId: w.projectId, unit: 'Villa 1', location: 'Kitchen', description: 'Crack in the sill', category: 'civil', severity: 'minor',
      assigneeType: 'contractor', assigneeContractorId: gupta,
    }), 201);
    expect(await rowOf(gupta)).toMatchObject({ openSnags: 1 });
    const body = { partyId: gupta, projectId: w.projectId, date: '2026-12-31', cashBankAccountId: w.A['1110'], amountPaise: 4_500_000 };
    const refused = ok(await go(w.accountant, 'POST', '/api/contracts/retention-held/release', body), 422);
    expect(refused).toMatchObject({ code: 'OPEN_SNAGS_REASON', message: ERROR_MESSAGES.OPEN_SNAGS_REASON });
    const v = ok(await go(w.accountant, 'POST', '/api/contracts/retention-held/release', { ...body, reason: 'Sill crack is cosmetic; agreed on site' }), 201);
    expect(v).toMatchObject({ type: 'payment', status: 'draft', projectId: w.projectId });
    expect(v.narration).toContain('Sill crack is cosmetic; agreed on site');
    expect(v.lines).toEqual([
      expect.objectContaining({ accountId: (await systemAccount(w.db, '2150')).id, partyId: gupta, projectId: w.projectId, debitPaise: 4_500_000 }),
      expect.objectContaining({ accountId: w.A['1110'], creditPaise: 4_500_000 }),
    ]);
  });

  it('a release already waiting is taken off what can be released (M-6)', async () => {
    // The 45,000 drafted above is waiting for approval.
    expect(await rowOf(gupta)).toMatchObject({ heldPaise: 4_500_000, waitingPaise: 4_500_000 });
    const again = ok(await go(w.accountant, 'POST', '/api/contracts/retention-held/release', {
      partyId: gupta, projectId: w.projectId, date: '2026-12-31', cashBankAccountId: w.A['1110'], amountPaise: 4_500_000, reason: 'Pressed twice',
    }), 422);
    expect(again).toMatchObject({ code: 'RETENTION_RELEASE_WAITING', message: ERROR_MESSAGES.RETENTION_RELEASE_WAITING('₹0', '₹45,000') });
    expect(await rowOf(verma)).toMatchObject({ heldPaise: 2_000_000, waitingPaise: 0 });
  });

  it('supervisor 403', async () => {
    expect((await go(w.supervisor, 'GET', '/api/contracts/retention-held')).statusCode).toBe(403);
    expect((await go(w.supervisor, 'POST', '/api/contracts/retention-held/release', { partyId: gupta, projectId: w.projectId, date: '2026-12-31', cashBankAccountId: w.A['1110'], amountPaise: 100 })).statusCode).toBe(403);
    // Release drafts a payment, so it needs vouchers.create: a manager reads the list but cannot draft.
    expect((await go(w.manager, 'GET', '/api/contracts/retention-held')).statusCode).toBe(200);
    expect((await go(w.manager, 'POST', '/api/contracts/retention-held/release', { partyId: verma, projectId: w.projectId, date: '2026-12-31', cashBankAccountId: w.A['1110'], amountPaise: 100 })).statusCode).toBe(403);
  });
});
