import { afterAll, beforeAll, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { fyOf, MEASUREMENT_PREFIX } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { numberSeries } from '../db/schema/accounting.js';
import { measurementBooks, raBills, workOrders } from '../db/schema/contracts.js';
import { approvalActions, auditLog } from '../db/schema/documents.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld, card: { id: string; items: Array<{ id: string }> }, sequence = 0;
const date = todayIst();
const read = (r: { statusCode: number; body: string; json(): any }, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
const go = (actor: Signed, method: 'GET' | 'POST' | 'PATCH' | 'PUT', path: string, body?: unknown) => call(w.app, actor, method, path, body);
const step = (actor: Signed, type: string, id: string, action: string, comment?: string) => go(actor, 'POST', `/api/${type}/${id}/${action}`, comment ? { comment } : {});
beforeAll(async () => {
  w = await billWorld();
  read(await go(w.manager, 'PUT', `/api/contractors/${w.contractorId}/profile`, { model: 'sqft_rate', defaultRetentionBps: 0, tdsSection: null }));
  card = read(await go(w.accountant, 'POST', '/api/rate-cards', { contractorId: w.contractorId, title: 'Fictional concurrency rates', validFrom: date,
    items: [{ description: 'Fictional measured scope', uom: 'sqft', measureType: 'direct', ratePaise: 10000, gstBps: 0 }] }), 201);
}, 60_000);
afterAll(async () => { await w?.ctx.close(); });
async function issued() {
  let wo = read(await go(w.accountant, 'POST', '/api/work-orders', { contractorId: w.contractorId, projectId: w.projectId, rateCardId: card.id,
    contractModel: 'sqft_rate', title: 'Fictional concurrency order ' + ++sequence, woDate: date, retentionBps: 0,
    items: [{ rateItemId: card.items[0]!.id, qty: '10' }] }), 201);
  for (const [actor, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) wo = read(await step(actor, 'work-orders', wo.id, action));
  return wo;
}
const create = (wo: any, qty = '6') => go(w.supervisor, 'POST', '/api/measurements', { workOrderId: wo.id, mbDate: date,
  lines: [{ woItemId: wo.items[0].id, qty, location: 'Fictional north wall' }] });
async function submitted(wo: any, qty = '6') {
  const mb = read(await create(wo, qty), 201);
  read(await upload(w.app, w.supervisor, { docType: 'measurement', docId: mb.id }, { filename: 'fictional.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
  return read(await step(w.supervisor, 'measurements', mb.id, 'submit'));
}
const close = (id: string) => go(w.manager, 'POST', `/api/work-orders/${id}/close`, { reason: 'Fictional order finished' });
const createBill = (woId: string) => go(w.accountant, 'POST', '/api/ra-bills', { workOrderId: woId, billDate: date, contractorBillNo: 'FICTIONAL-' + sequence, advanceRecoveryPaise: 0, deductions: [] });
async function auditGate() {
  let ready!: () => void, release!: () => void;
  const locked = new Promise<void>(resolve => { ready = resolve; }), untilRelease = new Promise<void>(resolve => { release = resolve; });
  const holding = w.db.transaction(async tx => { await tx.execute(sql`lock table audit_log in share mode`); ready(); await untilRelease; });
  await locked;
  return async () => { release(); await holding; };
}
async function waitForAudit() {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const r = await w.db.execute<{ waiting: boolean }>(sql`select exists(select 1 from pg_locks where database=(select oid from pg_database where datname=current_database()) and relation='audit_log'::regclass and mode='RowExclusiveLock' and not granted) as waiting`);
    if (r.rows[0]!.waiting) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw Error('The first operation did not reach its audit write');
}
async function waitForContender() {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const r = await w.db.execute<{ count: number }>(sql`select count(*)::int as count from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`);
    if (r.rows[0]!.count >= 2) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw Error('The competing operation did not wait for the held transaction');
}
async function race<A, B>(first: () => Promise<A>, second: () => Promise<B>) {
  const release = await auditGate();
  const a = first(); let b: Promise<B> | undefined;
  try { await waitForAudit(); b = second(); await waitForContender(); }
  finally { await release(); }
  return Promise.all([a, b!]);
}
const series = () => w.db.select().from(numberSeries).where(and(eq(numberSeries.prefix, MEASUREMENT_PREFIX), eq(numberSeries.fy, fyOf(date))));

it('requires an excess reason when concurrent approvals together exceed the issued scope without consuming a second number', async () => {
  const wo = await issued(), a = await submitted(wo), b = await submitted(wo), before = await series();
  const [first, second] = await race(() => step(w.manager, 'measurements', a.id, 'approve'), () => step(w.manager, 'measurements', b.id, 'approve'));
  read(first); expect(read(second, 422).code).toBe('MB_EXCEEDS_CONTRACT');
  expect((await series())[0]!.next).toBe((before[0]?.next ?? 1) + 1);
  const unchanged = read(await go(w.supervisor, 'GET', '/api/measurements/' + b.id));
  expect(unchanged).toMatchObject({ status: 'submitted', docNo: null, verifiedAt: null });
  expect(unchanged.history.some((row: { action: string }) => row.action === 'approve')).toBe(false);
  const accepted = read(await step(w.manager, 'measurements', b.id, 'approve', 'Fictional additional scope measured and accepted'));
  expect(accepted).toMatchObject({ status: 'posted', abstract: [{ previousQty: '6.000', thisQty: '6.000', cumulativeQty: '12.000', exceeds: true }] });
  const audit = await w.db.select().from(auditLog).where(and(eq(auditLog.entityId, b.id), eq(auditLog.action, 'verify_excess')));
  expect(audit).toHaveLength(1);
});

it('refuses a measurement that starts while work-order closure is committing', async () => {
  const wo = await issued();
  const [closed, refused] = await race(() => close(wo.id), () => create(wo));
  read(closed); expect(read(refused, 409).code).toBe('WO_NOT_OPEN');
  expect(read(await go(w.accountant, 'GET', '/api/work-orders/' + wo.id)).workStatus).toBe('closed');
  expect(await w.db.select().from(measurementBooks).where(eq(measurementBooks.workOrderId, wo.id))).toEqual([]);
});

it('refuses closure when a measurement has already begun committing', async () => {
  const wo = await issued();
  const [created, refused] = await race(() => create(wo), () => close(wo.id));
  read(created, 201); expect(read(refused, 409).code).toBe('OPEN_MEASUREMENTS');
  expect(read(await go(w.accountant, 'GET', '/api/work-orders/' + wo.id)).workStatus).toBe('open');
});

it('does not build an RA bill from a measurement whose cancellation commits first', async () => {
  const wo = await issued(), mb = await submitted(wo);
  read(await step(w.manager, 'measurements', mb.id, 'approve'));
  const [cancelled, refused] = await race(() => step(w.owner, 'measurements', mb.id, 'cancel', 'Fictional work remeasured'), () => createBill(wo.id));
  read(cancelled); expect(read(refused, 422).code).toBe('NOTHING_TO_BILL');
  expect(await w.db.select().from(raBills).where(eq(raBills.workOrderId, wo.id))).toEqual([]);
  expect(read(await go(w.accountant, 'GET', '/api/measurements/' + mb.id))).toMatchObject({ status: 'cancelled', raBillId: null });
});

it('keeps an RA bill measurement hold when the bill creation commits before cancellation', async () => {
  const wo = await issued(), mb = await submitted(wo);
  read(await step(w.manager, 'measurements', mb.id, 'approve'));
  const [created, refused] = await race(() => createBill(wo.id), () => step(w.owner, 'measurements', mb.id, 'cancel', 'Fictional competing correction'));
  const bill = read(created, 201); expect(read(refused, 409).code).toBe('MB_BILLED');
  expect(read(await go(w.accountant, 'GET', '/api/measurements/' + mb.id))).toMatchObject({ status: 'posted', raBillId: bill.id });
});

async function heldAndUnheld() {
  const wo = await issued(), a = await submitted(wo, '3');
  read(await step(w.manager, 'measurements', a.id, 'approve'));
  const bill = read(await createBill(wo.id), 201);
  const b = await submitted(wo, '4'); read(await step(w.manager, 'measurements', b.id, 'approve'));
  return { wo, a, b, bill };
}
const patchBill = (bill: { id: string; updatedAt: string }) => w.app.inject({
  method: 'PATCH', url: '/api/ra-bills/' + bill.id,
  headers: { authorization: 'Bearer ' + w.accountant.token, 'if-match': JSON.stringify(bill.updatedAt) },
  payload: { notes: 'Fictional checked measurement update' },
});
it('refreshes an RA draft without attaching an unheld measurement whose cancellation commits first', async () => {
  const { a, b, bill } = await heldAndUnheld();
  const [cancelled, patched] = await race(() => step(w.owner, 'measurements', b.id, 'cancel', 'Fictional unheld work correction'), () => patchBill(bill));
  read(cancelled); const saved = read(patched);
  expect(saved.measurements.map((m: { id: string }) => m.id)).toEqual([a.id]);
  expect(saved.lines[0].thisQty).toBe('3.000');
  expect(saved.notes).toBe('Fictional checked measurement update');
  expect(read(await go(w.accountant, 'GET', '/api/measurements/' + b.id))).toMatchObject({ status: 'cancelled', raBillId: null });
  expect(read(await go(w.accountant, 'GET', '/api/measurements/' + a.id))).toMatchObject({ status: 'posted', raBillId: bill.id });
});
it('keeps both measurement holds when RA draft refresh commits before the unheld sheet cancellation', async () => {
  const { a, b, bill } = await heldAndUnheld();
  const [patched, refused] = await race(() => patchBill(bill), () => step(w.owner, 'measurements', b.id, 'cancel', 'Fictional competing correction'));
  const saved = read(patched); expect(read(refused, 409).code).toBe('MB_BILLED');
  expect(saved.measurements.map((m: { id: string }) => m.id).sort()).toEqual([a.id, b.id].sort());
  expect(saved.lines[0].thisQty).toBe('7.000');
  for (const mb of [a, b]) expect(read(await go(w.accountant, 'GET', '/api/measurements/' + mb.id))).toMatchObject({ status: 'posted', raBillId: bill.id });
});

async function orderClosureState(id: string) {
  return {
    order: await w.db.select().from(workOrders).where(eq(workOrders.id, id)),
    history: await w.db.select().from(approvalActions).where(eq(approvalActions.docId, id)).orderBy(approvalActions.id),
    audit: await w.db.select().from(auditLog).where(eq(auditLog.entityId, id)).orderBy(auditLog.id),
  };
}
async function verified(wo: Awaited<ReturnType<typeof issued>>) {
  const mb = await submitted(wo);
  return read(await step(w.manager, 'measurements', mb.id, 'approve'));
}
async function postedBill(woId: string) {
  let bill = read(await createBill(woId), 201);
  for (const [actor, action] of [
    [w.accountant, 'submit'],
    [w.manager, 'verify'],
    [w.owner, 'approve'],
  ] as const) {
    bill = read(await step(actor, 'ra-bills', bill.id, action));
  }
  return bill;
}
it('keeps a verified unbilled measurement billable instead of closing its work order', async () => {
  const wo = await issued(),
    mb = await verified(wo),
    before = await orderClosureState(wo.id);
  expect(mb).toMatchObject({ status: 'posted', raBillId: null });
  expect(read(await close(wo.id), 409).code).toBe('UNBILLED_MEASUREMENTS');
  expect(await orderClosureState(wo.id)).toEqual(before);
  const bill = read(await createBill(wo.id), 201);
  expect(bill.measurements.map((m: { id: string }) => m.id)).toEqual([mb.id]);
});
it('refuses closure after a queued verification commits without changing order revision or history', async () => {
  const wo = await issued(),
    mb = await submitted(wo),
    before = await orderClosureState(wo.id);
  const [accepted, refused] = await race(
    () => step(w.manager, 'measurements', mb.id, 'approve'),
    () => close(wo.id),
  );
  expect(read(accepted)).toMatchObject({ status: 'posted', raBillId: null });
  expect(read(refused, 409).code).toBe('UNBILLED_MEASUREMENTS');
  expect(await orderClosureState(wo.id)).toEqual(before);
});
it.each(['draft', 'submitted', 'verified'] as const)(
  'keeps open RA %s precedence when another verified sheet is unbilled',
  async (status) => {
    const { wo, bill, b } = await heldAndUnheld();
    if (status !== 'draft') read(await step(w.accountant, 'ra-bills', bill.id, 'submit'));
    if (status === 'verified') read(await step(w.manager, 'ra-bills', bill.id, 'verify'));
    const before = await orderClosureState(wo.id);
    expect(read(await go(w.accountant, 'GET', '/api/measurements/' + b.id))).toMatchObject({ status: 'posted', raBillId: null });
    expect(read(await close(wo.id), 409).code).toBe('OPEN_RA_BILL');
    expect(await orderClosureState(wo.id)).toEqual(before);
  },
);
it.each(['discarded', 'cancelled'] as const)('blocks closure when a %s RA bill releases verified measurements', async (status) => {
  const wo = await issued(),
    mb = await verified(wo);
  const bill = status === 'cancelled' ? await postedBill(wo.id) : read(await createBill(wo.id), 201);
  read(
    await step(
      status === 'cancelled' ? w.owner : w.accountant,
      'ra-bills',
      bill.id,
      status === 'cancelled' ? 'cancel' : 'discard',
      'Fictional bill withdrawn',
    ),
  );
  expect(read(await go(w.accountant, 'GET', '/api/measurements/' + mb.id))).toMatchObject({ status: 'posted', raBillId: null });
  const before = await orderClosureState(wo.id);
  expect(read(await close(wo.id), 409).code).toBe('UNBILLED_MEASUREMENTS');
  expect(await orderClosureState(wo.id)).toEqual(before);
});
it('allows closure after every verified measurement is held by a posted RA bill', async () => {
  const wo = await issued(),
    mb = await verified(wo),
    bill = await postedBill(wo.id);
  expect(read(await close(wo.id))).toMatchObject({ workStatus: 'closed' });
  expect(read(await go(w.accountant, 'GET', '/api/measurements/' + mb.id))).toMatchObject({ status: 'posted', raBillId: bill.id });
});
it('allows closure after the unbilled verified measurement is explicitly cancelled', async () => {
  const wo = await issued(),
    mb = await verified(wo);
  read(await step(w.owner, 'measurements', mb.id, 'cancel', 'Fictional invalid measurement withdrawn'));
  expect(read(await close(wo.id))).toMatchObject({ workStatus: 'closed' });
});

it('still permits a bill reversal after closure and exposes the released measurement for review', async () => {
  const wo = await issued(),
    mb = await verified(wo),
    bill = await postedBill(wo.id);
  read(await close(wo.id));
  read(await step(w.owner, 'ra-bills', bill.id, 'cancel', 'Fictional correction after closure'));
  const current = read(await go(w.accountant, 'GET', '/api/work-orders/' + wo.id));
  expect(current).toMatchObject({ workStatus: 'closed', measurements: [{ id: mb.id, status: 'posted', raBillId: null }] });
  expect(read(await createBill(wo.id), 409).code).toBe('WO_NOT_OPEN');
});
