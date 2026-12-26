import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { todayIst } from '../approvals/workflow.js';
import { wastageLogs } from '../db/schema/inventory.js';
import { stockMovements } from '../db/schema/procurement.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';
let w: BillWorld;
let itemId: string;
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
beforeAll(async () => {
  w = await billWorld();
  itemId = ok(
    await call(w.app, w.accountant, 'POST', '/api/items', {
      code: 'WST-REV-SYNTHETIC',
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
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});
afterEach(() => vi.restoreAllMocks());
async function draft(photo = true, extra: Record<string, unknown> = {}) {
  const d = ok(
    await go(w.manager, 'POST', '/api/wastage', {
      projectId: w.projectId,
      wastageDate: date,
      itemId,
      qty: '2',
      reason: 'handling',
      note: 'Original fictional note',
      contractorId: w.contractorId,
      ...extra,
    }),
    201,
  );
  if (photo)
    ok(
      await upload(w.app, w.manager, { docType: 'wastage', docId: d.id }, { filename: 'fictional.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }),
      201,
    );
  return d;
}
const get = (d: { id: string }, actor = w.manager) => go(actor, 'GET', '/api/wastage/' + d.id).then((r) => ok(r));
const patch = (d: { id: string }, values: unknown, revision?: string, actor = w.manager) => go(actor, 'PATCH', '/api/wastage/' + d.id, values, revision);
const step = (d: { id: string }, action: string, revision?: string, actor = w.manager) =>
  go(actor, 'POST', '/api/wastage/' + d.id + '/' + action, action === 'reject' ? { comment: 'Fictional correction' } : {}, revision);
async function gate() {
  let ready!: () => void, open!: () => void;
  const entered = new Promise<void>((r) => {
    ready = r;
  });
  const free = new Promise<void>((r) => {
    open = r;
  });
  const held = w.db.transaction(async (tx) => {
    await tx.execute(sql`lock table audit_log in share mode`);
    ready();
    await free;
  });
  await entered;
  return async () => {
    open();
    await held;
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
  throw new Error('Fixture writers did not reach expected locks');
}
async function edits(id: string) {
  return (await w.db.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity='wastage_logs' and entity_id=${id} and action='update'`))
    .rows[0]!.n;
}
function pauseQuery(fragment: string, occurrence = 1) {
  const original = pg.Client.prototype.query;
  let reached!: () => void, resume!: () => void;
  let count = 0;
  const ready = new Promise<void>((r) => {
    reached = r;
  });
  const free = new Promise<void>((r) => {
    resume = r;
  });
  const spy = vi.spyOn(pg.Client.prototype, 'query');
  spy.mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const q = args[0] as string | { text?: string };
    const text = typeof q === 'string' ? q : (q?.text ?? '');
    if (text.startsWith('select') && text.includes(fragment) && ++count === occurrence) {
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
it('keeps one concurrent conditional edit and refuses the waiting older writer without data or audit loss', async () => {
  const d = await draft(),
    release = await gate();
  const first = patch(d, { note: 'Winning note', qty: '3' }, d.updatedAt);
  let second: ReturnType<typeof patch> | undefined;
  try {
    await waiting(1);
    second = patch(d, { note: 'Losing note', qty: '4' }, d.updatedAt);
    await waiting(2);
  } finally {
    await release();
  }
  const saved = ok(await first);
  expect(ok(await second!, 409).code).toBe('WASTAGE_CHANGED');
  expect(await get(d)).toMatchObject({ note: 'Winning note', qty: '3.000', updatedAt: saved.updatedAt });
  expect(await edits(d.id)).toBe(1);
});
it('refuses an older submit that waits for a newly edited draft', async () => {
  const d = await draft(),
    release = await gate();
  const editing = patch(d, { note: 'Latest site correction' }, d.updatedAt);
  let submitting: ReturnType<typeof step> | undefined;
  try {
    await waiting(1);
    submitting = step(d, 'submit', d.updatedAt);
    await waiting(2);
  } finally {
    await release();
  }
  const saved = ok(await editing);
  expect(ok(await submitting!, 409).code).toBe('WASTAGE_CHANGED');
  expect(await get(d)).toMatchObject({ status: 'draft', docNo: null, note: saved.note, updatedAt: saved.updatedAt, history: [] });
});
it('keeps ordinary state precedence when submission commits before a draft PATCH', async () => {
  const d = await draft(),
    release = await gate();
  const submitting = step(d, 'submit', d.updatedAt);
  let editing: ReturnType<typeof patch> | undefined;
  try {
    await waiting(1);
    editing = patch(d, { note: 'Older draft' }, d.updatedAt);
    await waiting(2);
  } finally {
    await release();
  }
  ok(await submitting);
  expect(ok(await editing!, 409).code).toBe('NOT_EDITABLE');
  expect(await edits(d.id)).toBe(0);
});
it('preserves versionless legacy PATCH and submit compatibility', async () => {
  const d = await draft();
  ok(await patch(d, { note: 'Legacy tab edit' }));
  expect(ok(await step(d, 'submit')).status).toBe('submitted');
});
it('keeps creator, missing record and business validation errors ahead of a stale conflict', async () => {
  const d = await draft(),
    stale = '2020-01-01T00:00:00.000Z';
  expect(ok(await patch(d, { note: 'Other writer' }, stale, w.owner), 403).code).toBe('FORBIDDEN');
  expect(ok(await patch({ id: '00000000-0000-4000-8000-000000000000' }, { note: 'Missing' }, stale), 404).code).toBe('DOC_NOT_FOUND');
  expect(ok(await patch(d, { wastageDate: '2099-01-01' }, stale), 422).code).toBe('BAD_DATE');
  const withoutPhoto = await draft(false);
  expect(ok(await step(withoutPhoto, 'submit', stale), 422).code).toBe('ATTACHMENT_REQUIRED');
  const tooMuch = await draft(true, { qty: '999999' });
  expect(ok(await step(tooMuch, 'submit', stale), 422).code).toBe('INSUFFICIENT_STOCK');
  expect((await get(d)).note).toBe(d.note);
  expect(await edits(d.id)).toBe(0);
});
it('preserves submit permission errors for another writer rather than exposing a version conflict', async () => {
  const d = await draft();
  const legacy = await step(d, 'submit', undefined, w.manager2);
  const conditional = await step(d, 'submit', '2020-01-01T00:00:00.000Z', w.manager2);
  expect(legacy.statusCode).toBe(403);
  expect(conditional.statusCode).toBe(legacy.statusCode);
  expect(conditional.json().code).toBe(legacy.json().code);
});
it.each(['PATCH', 'submit'] as const)('rejects malformed %s revision headers without changing the record', async (action) => {
  const d = await draft();
  const result = await w.app.inject({
    method: action === 'PATCH' ? 'PATCH' : 'POST',
    url: '/api/wastage/' + d.id + (action === 'submit' ? '/submit' : ''),
    headers: { authorization: 'Bearer ' + w.manager.token, 'if-match': 'unquoted-revision' },
    payload: action === 'PATCH' ? { note: 'Invalid' } : {},
  });
  expect(ok(result, 400).code).toBe('VALIDATION');
  expect(await get(d)).toMatchObject({ status: 'draft', note: d.note, updatedAt: d.updatedAt });
});
it('advances revisions through saves and workflow even if the stored timestamp is ahead of the clock', async () => {
  const d = await draft(),
    future = new Date(Date.now() + 60000);
  await w.db.update(wastageLogs).set({ updatedAt: future }).where(eq(wastageLogs.id, d.id));
  const saved = ok(await patch(d, { note: 'Clock corrected' }, future.toISOString()));
  expect(Date.parse(saved.updatedAt)).toBeGreaterThan(future.getTime());
  const submitted = ok(await step(d, 'submit', saved.updatedAt));
  expect(Date.parse(submitted.updatedAt)).toBeGreaterThan(Date.parse(saved.updatedAt));
  const returned = ok(await step(d, 'reject', undefined, w.owner));
  expect(Date.parse(returned.updatedAt)).toBeGreaterThan(Date.parse(submitted.updatedAt));
  expect(ok(await patch(d, { note: 'Before review' }, saved.updatedAt), 409).code).toBe('WASTAGE_CHANGED');
  ok(await patch(d, { note: 'Reviewed version' }, returned.updatedAt));
});
it('returns a consistent no-store detail snapshot while approval creates the recovery', async () => {
  const d = await draft(),
    before = await get(d);
  const pause = pauseQuery('from "contractor_recoveries"');
  const reading = go(w.manager, 'GET', '/api/wastage/' + d.id);
  try {
    await pause.ready;
    ok(await step(d, 'submit'));
    ok(await step(d, 'approve', undefined, w.owner));
  } finally {
    pause.release();
  }
  const result = await reading;
  expect(result.headers['cache-control']).toBe('no-store');
  expect(ok(result)).toMatchObject({ status: 'draft', recovery: null, updatedAt: before.updatedAt, onHandQty: before.onHandQty });
  expect(await get(d)).toMatchObject({ status: 'posted', recovery: { status: 'open' } });
});
it('keeps the PATCH response within its write transaction while another legacy editor waits', async () => {
  const d = await draft(),
    pause = pauseQuery('from "wastage_logs" inner join "projects"', 3);
  const first = patch(d, { note: 'First acknowledged save' }, d.updatedAt);
  let second: ReturnType<typeof patch> | undefined;
  try {
    await pause.ready;
    second = patch(d, { note: 'Second legacy save' });
    let done = false;
    void second.then(() => {
      done = true;
    });
    const until = Date.now() + 2500;
    while (!done && Date.now() < until) {
      const locks = await w.db.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`,
      );
      if (locks.rows[0]!.n) break;
      await new Promise((r) => setTimeout(r, 10));
    }
  } finally {
    pause.release();
  }
  expect(ok(await first).note).toBe('First acknowledged save');
  expect(ok(await second!).note).toBe('Second legacy save');
  expect((await get(d)).note).toBe('Second legacy save');
});
