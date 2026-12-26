import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { systemAccount } from '../accounting/accounts.js';
import { todayIst } from '../approvals/workflow.js';
import { jvAgreements, jvApprovals } from '../db/schema/jv.js';
import { projects } from '../db/schema/masters.js';
import { attachReceipt, call, entryLines, type Signed, voucherWorld, type VoucherWorld } from '../test/fixtures.js';

let w: VoucherWorld;
let projectId: string;
let deposit: string;
let advance: string;
const today = todayIst();
const amount = 100_000;
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown) => call(w.app, user, method, url, body);
const read = async (response: Awaited<ReturnType<typeof go>>, status = 200) => { expect(response.statusCode, response.body).toBe(status); return response.json(); };
beforeAll(async () => {
  w = await voucherWorld();
  projectId = (await w.db.insert(projects).values({ code: 'JV-PROOF', name: 'Fictional JV payment review', type: 'development', siteAddress: 'Fictional Bhopal', stateCode: '23' }).returning({ id: projects.id }))[0]!.id;
  deposit = (await systemAccount(w.db, '1400')).id;
  advance = (await systemAccount(w.db, '1410')).id;
});
afterAll(async () => { await w?.ctx.close(); });
async function parcel(gated = true) {
  const agreement = await read(await go(w.manager, 'POST', '/api/jv', {
    name: 'Fictional gated parcel', village: 'Fictional village', district: 'Bhopal', khasraNos: 'TEST', areaSqft: '1000', shareModel: 'area', ownerShareBps: 4000,
    status: 'active', projectId, landowners: [{ name: 'Fictional landowner', shareBps: 10000 }],
    tranches: [{ name: 'Title-cleared deposit', kind: 'deposit', amountPaise: amount, requires: gated ? ['title_search'] : [] }],
  }), 201);
  const approval = agreement.approvals.find((a: { kind: string }) => a.kind === 'title_search');
  if (gated) {
    await read(await go(w.manager, 'PATCH', '/api/jv/approvals/' + approval.id, { authorityStatus: 'not_required' }));
    for (const [actor, action] of [[w.manager, 'submit'], [w.manager2, 'verify'], [w.owner, 'approve']] as const)
      await read(await go(actor, 'POST', '/api/jv/approvals/' + approval.id + '/' + action, {}));
  }
  return { agreement, approval, tranche: agreement.tranches[0] };
}
async function pay(trancheId: string, paid = amount) {
  return read(await go(w.accountant, 'POST', '/api/jv/tranches/' + trancheId + '/pay', { date: today, amountPaise: paid, cashBankAccountId: w.A['1110'] }), 201);
}
async function reach(id: string, stage: 'submit' | 'approve') {
  await attachReceipt(w, id);
  if (stage === 'approve') {
    await read(await go(w.accountant, 'POST', '/api/vouchers/' + id + '/submit', {}));
    await read(await go(w.manager, 'POST', '/api/vouchers/' + id + '/verify', {}));
  }
}
const act = (id: string, stage: 'submit' | 'approve') => go(stage === 'submit' ? w.accountant : w.owner, 'POST', '/api/vouchers/' + id + '/' + stage, {});
async function refusal(id: string, stage: 'submit' | 'approve', code: string, status = 422) {
  expect((await read(await act(id, stage), status)).code).toBe(code);
  expect(await read(await go(w.accountant, 'GET', '/api/vouchers/' + id))).toMatchObject({ status: stage === 'submit' ? 'draft' : 'verified', journalEntryId: null });
}

