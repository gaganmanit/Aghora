import { afterEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { evaluateEscalations } from '../alerts/escalations.js';
import { todayIst } from '../approvals/workflow.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { escalationTickets } from '../db/schema/alerts.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { projects } from '../db/schema/masters.js';
import { addDays } from '../sales/common.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

/**
 * Pass 11, 2.6 (research J2): a land payment made before the ERP, entered as a row of the opening's
 * JV tranches section. Names are fictional.
 */

const today = todayIst();
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const fails = (res: { statusCode: number; body: string }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(JSON.parse(res.body).code).toBe(code);
};

interface World extends BillWorld {
  devProjectId: string;
  jv: { id: string; tranches: Array<{ id: string }> };
  proof: string;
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
  const [p] = await w.db
    .insert(projects)
    .values({ code: 'JV-OB', name: 'Fictional land project', type: 'development', siteAddress: 'Fictional road', stateCode: '23' })
    .returning({ id: projects.id });
  // The land advance of ₹5,00,000 fell due ten days ago, before the books started.
  const jv = ok(
    await call(w.app, w.manager, 'POST', '/api/jv', {
      name: 'Fictional parcel', village: 'Fictional village', tehsil: 'Huzur', district: 'Bhopal', khasraNos: '12/1',
      areaSqft: '43560', shareModel: 'area', ownerShareBps: 4000, depositPaise: 0, advancePaise: 50_000_000,
      agreementDate: addDays(today, -60), status: 'active', projectId: p!.id,
      landowners: [{ name: 'Fictional Meena', shareBps: 10000 }],
      tranches: [{ name: 'Advance on signing', kind: 'advance', amountPaise: 50_000_000, dueDate: addDays(today, -10) }],
    }),
    201,
  );
  const [proof] = await w.db
    .insert(dmsDocuments)
    .values({ title: 'Old cheque counterfoil 004512 (fictional)', category: 'jv_land', projectId: p!.id, createdBy: w.owner.id })
    .returning({ id: dmsDocuments.id });
  const partner = ok(await call(w.app, w.owner, 'POST', '/api/parties', { type: 'partner', name: 'Mr C. Rao (fictional)', profitShareBps: 10_000 }), 201);
  const opening = ok(await call(w.app, w.accountant, 'POST', '/api/opening-balances', { asOf: today, requestId: crypto.randomUUID() }), 201);
  current = { ...w, devProjectId: p!.id, jv, proof: proof!.id, partner: partner.id, openingId: opening.opening.id };
  return current;
}

async function putSection(w: World, section: string, rows: unknown[], user: Signed = w.accountant) {
  const now = ok(await call(w.app, w.accountant, 'GET', '/api/opening-balances/current'));
  return call(w.app, user, 'PUT', `/api/opening-balances/${w.openingId}/sections/${section}`, { rows, expectedRevision: now.opening.updatedAt });
}

/** A JV tranches row as the screen sends it: the agreement's project and the amount paid. */
function trancheRow(w: World, amount: number, o: { reference?: string; paidOn?: string; proof?: string } = {}) {
  return {
    projectId: w.devProjectId,
    debitPaise: amount,
    docNo: o.reference ?? 'Cheque 004512',
    docDate: o.paidOn ?? addDays(today, -40),
    ref: { trancheId: w.jv.tranches[0]!.id, paidOn: o.paidOn ?? addDays(today, -40), reference: o.reference ?? 'Cheque 004512', proofDocumentId: o.proof ?? w.proof },
  };
}

/** The partner's capital balances the land payment: the money left the bank before the books. */
async function balanceAndPost(w: World, credit: number) {
  const [capital] = await w.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.name, 'Mr C. Rao (fictional) Capital'));
  expect(capital).toBeDefined();
  ok(await putSection(w, 'partners', [{ partyId: w.partner, creditPaise: credit, ref: { ledger: 'capital' } }]));
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    ok(await call(w.app, user, 'POST', `/api/opening-balances/${w.openingId}/${action}`));
  }
}

