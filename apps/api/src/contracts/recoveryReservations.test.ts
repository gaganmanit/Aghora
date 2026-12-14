import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { and, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { raBillDeductions, raBills } from '../db/schema/contracts.js';
import { todayIst } from '../approvals/workflow.js';
import { stockMovements } from '../db/schema/procurement.js';
import { billWorld, call, entryLines, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

// billWorld creates and drops its own random database using the standard test configuration.
let w: BillWorld;
let itemId: string;
let card: { id: string; items: Array<{ id: string }> };
let seq = 0;
const date = todayIst();
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
const go = (actor: Signed, method: 'GET' | 'POST' | 'PATCH' | 'PUT', path: string, body?: unknown) => call(w.app, actor, method, path, body);
const act = (actor: Signed, type: string, id: string, action: string) =>
  go(actor, 'POST', `/api/${type}/${id}/${action}`, action === 'cancel' ? { comment: 'Fictional reservation cancellation' } : {});
const photo = (actor: Signed, docType: string, docId: string) =>
  upload(w.app, actor, { docType, docId }, { filename: 'fictional-site.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }).then((r) => ok(r, 201));
beforeAll(async () => {
  w = await billWorld();
  ok(await go(w.owner, 'PUT', `/api/users/${w.supervisor.id}/projects`, { projectIds: [w.projectId, w.otherProjectId] }));
  ok(
    await go(w.manager, 'PUT', `/api/contractors/${w.contractorId}/profile`, { model: 'sqft_rate', trades: 'Civil', defaultRetentionBps: 0, tdsSection: null }),
  );
  itemId = ok(
    await go(w.accountant, 'POST', '/api/items', {
      code: 'RA-RESERVE-SYNTHETIC',
      name: 'Fictional recovery material',
      category: 'material',
      uom: 'bag',
      gstBps: 0,
    }),
    201,
  ).id;
  for (const projectId of [w.projectId, w.otherProjectId])
    await w.db
      .insert(stockMovements)
      .values({
        projectId,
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
    await go(w.accountant, 'POST', '/api/rate-cards', {
      contractorId: w.contractorId,
      title: 'Fictional reservation rates',
      validFrom: date,
      items: [{ description: 'Fictional plaster work', uom: 'sqm', measureType: 'area', ratePaise: 100000, gstBps: 0 }],
    }),
    201,
  );
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});
async function readyOrder(projectId = w.projectId) {
  const wo = ok(
    await go(w.accountant, 'POST', '/api/work-orders', {
      contractorId: w.contractorId,
      projectId,
      rateCardId: card.id,
      contractModel: 'sqft_rate',
      title: 'Fictional order ' + ++seq,
      woDate: date,
      retentionBps: 0,
      items: [{ rateItemId: card.items[0]!.id, qty: '100' }],
    }),
    201,
  );
  for (const [actor, action] of [
    [w.accountant, 'submit'],
    [w.manager, 'verify'],
    [w.owner, 'approve'],
  ] as const)
    ok(await act(actor, 'work-orders', wo.id, action));
  const issued = ok(await go(w.accountant, 'GET', '/api/work-orders/' + wo.id));
  const mb = ok(
    await go(w.supervisor, 'POST', '/api/measurements', {
      workOrderId: wo.id,
      mbDate: date,
      lines: [{ woItemId: issued.items[0].id, location: 'Fictional site', description: 'Fictional wall', length: '5', height: '2' }],
    }),
    201,
  );
  await photo(w.supervisor, 'measurement', mb.id);
  ok(await act(w.supervisor, 'measurements', mb.id, 'submit'));
  ok(await act(w.manager, 'measurements', mb.id, 'approve'));
  return wo;
}
async function recovery(projectId = w.projectId) {
  const d = ok(
    await go(w.manager, 'POST', '/api/wastage', {
      projectId,
      wastageDate: date,
      itemId,
      qty: '1',
      reason: 'handling',
      note: 'Fictional recovery hold',
      contractorId: w.contractorId,
    }),
    201,
  );
  await photo(w.manager, 'wastage', d.id);
  ok(await act(w.manager, 'wastage', d.id, 'submit'));
  return ok(await act(w.owner, 'wastage', d.id, 'approve')).recovery;
}
const deduction = (recoveryId: string) => ({ kind: 'other', reason: 'Fictional linked loss', amountPaise: 1, recoveryId });
const manual = { kind: 'penalty', reason: 'Original fictional deduction', amountPaise: 1234 };
function create(wo: { id: string }, recoveryIds: string[] = [], other: Record<string, unknown> = {}) {
  return go(w.accountant, 'POST', '/api/ra-bills', {
    workOrderId: wo.id,
    billDate: date,
    contractorBillNo: 'FICTIONAL/' + seq,
    advanceRecoveryPaise: 0,
    deductions: recoveryIds.map(deduction),
    ...other,
  });
}
const edit = (b: { id: string }, ids: string[]) =>
  go(w.accountant, 'PATCH', '/api/ra-bills/' + b.id, { deductions: ids.map(deduction), notes: 'Proposed competing reservation' });
async function holds(ids: string[]) {
  return w.db
    .select({ recoveryId: raBillDeductions.recoveryId, billId: raBills.id })
    .from(raBillDeductions)
    .innerJoin(raBills, eq(raBills.id, raBillDeductions.raBillId))
    .where(and(inArray(raBillDeductions.recoveryId, ids), notInArray(raBills.status, ['cancelled', 'posted'])));
}
async function gate() {
  let ready!: () => void, open!: () => void;
  const acquired = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const release = new Promise<void>((resolve) => {
    open = resolve;
  });
  const holding = w.db.transaction(async (tx) => {
    await tx.execute(sql`lock table audit_log in share mode`);
    ready();
    await release;
  });
  await acquired;
  return async () => {
    open();
    await holding;
  };
}
async function waitLocks(n: number) {
  const deadline = Date.now() + 3500;
  while (Date.now() < deadline) {
    const rows = await w.db.execute<{ n: number }>(
      sql`select count(*)::int as n from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`,
    );
    if (rows.rows[0]!.n >= n) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Competing reservations did not reach their fixture locks');
}
async function compete(first: () => ReturnType<typeof go>, second: () => ReturnType<typeof go>) {
  const release = await gate();
  const a = first();
  let b: ReturnType<typeof go> | undefined;
  try {
    await waitLocks(1);
    b = second();
    await waitLocks(2);
  } finally {
    await release();
  }
  return Promise.all([a, b!]);
}

// Hold only this read's first section query; concurrent writers use other clients normally.
function pauseSection(fragment: string) {
  const original = pg.Client.prototype.query;
  let reached!: () => void, resume!: () => void;
  const ready = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const free = new Promise<void>((resolve) => {
    resume = resolve;
  });
  let armed = true;
  const spy = vi.spyOn(pg.Client.prototype, 'query');
  spy.mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const config = args[0] as string | { text?: string };
    const text = typeof config === 'string' ? config : (config?.text ?? '');
    if (armed && text.includes(fragment) && text.startsWith('select')) {
      armed = false;
      reached();
      return free.then(() => Reflect.apply(original, this, args));
    }
    return Reflect.apply(original, this, args);
  } as typeof pg.Client.prototype.query);
  return {
    ready,
    release: () => {
      resume();
      spy.mockRestore();
    },
  };
}

describe('Linked contractor recovery reservations', () => {
  it('allows only one live reservation when different work orders create concurrently', async () => {
    const a = await readyOrder(),
      b = await readyOrder(),
      r = await recovery();
    const results = await compete(
      () => create(a, [r.id]),
      () => create(b, [r.id]),
    );
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(ok(results[1]!, 409).code).toBe('RECOVERY_ON_OTHER_BILL');
    const winner = ok(results[0]!, 201);
    expect(await holds([r.id])).toEqual([{ recoveryId: r.id, billId: winner.id }]);
    ok(await act(w.accountant, 'ra-bills', winner.id, 'discard'));
    const replacement = ok(await create(b, [r.id]), 201);
    expect(await holds([r.id])).toEqual([{ recoveryId: r.id, billId: replacement.id }]);
  });
  it('allows only one concurrent draft edit and leaves the losing draft unchanged', async () => {
    const a = ok(await create(await readyOrder(), [], { deductions: [manual], notes: 'Original A' }), 201);
    const b = ok(await create(await readyOrder(), [], { deductions: [manual], notes: 'Original B' }), 201);
    const r = await recovery();
    const results = await compete(
      () => edit(a, [r.id]),
      () => edit(b, [r.id]),
    );
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(ok(results[1]!, 409).code).toBe('RECOVERY_ON_OTHER_BILL');
    expect(await holds([r.id])).toEqual([{ recoveryId: r.id, billId: a.id }]);
    const unchanged = ok(await go(w.accountant, 'GET', '/api/ra-bills/' + b.id));
    expect(unchanged.notes).toBe('Original B');
    expect(unchanged.deductions).toEqual(b.deductions);
  });
  it.each(['create-first', 'edit-first'] as const)('serializes creation against an existing draft edit (%s)', async (order) => {
    const a = await readyOrder(),
      b = ok(await create(await readyOrder()), 201),
      r = await recovery();
    const results =
      order === 'create-first'
        ? await compete(
            () => create(a, [r.id]),
            () => edit(b, [r.id]),
          )
        : await compete(
            () => edit(b, [r.id]),
            () => create(a, [r.id]),
          );
    expect(results.map((r) => r.statusCode).sort()).toEqual(order === 'create-first' ? [201, 409] : [200, 409]);
    expect(ok(results[1]!, 409).code).toBe('RECOVERY_ON_OTHER_BILL');
    expect(await holds([r.id])).toHaveLength(1);
  });
  it('locks multiple selected recoveries consistently even when request order is reversed', async () => {
    const a = await readyOrder(),
      b = await readyOrder(),
      r = await recovery(),
      s = await recovery();
    const results = await compete(
      () => create(a, [r.id, s.id]),
      () => create(b, [s.id, r.id]),
    );
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(ok(results[1]!, 409).code).toBe('RECOVERY_ON_OTHER_BILL');
    expect(await holds([r.id, s.id])).toHaveLength(2);
  });
  it('releases a reservation when a draft removes its linked deduction', async () => {
    const r = await recovery(),
      a = ok(await create(await readyOrder(), [r.id]), 201),
      b = ok(await create(await readyOrder()), 201);
    ok(await edit(a, []));
    ok(await edit(b, [r.id]));
    expect(await holds([r.id])).toEqual([{ recoveryId: r.id, billId: b.id }]);
  });
  it('preserves a manual waiver invalidating an already reserved draft', async () => {
    const r = await recovery(),
      b = ok(await create(await readyOrder(), [r.id]), 201);
    ok(await go(w.owner, 'POST', '/api/wastage/recoveries/' + r.id + '/waive', { reason: 'Fictional negotiated waiver' }));
    expect(ok(await act(w.accountant, 'ra-bills', b.id, 'submit'), 409).code).toBe('RECOVERY_NOT_OPEN');
    expect(ok(await go(w.accountant, 'GET', '/api/ra-bills/' + b.id)).status).toBe('draft');
  });
  it('credits the original loss site across projects and releases a cancelled posted bill', async () => {
    const r = await recovery(w.otherProjectId),
      b = ok(await create(await readyOrder(), [r.id]), 201);
    for (const [actor, action] of [
      [w.accountant, 'submit'],
      [w.manager, 'verify'],
      [w.owner, 'approve'],
    ] as const)
      ok(await act(actor, 'ra-bills', b.id, action));
    const posted = ok(await go(w.accountant, 'GET', '/api/ra-bills/' + b.id));
    expect(posted.projectId).toBe(w.projectId);
    expect((await entryLines(w.db, posted.journalEntryId)).filter((l) => l.code === '5310')).toEqual([
      expect.objectContaining({ projectId: w.otherProjectId, credit: r.amountPaise }),
    ]);
    ok(await act(w.owner, 'ra-bills', b.id, 'cancel'));
    const available = ok(await go(w.accountant, 'GET', '/api/wastage/recoverable?contractorId=' + w.contractorId)).recoveries.find((x: any) => x.id === r.id);
    expect(available).toMatchObject({ status: 'open', heldBy: null });
    const replacement = ok(await create(await readyOrder(), [r.id]), 201);
    expect(await holds([r.id])).toEqual([{ recoveryId: r.id, billId: replacement.id }]);
  });
});

it('returns one coherent detail version when an edit commits between header and deduction reads', async () => {
  const r = await recovery(),
    b = ok(await create(await readyOrder(), [], { deductions: [manual], notes: 'Original snapshot notes' }), 201);
  const before = ok(await go(w.accountant, 'GET', '/api/ra-bills/' + b.id));
  const paused = pauseSection('from "ra_bill_lines"');
  const reading = go(w.accountant, 'GET', '/api/ra-bills/' + b.id);
  try {
    await paused.ready;
    ok(await edit(b, [r.id]));
  } finally {
    paused.release();
  }
  const result = ok(await reading);
  expect(result).toMatchObject({
    updatedAt: before.updatedAt,
    notes: before.notes,
    deductionsPaise: before.deductionsPaise,
    netPayablePaise: before.netPayablePaise,
    deductions: before.deductions,
  });
  const current = ok(await go(w.accountant, 'GET', '/api/ra-bills/' + b.id));
  expect(current).toMatchObject({
    notes: 'Proposed competing reservation',
    deductionsPaise: r.amountPaise,
    deductions: [expect.objectContaining({ recoveryId: r.id })],
  });
});
it('returns coherent open status and heldBy when approval commits during a recoverable read', async () => {
  const r = await recovery(),
    b = ok(await create(await readyOrder(), [r.id]), 201);
  ok(await act(w.accountant, 'ra-bills', b.id, 'submit'));
  ok(await act(w.manager, 'ra-bills', b.id, 'verify'));
  const paused = pauseSection('from "ra_bill_deductions"');
  const reading = go(w.accountant, 'GET', '/api/wastage/recoverable?contractorId=' + w.contractorId);
  try {
    await paused.ready;
    ok(await act(w.owner, 'ra-bills', b.id, 'approve'));
  } finally {
    paused.release();
  }
  const result = ok(await reading).recoveries.find((x: any) => x.id === r.id);
  expect(result).toMatchObject({ status: 'open', heldBy: { raBillId: b.id, status: 'verified' } });
  const current = ok(await go(w.accountant, 'GET', '/api/wastage/recoverable?contractorId=' + w.contractorId));
  expect(current.recoveries.find((x: any) => x.id === r.id)).toBeUndefined();
});
it('prevents browser caching of detail and linked recovery availability reads', async () => {
  const b = ok(await create(await readyOrder()), 201);
  const detail = await go(w.accountant, 'GET', '/api/ra-bills/' + b.id);
  ok(detail);
  expect(detail.headers['cache-control']).toBe('no-store');
  const available = await go(w.accountant, 'GET', '/api/wastage/recoverable?contractorId=' + w.contractorId);
  ok(available);
  expect(available.headers['cache-control']).toBe('no-store');
});
