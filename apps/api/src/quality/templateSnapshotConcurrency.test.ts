import { afterAll, beforeAll, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import type { Tx } from '../db/client.js';
import { qaTemplates } from '../db/schema/quality.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { createInspection } from './inspections.js';
import { getTemplate } from './templates.js';
let w: BillWorld;
const originalChecks = [
  { text: 'Fictional original reinforcement cover', critical: true, hint: 'Measure original cover' },
  { text: 'Fictional original formwork support', critical: true, hint: 'Inspect all supports' },
];
const replacementChecks = [{ text: 'Fictional replacement finishing check', critical: false, hint: 'Replacement finish only' }];
const read = (r: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
const go = (method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, w.manager, method, path, body);
let counter = 0;
const template = () =>
  go('POST', '/api/qa-templates', {
    code: 'FICTIONAL-SNAPSHOT-' + ++counter,
    name: 'Fictional original structural checklist',
    stage: 'rcc_slab',
    items: originalChecks,
  }).then((r) => read(r, 201));
const revise = (id: string) =>
  go('PATCH', '/api/qa-templates/' + id, {
    name: 'Fictional replacement finishing checklist',
    stage: 'finishing',
    items: replacementChecks,
  });
const request = (id: string) => ({
  projectId: w.projectId,
  templateId: id,
  inspectionDate: todayIst(),
  location: 'Fictional snapshot test slab',
});
const actor = () => ({ id: w.supervisor.id, role: w.supervisor.role, projectIds: [w.projectId] });
const checks = (q: { items: any[] }) => q.items.map(({ lineNo, text, critical, hint }) => ({ lineNo, text, critical, hint }));
beforeAll(async () => {
  w = await billWorld();
});
afterAll(async () => {
  await w?.ctx.close();
});
/** Pause this disposable transaction only, immediately after the template header query has returned. */
function pauseHeader(tx: Tx) {
  let release!: () => void,
    notify!: () => void,
    paused = false;
  const gate = new Promise<void>((r) => {
      release = r;
    }),
    ready = new Promise<void>((r) => {
      notify = r;
    });
  function query(builder: any, source = false): any {
    return new Proxy(builder, {
      get(target, key) {
        if (key === 'then' && source && !paused)
          return (resolve: any, reject: any) =>
            Promise.resolve(target)
              .then(async (rows) => {
                paused = true;
                notify();
                await gate;
                return rows;
              })
              .then(resolve, reject);
        const value = Reflect.get(target, key, target);
        if (typeof value !== 'function') return value;
        return (...args: any[]) => {
          const result = value.apply(target, args);
          return key === 'from'
            ? query(result, args[0] === qaTemplates)
            : result && typeof result === 'object' && typeof result.then === 'function'
              ? query(result, source)
              : result;
        };
      },
    });
  }
  const wrapped = new Proxy(tx, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (key === 'select') return (...args: any[]) => query(value.apply(target, args));
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as Tx;
  return { tx: wrapped, ready, release };
}
async function blockedOrFinished(finished: () => boolean) {
  const until = Date.now() + 3000;
  while (Date.now() < until) {
    if (finished()) return;
    const result = await w.db.execute<{ n: number }>(
      sql`select count(*)::int n from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`,
    );
    if (result.rows[0]!.n > 0) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('Template edit did not finish or reach its fixture lock');
}
it('copies a wholly original checklist when inspection creation wins the template lock', async () => {
  const t = await template();
  let gate!: ReturnType<typeof pauseHeader>;
  let started!: () => void;
  const ready = new Promise<void>((r) => {
    started = r;
  });
  const creating = w.db.transaction(async (tx) => {
    gate = pauseHeader(tx);
    started();
    return createInspection(gate.tx, request(t.id), actor());
  });
  await ready;
  await gate.ready;
  let finished = false;
  const editing = revise(t.id).then((r) => {
    finished = true;
    return r;
  });
  try {
    await blockedOrFinished(() => finished);
  } finally {
    gate.release();
  }
  const created = await creating;
  read(await editing);
  expect(created).toMatchObject({ templateName: t.name, stage: t.stage });
  expect(checks(created)).toEqual(checks(t));
  const next = read(await go('POST', '/api/qa-inspections', request(t.id)), 201);
  expect(next).toMatchObject({ templateName: 'Fictional replacement finishing checklist', stage: 'finishing' });
  expect(checks(next)).toEqual(replacementChecks.map((c, i) => ({ lineNo: i + 1, ...c })));
});
it('does not serve template metadata and critical checks from different committed versions', async () => {
  const t = await template();
  let gate!: ReturnType<typeof pauseHeader>;
  let started!: () => void;
  const ready = new Promise<void>((r) => {
    started = r;
  });
  const reading = w.db.transaction(async (tx) => {
    gate = pauseHeader(tx);
    started();
    return getTemplate(gate.tx, t.id);
  });
  await ready;
  await gate.ready;
  let finished = false;
  const editing = revise(t.id).then((r) => {
    finished = true;
    return r;
  });
  try {
    await blockedOrFinished(() => finished);
  } finally {
    gate.release();
  }
  const shown = await reading;
  read(await editing);
  expect(shown.name).toBe(t.name);
  expect(checks(shown)).toEqual(checks(t));
});
async function auditGate() {
  let release!: () => void, notify!: () => void;
  const held = new Promise<void>((r) => {
      release = r;
    }),
    ready = new Promise<void>((r) => {
      notify = r;
    });
  const work = w.db.transaction(async (tx) => {
    await tx.execute(sql`lock table audit_log in share mode`);
    notify();
    await held;
  });
  await ready;
  return async () => {
    release();
    await work;
  };
}
async function waits(count: number) {
  const until = Date.now() + 3000;
  while (Date.now() < until) {
    const q = await w.db.execute<{ n: number }>(
      sql`select count(*)::int n from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`,
    );
    if (q.rows[0]!.n >= count) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('Synthetic template operations did not reach their lock gates');
}
it('copies the new checks and stage when a template replacement obtains its lock first', async () => {
  const t = await template(),
    release = await auditGate(),
    editing = revise(t.id);
  let creating: ReturnType<typeof go> | undefined;
  try {
    await waits(1);
    creating = go('POST', '/api/qa-inspections', request(t.id));
    await waits(2);
  } finally {
    await release();
  }
  read(await editing);
  const created = read(await creating!, 201);
  expect(created).toMatchObject({ templateName: 'Fictional replacement finishing checklist', stage: 'finishing' });
  expect(checks(created)).toEqual(replacementChecks.map((c, i) => ({ lineNo: i + 1, ...c })));
});
it('retains the active original snapshot before retirement, and refuses later fresh inspections', async () => {
  const t = await template();
  let gate!: ReturnType<typeof pauseHeader>;
  let started!: () => void;
  const ready = new Promise<void>((r) => {
    started = r;
  });
  const creating = w.db.transaction(async (tx) => {
    gate = pauseHeader(tx);
    started();
    return createInspection(gate.tx, request(t.id), actor());
  });
  await ready;
  await gate.ready;
  let finished = false;
  const retiring = go('PATCH', '/api/qa-templates/' + t.id, { active: false }).then((r) => {
    finished = true;
    return r;
  });
  try {
    await blockedOrFinished(() => finished);
  } finally {
    gate.release();
  }
  expect(checks(await creating)).toEqual(checks(t));
  read(await retiring);
  expect(read(await go('POST', '/api/qa-inspections', request(t.id)), 422).code).toBe('TEMPLATE_INACTIVE');
});
