import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry } from '../accounting/posting.js';
import { todayIst } from '../approvals/workflow.js';
import { billJournalLines } from '../bills/purchase.js';
import { journalEntries, numberSeries } from '../db/schema/accounting.js';
import { purchaseBillLines, purchaseBills } from '../db/schema/bills.js';
import { approvalActions, auditLog } from '../db/schema/documents.js';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, entryLines, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';
let w: BillWorld,
  grniId: string,
  sequence = 0;
const date = todayIst();
const read = (r: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
const go = (actor: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, actor, method, path, body);
beforeAll(async () => {
  w = await billWorld();
  grniId = (await systemAccount(w.db, '2170')).id;
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});
async function received() {
  const n = ++sequence;
  const vendor = read(
    await go(w.accountant, 'POST', '/api/parties', { type: 'vendor', name: 'Fictional project-linked supplier ' + n, stateCode: '23' }),
    201,
  );
  await w.db.update(parties).set({ verificationStatus: 'verified' }).where(eq(parties.id, vendor.id));
  const item = read(
    await go(w.accountant, 'POST', '/api/items', {
      code: 'PROJECT-LINK-' + n,
      name: 'Fictional site-specific cement ' + n,
      category: 'material',
      uom: 'bag',
      gstBps: 1800,
    }),
    201,
  );
  read(
    await go(w.accountant, 'POST', '/api/vendor-items', {
      vendorId: vendor.id,
      itemId: item.id,
      ratePaise: 1000,
      gstBps: 1800,
      preferredRank: 1,
      validFrom: date,
    }),
    201,
  );
  let po = read(
    await go(w.accountant, 'POST', '/api/purchase-orders', {
      vendorId: vendor.id,
      projectId: w.projectId,
      poDate: date,
      lines: [{ itemId: item.id, qty: '60', ratePaise: 1000, gstBps: 1800 }],
    }),
    201,
  );
  for (const [actor, action] of [
    [w.accountant, 'submit'],
    [w.manager, 'verify'],
    [w.owner, 'approve'],
  ] as const)
    po = read(await go(actor, 'POST', '/api/purchase-orders/' + po.id + '/' + action, {}));
  const draft = read(
    await go(w.supervisor, 'POST', '/api/grns', {
      purchaseOrderId: po.id,
      grnDate: date,
      lines: [{ poLineId: po.lines[0].id, receivedQty: '60' }],
    }),
    201,
  );
  const receipt = read(await go(w.supervisor, 'POST', '/api/grns/' + draft.id + '/submit', {}));
  return { vendor, po, receipt };
}
type Case = Awaited<ReturnType<typeof received>>;
function payload(c: Case, projectId: string | null = null, qty = '60') {
  return {
    partyId: c.vendor.id,
    projectId: w.projectId,
    billNo: 'FICTIONAL-PROJECT-' + sequence,
    billDate: date,
    placeOfSupply: '23',
    purchaseOrderId: c.po.id,
    lines: [
      {
        description: 'Fictional received cement',
        accountId: grniId,
        projectId,
        qty,
        unit: 'bag',
        ratePaise: 1000,
        gstBps: 1800,
        itcEligible: true,
        poLineId: c.po.lines[0].id,
      },
    ],
  };
}
const get = (id: string) => go(w.accountant, 'GET', '/api/purchase-bills/' + id).then((r) => read(r));
const create = (c: Case, projectId: string | null = null, qty = '60') =>
  go(w.accountant, 'POST', '/api/purchase-bills', payload(c, projectId, qty));
async function state(c: Case) {
  return {
    header: await w.db.select().from(purchaseBills).where(eq(purchaseBills.purchaseOrderId, c.po.id)).orderBy(purchaseBills.id),
    lines: await w.db
      .select()
      .from(purchaseBillLines)
      .where(eq(purchaseBillLines.poLineId, c.po.lines[0].id))
      .orderBy(purchaseBillLines.id),
    billable: read(await go(w.accountant, 'GET', '/api/purchase-orders/' + c.po.id + '/billable')),
    audit: await w.db.select().from(auditLog).orderBy(auditLog.id),
    history: await w.db.select().from(approvalActions).orderBy(approvalActions.id),
    entries: await w.db.select().from(journalEntries).orderBy(journalEntries.id),
    series: await w.db.select().from(numberSeries).orderBy(numberSeries.prefix, numberSeries.fy),
  };
}
async function photo(id: string) {
  read(
    await upload(
      w.app,
      w.accountant,
      { docType: 'purchase_bill', docId: id },
      { filename: 'fictional-bill.pdf', content: SAMPLE.pdf, contentType: 'application/pdf' },
    ),
    201,
  );
}
async function post(id: string) {
  await photo(id);
  let bill;
  for (const [actor, action] of [
    [w.accountant, 'submit'],
    [w.manager, 'verify'],
    [w.owner, 'approve'],
  ] as const)
    bill = read(await go(actor, 'POST', '/api/purchase-bills/' + id + '/' + action, {}));
  return bill!;
}
async function grniBalance(c: Case, projectId: string) {
  const result = await w.db.execute<{ net: string }>(
    sql`select coalesce(sum(debit_paise-credit_paise),0)::text as net from journal_lines where account_id=${grniId} and party_id=${c.vendor.id} and project_id=${projectId}`,
  );
  return Number(result.rows[0]!.net);
}
it('refuses a linked line on another site before allocating a bill, billed quantity or audit', async () => {
  const c = await received(),
    before = await state(c);
  expect(read(await create(c, w.otherProjectId), 422).code).toBe('PO_LINE_PROJECT_MISMATCH');
  expect(await state(c)).toEqual(before);
});
it('retains the saved bill and quantity reservation when a patch moves its PO line to another site', async () => {
  const c = await received(),
    bill = read(await create(c, null, '10'), 201),
    before = await state(c);
  expect(
    read(await go(w.accountant, 'PATCH', '/api/purchase-bills/' + bill.id, { lines: payload(c, w.otherProjectId, '40').lines }), 422).code,
  ).toBe('PO_LINE_PROJECT_MISMATCH');
  expect(await state(c)).toEqual(before);
  expect((await get(bill.id)).lines[0]).toMatchObject({ qty: '10.000', projectId: null });
});
it.each(['draft', 'verified'] as const)(
  'refuses a legacy %s bill with a linked foreign-site line without any new posting or audit',
  async (status) => {
    const c = await received(),
      bill = read(await create(c), 201);
    await photo(bill.id);
    // A previous release admitted this line. Assemble its existing stored state without changing any posted child or trigger.
    await w.db.update(purchaseBillLines).set({ projectId: w.otherProjectId }).where(eq(purchaseBillLines.billId, bill.id));
    if (status === 'verified') await w.db.update(purchaseBills).set({ status: 'verified' }).where(eq(purchaseBills.id, bill.id));
    const before = await state(c);
    expect((await get(bill.id)).match.status).toBe('matched');
    const response = await go(
      status === 'draft' ? w.accountant : w.owner,
      'POST',
      '/api/purchase-bills/' + bill.id + (status === 'draft' ? '/submit' : '/approve'),
      { comment: 'A mismatch comment must not move received goods to a different site' },
    );
    const refusal = read(response, 422);
    expect(refusal.code).toBe('PO_LINE_PROJECT_MISMATCH');
    // Code check 14 Dec, M-1: the accountant must know what to do with a bill verified before this check.
    const [line] = (await w.db.execute<{ a: string; b: string }>(sql`select (select name from projects where id = ${w.otherProjectId}) as a, (select name from projects where id = ${w.projectId}) as b`)).rows;
    expect(refusal.message).toContain(`Line 1 is charged to ${line!.a}, but its purchase order is for ${line!.b}`);
    if (status === 'verified') expect(refusal.message).toContain('Send this bill back to draft');
    expect(await state(c)).toEqual(before);
  },
);
it.each(['inherit', 'explicit'] as const)(
  'clears the received site for an %s same-project PO line and preserves bill reversal',
  async (mode) => {
    const c = await received(),
      bill = read(await create(c, mode === 'explicit' ? w.projectId : null), 201);
    const posted = await post(bill.id),
      original = await entryLines(w.db, posted.journalEntryId);
    expect(await grniBalance(c, w.projectId)).toBe(0);
    expect(await grniBalance(c, w.otherProjectId)).toBe(0);
    expect(original.find((l) => l.code === '2170')).toMatchObject({ debit: 60000, credit: 0, projectId: w.projectId });
    expect(
      read(
        await go(w.owner, 'POST', '/api/purchase-bills/' + bill.id + '/cancel', { comment: 'Fictional supplier invoice withdrawn', date }),
      ).status,
    ).toBe('cancelled');
    expect(await entryLines(w.db, posted.journalEntryId)).toEqual(original);
    expect(await grniBalance(c, w.projectId)).toBe(-60000);
    expect(read(await go(w.accountant, 'GET', '/api/purchase-orders/' + c.po.id + '/billable')).lines[0].billableQty).toBe('60.000');
  },
);
it('preserves independent unlinked project charges on a bill that clears a PO at its own site', async () => {
  const c = await received(),
    body = payload(c);
  const extra = {
    description: 'Fictional separate site service',
    accountId: w.A['5100'],
    projectId: w.otherProjectId,
    qty: '1',
    unit: 'service',
    ratePaise: 5000,
    gstBps: 1800,
    itcEligible: true,
    poLineId: null,
  };
  const bill = read(await go(w.accountant, 'POST', '/api/purchase-bills', { ...body, lines: [...body.lines, extra] }), 201);
  const posted = await post(bill.id),
    lines = await entryLines(w.db, posted.journalEntryId);
  expect(lines.find((l) => l.code === '5100')).toMatchObject({ debit: 5000, projectId: w.otherProjectId });
  expect(await grniBalance(c, w.projectId)).toBe(0);
  expect(await grniBalance(c, w.otherProjectId)).toBe(0);
});
it('still reverses an already-posted legacy wrong-site bill without rewriting its original journal', async () => {
  const c = await received(),
    bill = read(await create(c), 201);
  await w.db.update(purchaseBillLines).set({ projectId: w.otherProjectId }).where(eq(purchaseBillLines.billId, bill.id));
  const legacy = await get(bill.id);
  const posted = await w.db.transaction(async (tx) => {
    const entry = await postEntry(
      tx,
      {
        date,
        narration: 'Fictional legacy wrong-site invoice',
        sourceType: 'purchase_bill',
        sourceId: bill.id,
        prefix: 'PB',
        lines: await billJournalLines(tx, legacy),
      },
      w.owner,
    );
    await tx
      .update(purchaseBills)
      .set({ status: 'posted', docNo: entry.entryNo, journalEntryId: entry.entryId })
      .where(eq(purchaseBills.id, bill.id));
    return entry;
  });
  const original = await entryLines(w.db, posted.entryId);
  expect(await grniBalance(c, w.otherProjectId)).toBe(60000);
  read(await go(w.owner, 'POST', '/api/purchase-bills/' + bill.id + '/cancel', { comment: 'Fictional historical site correction', date }));
  expect(await entryLines(w.db, posted.entryId)).toEqual(original);
  expect(await grniBalance(c, w.otherProjectId)).toBe(0);
});
