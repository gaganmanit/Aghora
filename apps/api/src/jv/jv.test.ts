import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fyOf } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { projects } from '../db/schema/masters.js';
import { addDays } from '../sales/common.js';
import { call, entryLines, SAMPLE, upload, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

let w: VoucherWorld;
let devProjectId: string;
const today = todayIst();
const FY = fyOf(today);

beforeAll(async () => {
  w = await voucherWorld();
  const [p] = await w.db
    .insert(projects)
    .values({ code: 'GV-2', name: 'Green Valley Phase 2', type: 'development', siteAddress: 'Kolar Road, Bhopal', stateCode: '23' })
    .returning({ id: projects.id });
  devProjectId = p!.id;
});

afterAll(async () => {
  await w.ctx.close();
});

const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
  method === 'DELETE'
    ? w.app.inject({ method, url, headers: { authorization: `Bearer ${user.token}` } })
    : call(w.app, user, method, url, payload);

async function ok(res: Awaited<ReturnType<typeof go>>, status = 200) {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
}

async function fails(res: Awaited<ReturnType<typeof go>>, status: number, code: string) {
  expect(res.statusCode, res.body).toBe(status);
  expect(res.json().code).toBe(code);
}

const parcel = (over: Record<string, unknown> = {}) => ({
  name: 'Kolar Road 4.2 acre',
  village: 'Kolar',
  tehsil: 'Huzur',
  district: 'Bhopal',
  khasraNos: '112/1, 112/2, 113',
  areaSqft: '182952',
  shareModel: 'area',
  ownerShareBps: 4000,
  depositPaise: 2_500_000_000,
  advancePaise: 1_000_000_000,
  agreementDate: addDays(today, -60),
  status: 'active',
  projectId: devProjectId,
  landowners: [
    { name: 'Ramesh Meena', phone: '9826100001', pan: 'ABCPM1234A', shareBps: 6000 },
    { name: 'Suresh Meena', shareBps: 4000 },
  ],
  tranches: [
    { name: 'Deposit 1 on signing', kind: 'deposit', amountPaise: 1_500_000_000, dueDate: addDays(today, -30) },
    { name: 'Deposit 2 on title clearance', kind: 'deposit', amountPaise: 1_000_000_000, dueDate: addDays(today, 10), requires: ['title_search'] },
    { name: 'Advance on TNCP layout', kind: 'advance', amountPaise: 1_000_000_000, dueDate: addDays(today, 120), requires: ['tncp_layout', 'diversion'] },
  ],
  ...over,
});

/** Attaches a slip, then submit → verify → approve. */
async function postVoucher(id: string) {
  const up = await upload(w.app, w.accountant, { docType: 'voucher', docId: id }, { filename: 'slip.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
  expect(up.statusCode, up.body).toBe(201);
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    await ok(await go(user, 'POST', `/api/vouchers/${id}/${action}`, {}));
  }
}

describe('JV land agreements', () => {
  let jv: { id: string; tranches: { id: string; name: string }[]; approvals: { id: string; kind: string }[] };

  it('creates JVL/FY/n with landowners, tranches and the default approvals checklist', async () => {
    jv = await ok(await go(w.manager, 'POST', '/api/jv', parcel()), 201);
    expect(jv).toMatchObject({ code: `JVL/${FY}/00001`, areaSqft: '182952.000', shareModel: 'area', ownerShareBps: 4000, projectCode: 'GV-2' });
    expect((jv as unknown as { landowners: unknown[] }).landowners).toHaveLength(2);
    expect(jv.approvals.map((a) => a.kind)).toEqual(
      expect.arrayContaining(['title_search', 'land_records', 'encumbrance', 'diversion', 'tncp_layout', 'rera', 'building_permission']),
    );
    expect(jv.approvals).toHaveLength(10);
    const states = (jv.tranches as unknown as { state: string; blockedBy: string[] }[]).map((t) => [t.state, t.blockedBy]);
    expect(states).toEqual([
      ['overdue', []],
      ['due', ['title_search']],
      ['scheduled', ['tncp_layout', 'diversion']],
    ]);
  });

  it('validates shares and permissions', async () => {
    const bad = await go(w.manager, 'POST', '/api/jv', parcel({ landowners: [{ name: 'A', shareBps: 5000 }] }));
    expect(bad.statusCode).toBe(400);
    await fails(await go(w.accountant, 'POST', '/api/jv', parcel()), 403, 'FORBIDDEN');
    await fails(await go(w.manager, 'POST', '/api/jv', parcel({ projectId: w.projectId })), 422, 'NOT_A_DEVELOPMENT');
    for (const url of ['/api/jv', '/api/jv/summary', `/api/jv/${jv.id}`]) expect((await go(w.supervisor, 'GET', url)).statusCode, url).toBe(403);
  });

  it('pays an ungated tranche by a payment voucher: Dr 1400 JV deposit (project), Cr cash', async () => {
    const t = jv.tranches[0]!;
    await fails(await go(w.manager, 'POST', `/api/jv/tranches/${t.id}/pay`, { date: today, cashBankAccountId: w.A['1110'], amountPaise: 1 }), 403, 'FORBIDDEN');
    await fails(await go(w.accountant, 'POST', `/api/jv/tranches/${t.id}/pay`, { date: today, cashBankAccountId: w.A['1110'], amountPaise: 1_600_000_000 }), 422, 'TRANCHE_EXCEEDED');
    const p1 = await ok(await go(w.accountant, 'POST', `/api/jv/tranches/${t.id}/pay`, { date: today, cashBankAccountId: w.A['1110'], amountPaise: 1_000_000_000 }), 201);
    // The draft counts against the tranche: only ₹50 lakh is left to raise.
    await fails(await go(w.accountant, 'POST', `/api/jv/tranches/${t.id}/pay`, { date: today, cashBankAccountId: w.A['1110'], amountPaise: 600_000_000 }), 422, 'TRANCHE_EXCEEDED');
    await postVoucher(p1.voucherId);
    const v = await ok(await go(w.accountant, 'GET', `/api/vouchers/${p1.voucherId}`));
    expect(v.narration).toContain('Ramesh Meena, Suresh Meena');
    expect((await entryLines(w.db, v.journalEntryId)).map((l) => [l.code, l.debit, l.credit, l.projectId])).toEqual([
      ['1110', 0, 1_000_000_000, devProjectId],
      ['1400', 1_000_000_000, 0, devProjectId],
    ]);
    const detail = await ok(await go(w.accountant, 'GET', `/api/jv/${jv.id}`));
    expect(detail.tranches[0]).toMatchObject({ paidPaise: 1_000_000_000, state: 'overdue' });
    await fails(await go(w.manager, 'DELETE', `/api/jv/tranches/${t.id}`), 409, 'TRANCHE_HAS_PAYMENTS');
    await fails(await go(w.manager, 'PATCH', `/api/jv/tranches/${t.id}`, { name: 'Deposit 1', kind: 'deposit', amountPaise: 900_000_000 }), 422, 'BELOW_PAID');
  });

  it('a gated tranche waits for the approval to be signed off (documents, manager verify, owner approve)', async () => {
    const t = jv.tranches[1]!;
    await fails(await go(w.accountant, 'POST', `/api/jv/tranches/${t.id}/pay`, { date: today, cashBankAccountId: w.A['1110'], amountPaise: 1_000_000_000 }), 422, 'TRANCHE_GATED');
    const title = jv.approvals.find((a) => a.kind === 'title_search')!;
    await fails(await go(w.manager, 'POST', `/api/jv/approvals/${title.id}/submit`, {}), 422, 'NOT_GRANTED');
    await ok(await go(w.manager, 'PATCH', `/api/jv/approvals/${title.id}`, { authorityStatus: 'granted', authority: 'Adv. S. K. Verma', refNo: 'TS/2026/118', appliedOn: addDays(today, -40), grantedOn: addDays(today, -5) }));
    await fails(await go(w.manager, 'POST', `/api/jv/approvals/${title.id}/submit`, {}), 422, 'ATTACHMENT_REQUIRED');
    const up = await upload(w.app, w.manager, { docType: 'jv_approval', docId: title.id }, { filename: 'title-report.pdf', content: SAMPLE.pdf, contentType: 'application/pdf' });
    expect(up.statusCode, up.body).toBe(201);
    await fails(await go(w.accountant, 'POST', `/api/jv/approvals/${title.id}/submit`, {}), 403, 'FORBIDDEN');
    await ok(await go(w.manager, 'POST', `/api/jv/approvals/${title.id}/submit`, {}));
    await fails(await go(w.manager, 'PATCH', `/api/jv/approvals/${title.id}`, { notes: 'x' }), 409, 'NOT_EDITABLE');
    await fails(await go(w.accountant, 'POST', `/api/jv/approvals/${title.id}/verify`, {}), 403, 'FORBIDDEN');
    await ok(await go(w.manager2, 'POST', `/api/jv/approvals/${title.id}/verify`, {}));
    await fails(await go(w.manager, 'POST', `/api/jv/approvals/${title.id}/approve`, {}), 403, 'FORBIDDEN');
    const signed = await ok(await go(w.owner, 'POST', `/api/jv/approvals/${title.id}/approve`, {}));
    expect(signed).toMatchObject({ status: 'posted', docNo: `JVC/${FY}/00001`, authorityStatus: 'granted', fileCount: 1 });
    expect(signed.history.map((h: { action: string }) => h.action)).toEqual(['submit', 'verify', 'approve']);

    const paid = await ok(await go(w.accountant, 'POST', `/api/jv/tranches/${t.id}/pay`, { date: today, cashBankAccountId: w.A['1110'], amountPaise: 1_000_000_000 }), 201);
    expect(paid.voucherId).toBeTruthy();
  });

  it('revoking a sign-off (owner) gates later payouts again', async () => {
    const title = jv.approvals.find((a) => a.kind === 'title_search')!;
    await fails(await go(w.owner, 'POST', `/api/jv/approvals/${title.id}/cancel`, {}), 422, 'REASON_REQUIRED');
    const revoked = await ok(await go(w.owner, 'POST', `/api/jv/approvals/${title.id}/cancel`, { comment: 'Fresh encumbrance found' }));
    // The number stays on the item (history shows the revocation), to be reused when it is signed off again.
    expect(revoked).toMatchObject({ status: 'draft', docNo: `JVC/${FY}/00001` });
    const extra = await ok(await go(w.manager, 'POST', `/api/jv/${jv.id}/tranches`, { name: 'Top-up deposit', kind: 'deposit', amountPaise: 100_000_000, requires: ['title_search'] }), 201);
    const t = extra.tranches.at(-1);
    expect(t.blockedBy).toEqual(['title_search']);
    await fails(await go(w.accountant, 'POST', `/api/jv/tranches/${t.id}/pay`, { date: today, cashBankAccountId: w.A['1110'], amountPaise: 100_000_000 }), 422, 'TRANCHE_GATED');
    const removed = await ok(await go(w.manager, 'DELETE', `/api/jv/tranches/${t.id}`));
    expect(removed.tranches).toHaveLength(3);
  });

  it('the dual sign-off needs two people, and a revoked sign-off is given again under its own number', async () => {
    const title = jv.approvals.find((a) => a.kind === 'title_search')!;
    await ok(await go(w.manager, 'POST', `/api/jv/approvals/${title.id}/submit`, {}));
    await ok(await go(w.owner, 'POST', `/api/jv/approvals/${title.id}/verify`, {}));
    await fails(await go(w.owner, 'POST', `/api/jv/approvals/${title.id}/approve`, {}), 403, 'SAME_SIGNATORY');
    await ok(await go(w.owner, 'POST', `/api/jv/approvals/${title.id}/reject`, { comment: 'A manager signs first' }));
    await ok(await go(w.manager, 'POST', `/api/jv/approvals/${title.id}/submit`, {}));
    await ok(await go(w.manager2, 'POST', `/api/jv/approvals/${title.id}/verify`, {}));
    const signed = await ok(await go(w.owner, 'POST', `/api/jv/approvals/${title.id}/approve`, {}));
    expect(signed).toMatchObject({ status: 'posted', docNo: `JVC/${FY}/00001` });
    expect(signed.history.map((h: { action: string }) => h.action)).toEqual(['submit', 'verify', 'approve', 'cancel', 'submit', 'verify', 'reject', 'submit', 'verify', 'approve']);
  });

  it('flags approvals expiring within 60 days and expired ones', async () => {
    const rera = jv.approvals.find((a) => a.kind === 'rera')!;
    const diversion = jv.approvals.find((a) => a.kind === 'diversion')!;
    await ok(await go(w.manager, 'PATCH', `/api/jv/approvals/${rera.id}`, { authorityStatus: 'granted', grantedOn: addDays(today, -300), validUntil: addDays(today, 20) }));
    await ok(await go(w.manager, 'PATCH', `/api/jv/approvals/${diversion.id}`, { authorityStatus: 'granted', grantedOn: addDays(today, -400), validUntil: addDays(today, -1) }));
    await fails(await go(w.manager, 'PATCH', `/api/jv/approvals/${diversion.id}`, { validUntil: addDays(today, -500) }), 422, 'BAD_DATE');
    const d = await ok(await go(w.accountant, 'GET', `/api/jv/${jv.id}`));
    expect(d.approvals.find((a: { kind: string }) => a.kind === 'rera')).toMatchObject({ expiring: true, expired: false, daysLeft: 20 });
    expect(d.approvals.find((a: { kind: string }) => a.kind === 'diversion')).toMatchObject({ expiring: false, expired: true, daysLeft: -1 });
  });

  it('JV summary: parcels, tranches due in 30 days and overdue, approvals pending / expiring', async () => {
    await ok(await go(w.manager, 'POST', '/api/jv', parcel({ name: 'Ratibad 2 acre', status: 'negotiation', projectId: null, tranches: [] })), 201);
    const s = await ok(await go(w.accountant, 'GET', '/api/jv/summary'));
    expect(s.parcels).toMatchObject({ total: 2, active: 1, negotiation: 1 });
    expect(s.tranchesOverdue).toEqual({ count: 1, amountPaise: 500_000_000 });
    // Deposit 2 has a draft payment raised but nothing posted yet: still due.
    expect(s.tranchesDue30).toEqual({ count: 1, amountPaise: 1_000_000_000 });
    expect(s.approvals).toMatchObject({ expiring: 1, expired: 1, awaitingSignOff: 0 });
    expect(s.approvals.pending).toBe(19); // title search is signed off again above
    expect(s.money).toEqual({ scheduledPaise: 3_500_000_000, paidPaise: 1_000_000_000 });
    const list = await ok(await go(w.accountant, 'GET', '/api/jv'));
    expect(list[1]).toMatchObject({ code: `JVL/${FY}/00001`, overdueTranches: 1, dueTranches: 1, approvalsExpiring: 1, approvalsExpired: 1, landowners: ['Ramesh Meena', 'Suresh Meena'] });
  });
});
