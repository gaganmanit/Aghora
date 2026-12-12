import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { measurementBooks, raBillDeductions, raBills } from '../db/schema/contracts.js';
import { stockMovements } from '../db/schema/procurement.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';
let w: BillWorld;
let itemId: string;
let card: any;
let seq = 0;
const date = todayIst();
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
const go = (actor: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown, revision?: string) =>
  w.app.inject({
    method,
    url: path,
    headers: { authorization: 'Bearer ' + actor.token, ...(revision === undefined ? {} : { 'if-match': JSON.stringify(revision) }) },
    ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
  });
const action = (actor: Signed, type: string, id: string, step: string, revision?: string) =>
  go(actor, 'POST', `/api/${type}/${id}/${step}`, step === 'reject' ? { comment: 'Fictional correction requested' } : {}, revision);
const photo = (actor: Signed, type: string, id: string) =>
  upload(w.app, actor, { docType: type, docId: id }, { filename: 'fictional.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }).then((r) => ok(r, 201));
beforeAll(async () => {
  w = await billWorld();
  ok(
    await call(w.app, w.manager, 'PUT', `/api/contractors/${w.contractorId}/profile`, {
      model: 'sqft_rate',
      trades: 'Civil',
      defaultRetentionBps: 0,
      tdsSection: null,
    }),
  );
  itemId = ok(
    await call(w.app, w.accountant, 'POST', '/api/items', {
      code: 'RA-REV-SYNTHETIC',
      name: 'Fictional revision material',
      category: 'material',
      uom: 'bag',
      gstBps: 0,
    }),
    201,
  ).id;
  await w.db
    .insert(stockMovements)
    .values({
      projectId: w.projectId,
      itemId,
      date,
      type: 'GRN_IN',
      qty: '1000',
      unitCostPaise: 10000,
      valuePaise: 10000000,
      sourceType: 'opening',
      createdBy: w.owner.id,
    });
  card = ok(
    await call(w.app, w.accountant, 'POST', '/api/rate-cards', {
      contractorId: w.contractorId,
      title: 'Fictional revision rates',
      validFrom: date,
      items: [{ description: 'Fictional plaster work', uom: 'sqm', measureType: 'area', ratePaise: 100000, gstBps: 0 }],
    }),
    201,
  );
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});
async function recovery() {
  const d = ok(
    await go(w.manager, 'POST', '/api/wastage', {
      projectId: w.projectId,
      wastageDate: date,
      itemId,
      qty: '1',
      reason: 'handling',
      note: 'Fictional revision loss',
      contractorId: w.contractorId,
    }),
    201,
  );
  await photo(w.manager, 'wastage', d.id);
  ok(await action(w.manager, 'wastage', d.id, 'submit'));
  return ok(await action(w.owner, 'wastage', d.id, 'approve')).recovery;
}
async function measured(wo: any, length = '5') {
  const mb = ok(
    await go(w.supervisor, 'POST', '/api/measurements', {
      workOrderId: wo.id,
      mbDate: date,
      lines: [{ woItemId: wo.items[0].id, location: 'Fictional block', description: 'Fictional measured wall', length, height: '2' }],
    }),
    201,
  );
  await photo(w.supervisor, 'measurement', mb.id);
  ok(await action(w.supervisor, 'measurements', mb.id, 'submit'));
  ok(await action(w.manager, 'measurements', mb.id, 'approve'));
  return mb;
}
const linked = (id: string) => ({ kind: 'other', reason: 'Fictional linked loss', amountPaise: 1, recoveryId: id });
async function draft(extra: Record<string, unknown> = {}) {
  const wo = ok(
    await go(w.accountant, 'POST', '/api/work-orders', {
      contractorId: w.contractorId,
      projectId: w.projectId,
      rateCardId: card.id,
      contractModel: 'sqft_rate',
      title: 'Fictional revision order ' + ++seq,
      woDate: date,
      retentionBps: 0,
      items: [{ rateItemId: card.items[0].id, qty: '100' }],
    }),
    201,
  );
  for (const [actor, step] of [
    [w.accountant, 'submit'],
    [w.manager, 'verify'],
    [w.owner, 'approve'],
  ] as const)
    ok(await action(actor, 'work-orders', wo.id, step));
  const issued = ok(await go(w.accountant, 'GET', '/api/work-orders/' + wo.id));
  const mb = await measured(issued);
  const r = await recovery();
  const bill = ok(
    await go(w.accountant, 'POST', '/api/ra-bills', {
      workOrderId: wo.id,
      billDate: date,
      contractorBillNo: 'FICTIONAL/' + seq,
      advanceRecoveryPaise: 0,
      notes: 'Original fictional notes',
      deductions: [linked(r.id)],
      ...extra,
    }),
    201,
  );
  return { bill, wo: issued, mb, recovery: r };
}
const get = (b: { id: string }) => go(w.accountant, 'GET', '/api/ra-bills/' + b.id).then((r) => ok(r));
const patch = (b: { id: string }, body: unknown, revision?: string, actor = w.accountant) => go(actor, 'PATCH', '/api/ra-bills/' + b.id, body, revision);
const step = (b: { id: string }, name: string, revision?: string, actor = w.accountant) => action(actor, 'ra-bills', b.id, name, revision);
async function gate() {
  let ready!: () => void, open!: () => void;
  const entered = new Promise<void>((r) => {
    ready = r;
  });
  const free = new Promise<void>((r) => {
    open = r;
  });
  const holding = w.db.transaction(async (tx) => {
    await tx.execute(sql`lock table audit_log in share mode`);
    ready();
    await free;
  });
  await entered;
  return async () => {
    open();
    await holding;
  };
}
async function waiting(n: number) {
  const until = Date.now() + 3500;
  while (Date.now() < until) {
    const r = await w.db.execute<{ n: number }>(
      sql`select count(*)::int as n from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`,
    );
    if (r.rows[0]!.n >= n) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('Competing RA requests did not reach fixture locks');
}
async function deductions(id: string) {
  return w.db.select().from(raBillDeductions).where(eq(raBillDeductions.raBillId, id));
}
async function sheets(woId: string) {
  return w.db.select().from(measurementBooks).where(eq(measurementBooks.workOrderId, woId));
}
async function editCount(id: string) {
  return (await w.db.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity='ra_bills' and entity_id=${id} and action='update'`))
    .rows[0]!.n;
}
async function held(recoveryId: string) {
  return ok(await go(w.accountant, 'GET', '/api/wastage/recoverable?contractorId=' + w.contractorId)).recoveries.find((r: any) => r.id === recoveryId)?.heldBy;
}

it('allows one conditional edit and preserves the winning linked hold when the older writer waits', async () => {
  const { bill, wo, recovery: original } = await draft(),
    replacement = await recovery(),
    priorSheets = await sheets(wo.id),
    release = await gate();
  const first = patch(bill, { notes: 'Winning revised bill', deductions: [linked(replacement.id)] }, bill.updatedAt);
  let second: ReturnType<typeof patch> | undefined;
  try {
    await waiting(1);
    second = patch(bill, { notes: 'Older overwritten bill', deductions: [linked(original.id)] }, bill.updatedAt);
    await waiting(2);
  } finally {
    await release();
  }
  const saved = ok(await first);
  expect(ok(await second!, 409).code).toBe('RA_BILL_CHANGED');
  expect(await get(bill)).toMatchObject({
    notes: saved.notes,
    updatedAt: saved.updatedAt,
    deductions: saved.deductions,
    deductionsPaise: saved.deductionsPaise,
  });
  expect(await held(original.id)).toBeNull();
  expect(await held(replacement.id)).toMatchObject({ raBillId: bill.id });
  expect((await sheets(wo.id)).map(({ id, raBillId }) => ({ id, raBillId }))).toEqual(priorSheets.map(({ id, raBillId }) => ({ id, raBillId })));
  expect(await editCount(bill.id)).toBe(1);
});
it('does not attach newly verified measurements when a stale PATCH is refused', async () => {
  const { bill, wo, mb } = await draft();
  const saved = ok(await patch(bill, { notes: 'Acknowledged version' }, bill.updatedAt));
  const newer = await measured(wo, '3');
  expect(ok(await patch(bill, { notes: 'Stale refresh' }, bill.updatedAt), 409).code).toBe('RA_BILL_CHANGED');
  const current = await get(bill);
  expect(current.updatedAt).toBe(saved.updatedAt);
  expect(current.measurements.map((m: any) => m.id)).toEqual([mb.id]);
  expect((await sheets(wo.id)).find((m) => m.id === newer.id)?.raBillId).toBeNull();
  expect(await editCount(bill.id)).toBe(1);
});
it('rolls back stale submission without replacing child rows, history or measurement holds', async () => {
  const { bill, wo } = await draft(),
    release = await gate();
  const editing = patch(bill, { notes: 'Current negotiated notes' }, bill.updatedAt);
  let submitting: ReturnType<typeof step> | undefined;
  try {
    await waiting(1);
    submitting = step(bill, 'submit', bill.updatedAt);
    await waiting(2);
  } finally {
    await release();
  }
  const saved = ok(await editing);
  const beforeRows = await deductions(bill.id),
    beforeSheets = await sheets(wo.id);
  expect(ok(await submitting!, 409).code).toBe('RA_BILL_CHANGED');
  const current = await get(bill);
  expect(current).toMatchObject({
    status: 'draft',
    notes: saved.notes,
    updatedAt: saved.updatedAt,
    docNo: null,
    history: [],
    deductions: saved.deductions,
    measurements: saved.measurements,
  });
  expect(await deductions(bill.id)).toEqual(beforeRows);
  expect(await sheets(wo.id)).toEqual(beforeSheets);
  expect(await editCount(bill.id)).toBe(1);
});
it('keeps NOT_EDITABLE precedence when submission wins before an older draft save', async () => {
  const { bill } = await draft(),
    release = await gate();
  const submitting = step(bill, 'submit', bill.updatedAt);
  let editing: ReturnType<typeof patch> | undefined;
  try {
    await waiting(1);
    editing = patch(bill, { notes: 'Old draft' }, bill.updatedAt);
    await waiting(2);
  } finally {
    await release();
  }
  ok(await submitting);
  expect(ok(await editing!, 409).code).toBe('NOT_EDITABLE');
  expect(await editCount(bill.id)).toBe(0);
});
it('retains headerless legacy edits and submit compatibility', async () => {
  const { bill } = await draft();
  const saved = ok(await patch(bill, { notes: 'Legacy edit' }));
  expect(ok(await step(bill, 'submit')).status).toBe('submitted');
  expect(saved.notes).toBe('Legacy edit');
});
it('keeps missing, creator and ordinary validation precedence for conditional requests', async () => {
  const { bill } = await draft(),
    stale = '2020-01-01T00:00:00.000Z';
  expect(ok(await patch({ id: '00000000-0000-4000-8000-000000000000' }, { notes: 'Missing' }, stale), 404).code).toBe('DOC_NOT_FOUND');
  expect(ok(await patch(bill, { notes: 'Other writer' }, stale, w.owner), 403).code).toBe('FORBIDDEN');
  expect(ok(await patch(bill, { billDate: '2099-01-01' }, stale), 422).code).toBe('FUTURE_DATE');
  const noInvoice = await draft({ contractorBillNo: null });
  expect(ok(await step(noInvoice.bill, 'submit', stale), 422).code).toBe('CONTRACTOR_BILL_NO_REQUIRED');
  expect((await get(bill)).updatedAt).toBe(bill.updatedAt);
});
it('preserves ordinary non-creator submit refusal instead of returning a version conflict', async () => {
  const { bill } = await draft();
  const legacy = await step(bill, 'submit', undefined, w.manager),
    conditional = await step(bill, 'submit', '2020-01-01T00:00:00.000Z', w.manager);
  expect(legacy.statusCode).toBe(403);
  expect(conditional.statusCode).toBe(403);
  expect(conditional.json().code).toBe(legacy.json().code);
});
it.each(['PATCH', 'submit'] as const)('rejects malformed %s If-Match headers without replacing saved work', async (kind) => {
  const { bill } = await draft();
  const result = await w.app.inject({
    method: kind === 'PATCH' ? 'PATCH' : 'POST',
    url: '/api/ra-bills/' + bill.id + (kind === 'submit' ? '/submit' : ''),
    headers: { authorization: 'Bearer ' + w.accountant.token, 'if-match': 'unquoted-revision' },
    payload: kind === 'PATCH' ? { notes: 'Bad header' } : {},
  });
  expect(ok(result, 400).code).toBe('VALIDATION');
  expect(await get(bill)).toMatchObject({
    status: 'draft',
    notes: bill.notes,
    updatedAt: bill.updatedAt,
    deductions: bill.deductions,
    measurements: bill.measurements,
  });
});
it('advances versions through future-clock saves, submit recalculation and workflow transitions', async () => {
  const { bill } = await draft(),
    future = new Date(Date.now() + 60000);
  await w.db.update(raBills).set({ updatedAt: future }).where(eq(raBills.id, bill.id));
  const saved = ok(await patch(bill, { notes: 'Clock corrected' }, future.toISOString()));
  expect(Date.parse(saved.updatedAt)).toBeGreaterThan(future.getTime());
  const submitted = ok(await step(bill, 'submit', saved.updatedAt));
  expect(Date.parse(submitted.updatedAt)).toBeGreaterThan(Date.parse(saved.updatedAt));
  const returned = ok(await step(bill, 'reject', undefined, w.owner));
  expect(Date.parse(returned.updatedAt)).toBeGreaterThan(Date.parse(submitted.updatedAt));
  expect(ok(await patch(bill, { notes: 'Older review' }, saved.updatedAt), 409).code).toBe('RA_BILL_CHANGED');
  ok(await patch(bill, { notes: 'Current reviewed edit' }, returned.updatedAt));
});