describe('JV tranche payment verification', () => {
  it.each(['submit', 'approve'] as const)('checks a revoked sign-off again at %s', async stage => {
    const { approval, tranche } = await parcel();
    const { voucherId } = await pay(tranche.id);
    await reach(voucherId, stage);
    await read(await go(w.owner, 'POST', '/api/jv/approvals/' + approval.id + '/cancel', { comment: 'Fictional review changed' }));
    await refusal(voucherId, stage, 'TRANCHE_GATED');
  });
  it.each(['submit', 'approve'] as const)('checks a closed agreement again at %s', async stage => {
    const { agreement, tranche } = await parcel(false);
    const { voucherId } = await pay(tranche.id);
    await reach(voucherId, stage);
    await read(await go(w.manager, 'PATCH', '/api/jv/' + agreement.id, { status: 'closed' }));
    await refusal(voucherId, stage, 'JV_CLOSED', 409);
  });
  it.each(['amount', 'ledger', 'project', 'party', 'direction', 'extra debit', 'type'] as const)('refuses changed %s on the linked draft voucher', async change => {
    const { tranche } = await parcel(false);
    const { voucherId } = await pay(tranche.id);
    let debit = { accountId: deposit, projectId, debitPaise: amount };
    let credit: Record<string, unknown> = { accountId: w.A['1110'], creditPaise: amount };
    let patch: Record<string, unknown> = {};
    if (change === 'amount') { debit.debitPaise = amount / 2; credit.creditPaise = amount / 2; }
    if (change === 'ledger') debit.accountId = advance;
    if (change === 'project') { debit.projectId = w.projectId; patch.projectId = w.projectId; }
    if (change === 'party') debit = { ...debit, ...{ partyId: w.clientId } };
    if (change === 'direction') { patch.type = 'receipt'; patch.lines = [{ accountId: deposit, projectId, creditPaise: amount }, { accountId: w.A['1110'], debitPaise: amount }]; }
    if (change === 'extra debit') { debit.debitPaise = amount / 2; patch.lines = [debit, { accountId: advance, projectId, debitPaise: amount / 2 }, credit]; }
    if (change === 'type') { patch.type = 'journal'; credit = { accountId: w.A['4200'], creditPaise: amount }; }
    patch.lines ??= [debit, credit];
    await read(await go(w.accountant, 'PATCH', '/api/vouchers/' + voucherId, patch));
    await reach(voucherId, 'submit');
    await refusal(voucherId, 'submit', 'JV_VOUCHER_CHANGED');
  });
  it('rechecks a changed tranche kind at approval without posting into the wrong ledger', async () => {
    const { tranche } = await parcel(false);
    const { voucherId } = await pay(tranche.id);
    await reach(voucherId, 'approve');
    await read(await go(w.manager, 'PATCH', '/api/jv/tranches/' + tranche.id, { name: tranche.name, kind: 'advance', amountPaise: amount }));
    await refusal(voucherId, 'approve', 'JV_VOUCHER_CHANGED');
  });
  it.each((['creation', 'submit', 'approve'] as const).flatMap(stage => (['revocation', 'closure'] as const).map(change => [stage, change] as const)))
    ('waits for a concurrent %s check while %s commits', async (stage, change) => {
      const { agreement, approval, tranche } = await parcel();
      const existing = stage === 'creation' ? null : await pay(tranche.id);
      if (existing) await reach(existing.voucherId, stage as 'submit' | 'approve');
      let release!: () => void;
      let ready!: () => void;
      const locked = new Promise<void>(resolve => { ready = resolve; });
      const unlock = new Promise<void>(resolve => { release = resolve; });
      const editing = w.db.transaction(async tx => {
        if (change === 'closure') await tx.update(jvAgreements).set({ status: 'closed' }).where(eq(jvAgreements.id, agreement.id));
        else await tx.update(jvApprovals).set({ status: 'draft' }).where(eq(jvApprovals.id, approval.id));
        ready();
        await unlock;
      });
      await locked;
      const request = stage === 'creation'
        ? Promise.resolve(go(w.accountant, 'POST', '/api/jv/tranches/' + tranche.id + '/pay', { date: today, amountPaise: amount, cashBankAccountId: w.A['1110'] }))
        : Promise.resolve(act(existing!.voucherId, stage as 'submit' | 'approve'));
      let settled = false;
      void request.finally(() => { settled = true; });
      try {
        const deadline = Date.now() + 2000;
        let waiting = false;
        while (Date.now() < deadline && !settled) {
          const state = await w.db.execute<{ waiting: boolean }>(sql`select exists(select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock') as waiting`);
          if (state.rows[0]!.waiting) { waiting = true; break; }
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        expect(waiting, 'The payout must wait for the concurrent decision').toBe(true);
      } finally { release(); await editing; }
      const response = await request;
      expect((await read(response, change === 'closure' ? 409 : 422)).code).toBe(change === 'closure' ? 'JV_CLOSED' : 'TRANCHE_GATED');
    });
  it('rechecks a changed project and new checklist requirement at approval', async () => {
    const { agreement, tranche } = await parcel(false);
    const { voucherId } = await pay(tranche.id);
    await reach(voucherId, 'approve');
    await read(await go(w.manager, 'PATCH', '/api/jv/' + agreement.id, { projectId: null }));
    await refusal(voucherId, 'approve', 'JV_VOUCHER_CHANGED');
    await read(await go(w.manager, 'PATCH', '/api/jv/' + agreement.id, { projectId }));
    await read(await go(w.manager, 'PATCH', '/api/jv/tranches/' + tranche.id, { name: tranche.name, kind: 'deposit', amountPaise: amount, requires: ['title_search'] }));
    await refusal(voucherId, 'approve', 'TRANCHE_GATED');
  });
  it('posts valid partial payments without a request identifier and keeps both allocations', async () => {
    const { agreement, tranche } = await parcel(false);
    const first = await pay(tranche.id, amount / 2);
    const second = await pay(tranche.id, amount / 2);
    expect(first.voucherId).not.toBe(second.voucherId);
    for (const payment of [first, second]) {
      await reach(payment.voucherId, 'approve');
      await read(await act(payment.voucherId, 'approve'));
    }
    expect((await read(await go(w.accountant, 'GET', '/api/jv/' + agreement.id))).tranches[0]).toMatchObject({ paidPaise: amount, pendingPaise: 0 });
  });
  it('restores the amount after discard or reversal and rejects a second reversal', async () => {
    const { agreement, tranche } = await parcel(false);
    const first = await pay(tranche.id, amount / 2);
    await read(await go(w.accountant, 'POST', '/api/vouchers/' + first.voucherId + '/discard', {}));
    const second = await pay(tranche.id);
    await reach(second.voucherId, 'approve');
    const posted = await read(await act(second.voucherId, 'approve'));
    const summary = () => go(w.accountant, 'GET', '/api/jv/' + agreement.id).then(r => read(r));
    expect((await summary()).tranches[0]).toMatchObject({ paidPaise: amount, pendingPaise: 0 });
    await read(await go(w.manager, 'PATCH', '/api/jv/' + agreement.id, { status: 'closed' }));
    await read(await go(w.owner, 'POST', '/api/vouchers/' + second.voucherId + '/cancel', { comment: 'Fictional reverse transfer', date: today }));
    expect((await summary()).tranches[0]).toMatchObject({ paidPaise: 0, pendingPaise: 0 });
    expect((await read(await go(w.owner, 'POST', '/api/vouchers/' + second.voucherId + '/cancel', { comment: 'Repeated reverse', date: today }), 409)).code).toBe('INVALID_TRANSITION');
    const lines = await entryLines(w.db, posted.journalEntryId);
    expect(lines.map(l => [l.code, l.debit, l.credit])).toEqual([['1110', 0, amount], ['1400', amount, 0]]);
    await read(await go(w.manager, 'PATCH', '/api/jv/' + agreement.id, { status: 'active' }));
    const replacement = await pay(tranche.id);
    expect(replacement.voucherId).not.toBe(second.voucherId);
    expect((await summary()).tranches[0]).toMatchObject({ paidPaise: 0, pendingPaise: amount });
  });
});