const tickets = (w: World, trancheId: string) =>
  w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'jv_tranche_due'), eq(escalationTickets.entityId, trancheId)));

describe('a land payment made before the ERP (Pass 11, 2.6)', () => {
  it('₹5,00,000 paid before the ERP clears the tranche and its ticket', async () => {
    const w = await world();
    const t = w.jv.tranches[0]!;
    await evaluateEscalations(w.db, new Date());
    expect(await tickets(w, t.id)).toEqual([expect.objectContaining({ status: 'open' })]);

    ok(await putSection(w, 'jv_tranches', [trancheRow(w, 50_000_000)]));
    // In approval, the row is pending: nothing more can be paid, and the tranche is not yet paid.
    const waiting = ok(await call(w.app, w.accountant, 'GET', `/api/jv/${w.jv.id}`));
    expect(waiting.tranches[0]).toMatchObject({ paidPaise: 0, pendingPaise: 50_000_000, beforeErp: { reference: 'Cheque 004512', paidOn: addDays(today, -40), posted: false } });

    await balanceAndPost(w, 50_000_000);
    const jv = ok(await call(w.app, w.accountant, 'GET', `/api/jv/${w.jv.id}`));
    expect(jv.tranches[0]).toMatchObject({ paidPaise: 50_000_000, pendingPaise: 0, state: 'paid', beforeErp: { reference: 'Cheque 004512', posted: true } });
    expect(jv.tranches[0].beforeErp.openingNo).toMatch(/^OB\//);

    await evaluateEscalations(w.db, new Date());
    expect(await tickets(w, t.id)).toEqual([expect.objectContaining({ status: 'resolved' })]);
  });

  it('no bank line comes from the row', async () => {
    const w = await world();
    ok(await putSection(w, 'jv_tranches', [trancheRow(w, 20_000_000)]));
    await balanceAndPost(w, 20_000_000);
    const [entry] = await w.db.select().from(journalEntries).where(eq(journalEntries.sourceType, 'opening_balance'));
    const lines = await w.db
      .select({ code: accounts.code, isCashBank: accounts.isCashBank, debit: journalLines.debitPaise, credit: journalLines.creditPaise, projectId: journalLines.projectId })
      .from(journalLines)
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
      .where(eq(journalLines.entryId, entry!.id));
    expect(lines.filter((l) => l.isCashBank)).toEqual([]);
    const debits = lines.filter((l) => l.debit > 0);
    expect(debits).toEqual([{ code: '1410', isCashBank: false, debit: 20_000_000, credit: 0, projectId: w.devProjectId }]);
  });

  it('once per tranche', async () => {
    const w = await world();
    fails(await putSection(w, 'jv_tranches', [trancheRow(w, 20_000_000), trancheRow(w, 10_000_000, { reference: 'Cheque 004513' })]), 409, 'TRANCHE_BEFORE_ERP_EXISTS');
    // More than the tranche, and a proof not filed on the project, are refused too.
    fails(await putSection(w, 'jv_tranches', [trancheRow(w, 60_000_000)]), 422, 'TRANCHE_EXCEEDED');
    const [elsewhere] = await w.db
      .insert(dmsDocuments)
      .values({ title: 'A paper on another project (fictional)', category: 'project', projectId: w.projectId, createdBy: w.owner.id })
      .returning({ id: dmsDocuments.id });
    fails(await putSection(w, 'jv_tranches', [trancheRow(w, 20_000_000, { proof: elsewhere!.id })]), 422, 'BEFORE_ERP_NEEDS_PROOF');
    ok(await putSection(w, 'jv_tranches', [trancheRow(w, 20_000_000)]));
  });

  it('supervisor gets 403', async () => {
    const w = await world();
    fails(await putSection(w, 'jv_tranches', [trancheRow(w, 20_000_000)], w.supervisor), 403, 'FORBIDDEN');
  });
});
