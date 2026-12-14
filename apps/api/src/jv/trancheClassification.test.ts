import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { attachReceipt, billWorld, call, entryLines, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld | undefined;
const amount = 100_000, today = todayIst();
const go = (actor: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w!.app, actor, method, path, body);
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
beforeEach(async () => { w = await billWorld(); }, 60_000);
afterEach(async () => { await w?.ctx.close(); w = undefined; });
async function parcel() {
  const agreement = ok(await go(w!.manager, 'POST', '/api/jv', {
    name: 'Fictional classification parcel', village: 'Fictional village', district: 'Bhopal', khasraNos: 'FICTIONAL', areaSqft: '1000',
    shareModel: 'area', ownerShareBps: 4000, status: 'active', depositPaise: amount,
    landowners: [{ name: 'Fictional landowner', shareBps: 10000 }],
    tranches: [{ name: 'Fictional deposit', kind: 'deposit', amountPaise: amount, requires: [] }],
  }), 201);
  return { agreement, tranche: agreement.tranches[0] };
}
async function payment(trancheId: string, paid = amount) {
  const { voucherId } = ok(await go(w!.accountant, 'POST', `/api/jv/tranches/${trancheId}/pay`, { date: today, cashBankAccountId: w!.A['1110'], amountPaise: paid }), 201);
  await attachReceipt(w!, voucherId);
  ok(await go(w!.accountant, 'POST', `/api/vouchers/${voucherId}/submit`, {}));
  ok(await go(w!.manager, 'POST', `/api/vouchers/${voucherId}/verify`, {}));
  return voucherId as string;
}
const approve = (id: string) => go(w!.owner, 'POST', `/api/vouchers/${id}/approve`, {});
const edit = (id: string, kind = 'advance', name = 'Fictional negotiated tranche') =>
  go(w!.manager, 'PATCH', `/api/jv/tranches/${id}`, { name, kind, amountPaise: amount, dueDate: today, requires: [] });
const detail = (id: string) => go(w!.accountant, 'GET', '/api/jv/' + id).then(r => ok(r));

describe('A posted JV payout retains its tranche classification', () => {
  it.each([amount / 2, amount])('refuses reclassification after %i paise is posted, while metadata stays editable', async paid => {
    const { agreement, tranche } = await parcel(), voucherId = await payment(tranche.id, paid);
    const posted = ok(await approve(voucherId));
    const originalLines = await entryLines(w!.db, posted.journalEntryId);
    expect(originalLines.map(l => [l.code, l.debit, l.credit])).toEqual([['1110', 0, paid], ['1400', paid, 0]]);
    expect(ok(await edit(tranche.id), 409).code).toBe('TRANCHE_KIND_POSTED');
    let current = await detail(agreement.id);
    expect(current.tranches[0]).toMatchObject({ kind: 'deposit', paidPaise: paid, name: tranche.name });
    ok(await edit(tranche.id, 'deposit'));
    current = await detail(agreement.id);
    expect(current.tranches[0]).toMatchObject({ kind: 'deposit', paidPaise: paid, name: 'Fictional negotiated tranche', dueDate: today });
    expect(await entryLines(w!.db, posted.journalEntryId)).toEqual(originalLines);
  });

  it('permits a preapproval kind change while the original voucher remains blocked from posting', async () => {
    const { tranche } = await parcel(), voucherId = await payment(tranche.id);
    ok(await edit(tranche.id));
    expect(ok(await approve(voucherId), 422).code).toBe('JV_VOUCHER_CHANGED');
    expect(ok(await go(w!.accountant, 'GET', '/api/vouchers/' + voucherId))).toMatchObject({ status: 'verified', journalEntryId: null });
  });

  it('requires every posted payment to be explicitly reversed before reclassification and replacement', async () => {
    const { agreement, tranche } = await parcel();
    const first = await payment(tranche.id, amount / 2), second = await payment(tranche.id, amount / 2);
    const postings = [ok(await approve(first)), ok(await approve(second))];
    const reverse = (id: string) => go(w!.owner, 'POST', `/api/vouchers/${id}/cancel`, { date: today, comment: 'Fictional classification correction' }).then(r => ok(r));
    await reverse(first);
    expect(ok(await edit(tranche.id), 409).code).toBe('TRANCHE_KIND_POSTED');
    await reverse(second);
    ok(await edit(tranche.id));
    const replacement = ok(await approve(await payment(tranche.id)));
    expect((await detail(agreement.id)).tranches[0]).toMatchObject({ kind: 'advance', paidPaise: amount, pendingPaise: 0 });
    expect((await entryLines(w!.db, replacement.journalEntryId)).map(l => [l.code, l.debit, l.credit])).toEqual([['1110', 0, amount], ['1410', amount, 0]]);
    for (const posted of postings) expect((await entryLines(w!.db, posted.journalEntryId)).map(l => [l.code, l.debit, l.credit])).toEqual([['1110', 0, amount / 2], ['1400', amount / 2, 0]]);
  });

  it.each(['approval', 'edit'] as const)('serializes a concurrent reclassification when %s obtains the agreement lock first', async first => {
    const { agreement, tranche } = await parcel(), voucherId = await payment(tranche.id);
    let release!: () => void, ready!: () => void;
    const held = new Promise<void>(resolve => { ready = resolve; });
    const free = new Promise<void>(resolve => { release = resolve; });
    const gate = w!.db.transaction(async tx => { await tx.execute(sql`lock table audit_log in share mode`); ready(); await free; });
    await held;
    const blocked = async (count: number) => {
      const deadline = Date.now() + 2500;
      while (Date.now() < deadline) {
        const state = await w!.db.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`);
        if (state.rows[0]!.n >= count) return;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw Error('The isolated JV writes did not reach the fixture locks');
    };
    let approval: ReturnType<typeof approve> | undefined, editing: ReturnType<typeof edit> | undefined;
    try {
      if (first === 'approval') approval = Promise.resolve(approve(voucherId)) as ReturnType<typeof approve>;
      else editing = Promise.resolve(edit(tranche.id)) as ReturnType<typeof edit>;
      await blocked(1);
      if (first === 'approval') editing = Promise.resolve(edit(tranche.id)) as ReturnType<typeof edit>;
      else approval = Promise.resolve(approve(voucherId)) as ReturnType<typeof approve>;
      await blocked(2);
    } finally { release(); await gate; }
    const [posted, changed] = await Promise.all([approval!, editing!]);
    const current = await detail(agreement.id);
    if (first === 'approval') {
      const journal = ok(posted);
      expect(ok(changed, 409).code).toBe('TRANCHE_KIND_POSTED');
      expect(current.tranches[0]).toMatchObject({ kind: 'deposit', paidPaise: amount });
      expect((await entryLines(w!.db, journal.journalEntryId)).some(l => l.code === '1400' && l.debit === amount)).toBe(true);
    } else {
      ok(changed);
      expect(ok(posted, 422).code).toBe('JV_VOUCHER_CHANGED');
      expect(current.tranches[0]).toMatchObject({ kind: 'advance', paidPaise: 0, pendingPaise: amount });
    }
  });
});
