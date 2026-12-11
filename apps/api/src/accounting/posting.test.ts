import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { testApp, withTx } from '../test/helpers.js';
import { seed } from '../db/seed.js';
import type { Db, Tx } from '../db/client.js';
import { accounts, journalEntries, journalLines, numberSeries } from '../db/schema/accounting.js';
import { auditLog } from '../db/schema/documents.js';
import { users } from '../db/schema/identity.js';
import { parties, projects } from '../db/schema/masters.js';
import { DomainError } from '../errors.js';
import { accountByCode } from './accounts.js';
import { postEntry, reverseEntry, type PostEntryInput, type PostLine } from './posting.js';

const OWNER = { phone: '9800000001', password: 'owner-pass-1' };

let ctx: Awaited<ReturnType<typeof testApp>>;
let app: FastifyInstance;
let db: Db;
let actor: { id: string; role: 'owner' };
let ownerToken: string;
let accountantToken: string;
let managerToken: string;
let supervisorToken: string;

/** Account ids by chart code. */
const A: Record<string, string> = {};
let vendor: string;
let client: string;
let project: string;

beforeAll(async () => {
  ctx = await testApp();
  app = ctx.app;
  db = ctx.db;
  await seed(db, { ownerPhone: OWNER.phone, ownerPassword: OWNER.password });
  const [owner] = await db.select().from(users);
  actor = { id: owner!.id, role: 'owner' };
  for (const code of ['1110', '1120', '1130', '2110', '4100', '4200', '5100', '5800']) {
    A[code] = (await accountByCode(db, code)).id;
  }
  const [v] = await db.insert(parties).values({ type: 'vendor', name: 'Shree Cement' }).returning();
  const [c] = await db.insert(parties).values({ type: 'client', name: 'Mr Verma' }).returning();
  const [p] = await db
    .insert(projects)
    .values({ code: 'P-1', name: 'Verma House', type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' })
    .returning();
  vendor = v!.id;
  client = c!.id;
  project = p!.id;

  ownerToken = (await login(OWNER.phone, OWNER.password)).json().accessToken;
  accountantToken = await newUserToken('9800000021', 'accountant');
  managerToken = await newUserToken('9800000022', 'manager');
  supervisorToken = await newUserToken('9800000023', 'supervisor');
});

afterAll(async () => {
  await ctx.close();
});

function login(phone: string, password: string) {
  return app.inject({ method: 'POST', url: '/api/auth/login', payload: { phone, password, device: 'vitest' } });
}

function as(token: string, method: 'GET' | 'POST', url: string) {
  return app.inject({ method, url, headers: { authorization: `Bearer ${token}` } });
}

async function newUserToken(phone: string, role: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/users',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { name: role, phone, password: 'user-pass-123', role },
  });
  expect(res.statusCode).toBe(201);
  return (await login(phone, 'user-pass-123')).json().accessToken;
}

function entry(lines: PostLine[], over: Partial<PostEntryInput> = {}): PostEntryInput {
  return { date: '2026-12-11', narration: 'test', sourceType: 'test', sourceId: randomUUID(), prefix: 'JV', lines, ...over };
}

/** Office expense 1000 paid in cash: the simplest valid entry. */
const simple = (amount = 1000): PostLine[] => [
  { accountId: A['5800']!, debitPaise: amount },
  { accountId: A['1110']!, creditPaise: amount },
];

const post = (input: PostEntryInput) => withTx(db, (tx) => postEntry(tx, input, actor));

async function counts(tx: Tx | Db) {
  const n = async (table: typeof journalEntries | typeof journalLines | typeof numberSeries | typeof auditLog) =>
    (await tx.select({ n: sql<number>`count(*)::int` }).from(table))[0]!.n;
  const series = await tx.select().from(numberSeries).orderBy(numberSeries.prefix, numberSeries.fy);
  return {
    entries: await n(journalEntries),
    lines: await n(journalLines),
    audit: await n(auditLog),
    series: JSON.stringify(series),
  };
}

/**
 * Expects postEntry to reject with `code` (and `status`), and checks inside the same
 * transaction that it wrote nothing at all before failing.
 */
async function expectRejected(input: PostEntryInput, code: string, status = 422): Promise<void> {
  await withTx(db, async (tx) => {
    const before = await counts(tx);
    const err = await postEntry(tx, input, actor).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err, code).toBeInstanceOf(DomainError);
    expect((err as DomainError).code).toBe(code);
    expect((err as DomainError).status).toBe(status);
    expect(await counts(tx)).toEqual(before);
  });
}

async function linesOf(entryId: string) {
  return db.select().from(journalLines).where(eq(journalLines.entryId, entryId)).orderBy(journalLines.debitPaise);
}

describe('postEntry', () => {
  it('posts a balanced entry as JV/26-27/00001 with its lines and an audit row', async () => {
    const sourceId = randomUUID();
    const res = await post(entry(simple(1000), { sourceId, narration: 'Tea and stationery' }));
    expect(res.entryNo).toBe('JV/26-27/00001');

    const [row] = await db.select().from(journalEntries).where(eq(journalEntries.id, res.entryId));
    expect(row).toMatchObject({
      entryNo: 'JV/26-27/00001',
      fy: '26-27',
      date: '2026-12-11',
      narration: 'Tea and stationery',
      sourceType: 'test',
      sourceId,
      reversalOf: null,
      createdBy: actor.id,
    });
    const lines = await linesOf(res.entryId);
    expect(lines.map((l) => [l.accountId, l.debitPaise, l.creditPaise])).toEqual([
      [A['1110'], 0, 1000],
      [A['5800'], 1000, 0],
    ]);
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.entityId, res.entryId));
    expect(audit).toMatchObject({ actorId: actor.id, role: 'owner', action: 'post', entity: 'journal_entries' });
    expect(audit!.after).toMatchObject({ entryNo: 'JV/26-27/00001', date: '2026-12-11' });
  });

  it('uses the document prefix for the entry number', async () => {
    const res = await post(entry(simple(), { prefix: 'PV' }));
    expect(res.entryNo).toBe('PV/26-27/00001');
  });

  it('posts many lines with party and project tags', async () => {
    const res = await post(
      entry([
        { accountId: A['5100']!, projectId: project, debitPaise: 50_000 },
        { accountId: A['5800']!, debitPaise: 2_500 },
        { accountId: A['2110']!, partyId: vendor, creditPaise: 52_000 },
        { accountId: A['1110']!, creditPaise: 500 },
      ]),
    );
    const lines = await linesOf(res.entryId);
    expect(lines).toHaveLength(4);
    expect(lines.find((l) => l.accountId === A['2110'])).toMatchObject({ partyId: vendor, creditPaise: 52_000 });
    expect(lines.find((l) => l.accountId === A['5100'])).toMatchObject({ projectId: project, debitPaise: 50_000 });
  });

  it('accepts an explicit 0 on the unused side of a line', async () => {
    await post(
      entry([
        { accountId: A['5800']!, debitPaise: 700, creditPaise: 0 },
        { accountId: A['1110']!, debitPaise: 0, creditPaise: 700 },
      ]),
    );
  });

  it('allows a party tag on an account that is not a control account', async () => {
    await post(
      entry([
        { accountId: A['5800']!, partyId: vendor, debitPaise: 300 },
        { accountId: A['1110']!, creditPaise: 300 },
      ]),
    );
  });

  it('UNBALANCED: debits differ from credits', async () => {
    await expectRejected(
      entry([
        { accountId: A['5800']!, debitPaise: 100 },
        { accountId: A['1110']!, creditPaise: 90 },
      ]),
      'UNBALANCED',
    );
  });

  it('TOO_FEW_LINES: fewer than two lines', async () => {
    await expectRejected(entry([{ accountId: A['5800']!, debitPaise: 100 }]), 'TOO_FEW_LINES');
    await expectRejected(entry([]), 'TOO_FEW_LINES');
  });

  it('BAD_LINE: both sides, neither side, zero, negative, fractional or unsafe amounts', async () => {
    const cr = { accountId: A['1110']!, creditPaise: 100 };
    const bad: PostLine[] = [
      { accountId: A['5800']!, debitPaise: 100, creditPaise: 100 },
      { accountId: A['5800']! },
      { accountId: A['5800']!, debitPaise: 0 },
      { accountId: A['5800']!, debitPaise: -100 },
      { accountId: A['5800']!, debitPaise: 100.5 },
      { accountId: A['5800']!, debitPaise: Number.NaN },
      { accountId: A['5800']!, debitPaise: 2 ** 53 },
      { accountId: A['5800']!, debitPaise: '100' as unknown as number },
    ];
    for (const line of bad) await expectRejected(entry([line, cr]), 'BAD_LINE');
  });

  it('GROUP_ACCOUNT: posting to a group account', async () => {
    await expectRejected(
      entry([
        { accountId: A['1120']!, debitPaise: 100 },
        { accountId: A['1110']!, creditPaise: 100 },
      ]),
      'GROUP_ACCOUNT',
    );
  });

  it('INACTIVE_ACCOUNT: posting to a deactivated ledger', async () => {
    const parent = A['1120']!;
    const [dormant] = await db
      .insert(accounts)
      .values({ code: '1129', name: 'Closed Bank', kind: 'asset', parentId: parent, isCashBank: true, active: false })
      .returning();
    await expectRejected(
      entry([
        { accountId: dormant!.id, debitPaise: 100 },
        { accountId: A['1110']!, creditPaise: 100 },
      ]),
      'INACTIVE_ACCOUNT',
    );
  });

  it('PARTY_REQUIRED / PARTY_TYPE_MISMATCH on control accounts', async () => {
    await expectRejected(
      entry([
        { accountId: A['5800']!, debitPaise: 100 },
        { accountId: A['2110']!, creditPaise: 100 },
      ]),
      'PARTY_REQUIRED',
    );
    await expectRejected(
      entry([
        { accountId: A['5800']!, debitPaise: 100 },
        { accountId: A['2110']!, partyId: client, creditPaise: 100 },
      ]),
      'PARTY_TYPE_MISMATCH',
    );
    await expectRejected(
      entry([
        { accountId: A['1130']!, partyId: vendor, debitPaise: 100 },
        { accountId: A['4200']!, creditPaise: 100 },
      ]),
      'PARTY_TYPE_MISMATCH',
    );
  });

  it('PROJECT_REQUIRED: project-cost and project-revenue lines without a project', async () => {
    await expectRejected(
      entry([
        { accountId: A['5100']!, debitPaise: 100 },
        { accountId: A['1110']!, creditPaise: 100 },
      ]),
      'PROJECT_REQUIRED',
    );
    await expectRejected(
      entry([
        { accountId: A['1130']!, partyId: client, debitPaise: 100 },
        { accountId: A['4100']!, creditPaise: 100 },
      ]),
      'PROJECT_REQUIRED',
    );
  });

  it('UNKNOWN_REFERENCE: unknown or malformed account, party or project ids', async () => {
    const cr = { accountId: A['1110']!, creditPaise: 100 };
    await expectRejected(entry([{ accountId: randomUUID(), debitPaise: 100 }, cr]), 'UNKNOWN_REFERENCE');
    await expectRejected(entry([{ accountId: 'not-a-uuid', debitPaise: 100 }, cr]), 'UNKNOWN_REFERENCE');
    await expectRejected(
      entry([{ accountId: A['5800']!, partyId: randomUUID(), debitPaise: 100 }, cr]),
      'UNKNOWN_REFERENCE',
    );
    await expectRejected(
      entry([{ accountId: A['5100']!, projectId: randomUUID(), debitPaise: 100 }, cr]),
      'UNKNOWN_REFERENCE',
    );
  });

  it('BAD_DATE: an impossible date', async () => {
    await expectRejected(entry(simple(), { date: '2027-02-30' }), 'BAD_DATE');
    await expectRejected(entry(simple(), { date: '11/12/2026' }), 'BAD_DATE');
  });
});

describe('period lock', () => {
  it('lock March 2027, then posting dated 2027-03-15 is PERIOD_LOCKED with nothing written', async () => {
    const res = await as(accountantToken, 'POST', '/api/periods/2027-03/lock');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ month: '2027-03', lockedBy: expect.any(String) });
    await expectRejected(entry(simple(), { date: '2027-03-15' }), 'PERIOD_LOCKED');
    // Neighbouring months stay open.
    await post(entry(simple(), { date: '2027-02-28' }));
    await post(entry(simple(), { date: '2027-04-01' }));
  });

  it('GET /api/periods lists locked months', async () => {
    const res = await as(managerToken, 'GET', '/api/periods');
    expect(res.statusCode).toBe(200);
    expect(res.json().map((p: { month: string }) => p.month)).toEqual(['2027-03']);
  });

  it('locking a locked month is 409; unlocking needs the owner; unlocking an open month is 409', async () => {
    expect((await as(ownerToken, 'POST', '/api/periods/2027-03/lock')).json().code).toBe('PERIOD_ALREADY_LOCKED');
    expect((await as(accountantToken, 'POST', '/api/periods/2027-03/unlock')).statusCode).toBe(403);
    const un = await as(ownerToken, 'POST', '/api/periods/2027-03/unlock');
    expect(un.statusCode).toBe(200);
    expect(un.json()).toMatchObject({ month: '2027-03', lockedAt: null });
    const again = await as(ownerToken, 'POST', '/api/periods/2027-03/unlock');
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('PERIOD_NOT_LOCKED');
    // Open again: posting works.
    await post(entry(simple(), { date: '2027-03-15' }));
    expect((await as(ownerToken, 'GET', '/api/periods')).json()).toEqual([]);
  });

  it('lock/unlock write audit rows', async () => {
    const rows = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'fiscal_periods'))
      .orderBy(auditLog.id);
    expect(rows.map((r) => [r.action, r.entityId])).toEqual([
      ['lock', '2027-03'],
      ['unlock', '2027-03'],
    ]);
  });

  it('managers and supervisors cannot lock; bad months are 400', async () => {
    expect((await as(managerToken, 'POST', '/api/periods/2027-05/lock')).statusCode).toBe(403);
    expect((await as(supervisorToken, 'POST', '/api/periods/2027-05/lock')).statusCode).toBe(403);
    const bad = await as(ownerToken, 'POST', '/api/periods/2027-13/lock');
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe('VALIDATION');
    expect((await app.inject({ method: 'GET', url: '/api/periods' })).statusCode).toBe(401);
  });

  it('a lock waits for an in-flight posting in that month, and later postings are rejected', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let posted!: () => void;
    const postedSignal = new Promise<void>((r) => (posted = r));
    const inFlight = db.transaction(async (tx) => {
      const r = await postEntry(tx, entry(simple(), { date: '2027-01-10' }), actor);
      posted();
      await gate; // hold the transaction open
      return r;
    });
    await postedSignal;

    let lockFinished = false;
    const lock = as(accountantToken, 'POST', '/api/periods/2027-01/lock').then((r) => {
      lockFinished = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(lockFinished).toBe(false); // blocked by the open posting

    release();
    const { entryId } = await inFlight;
    expect((await lock).statusCode).toBe(200);
    expect(await db.select().from(journalEntries).where(eq(journalEntries.id, entryId))).toHaveLength(1);
    await expectRejected(entry(simple(), { date: '2027-01-31' }), 'PERIOD_LOCKED');
  });
});

describe('reverseEntry', () => {
  let original: { entryId: string; entryNo: string };
  let reversal: { entryId: string; entryNo: string };

  it('creates a mirror entry with reversal_of set; both net to zero in the ledger', async () => {
    original = await post(
      entry(
        [
          { accountId: A['5100']!, projectId: project, debitPaise: 40_000 },
          { accountId: A['2110']!, partyId: vendor, creditPaise: 40_000 },
        ],
        { prefix: 'PB', date: '2026-12-05', sourceType: 'purchase_bill' },
      ),
    );
    reversal = await withTx(db, (tx) =>
      reverseEntry(tx, original.entryId, { date: '2026-12-20', reason: 'entered twice' }, actor),
    );
    // Reversals have their own series; the PB series is left untouched.
    expect(reversal.entryNo).toBe('REV/26-27/00001');
    expect((await post(entry(simple(), { prefix: 'PB', date: '2026-12-20' }))).entryNo).toBe('PB/26-27/00002');

    const [orig] = await db.select().from(journalEntries).where(eq(journalEntries.id, original.entryId));
    const [rev] = await db.select().from(journalEntries).where(eq(journalEntries.id, reversal.entryId));
    expect(rev).toMatchObject({
      date: '2026-12-20',
      fy: '26-27',
      narration: `Reversal of ${original.entryNo}: entered twice`,
      reversalOf: original.entryId,
      sourceType: orig!.sourceType,
      sourceId: orig!.sourceId,
      createdBy: actor.id,
    });

    const mirrored = (await linesOf(reversal.entryId)).map((l) => [l.accountId, l.partyId, l.projectId, l.debitPaise, l.creditPaise]);
    expect(mirrored).toEqual([
      [A['5100'], null, project, 0, 40_000],
      [A['2110'], vendor, null, 40_000, 0],
    ]);

    const net = await db
      .select({
        accountId: journalLines.accountId,
        net: sql<number>`sum(${journalLines.debitPaise} - ${journalLines.creditPaise})::bigint`.mapWith(Number),
      })
      .from(journalLines)
      .where(inArray(journalLines.entryId, [original.entryId, reversal.entryId]))
      .groupBy(journalLines.accountId);
    expect(net).toHaveLength(2);
    for (const r of net) expect(r.net).toBe(0);

    const [audit] = await db.select().from(auditLog).where(eq(auditLog.entityId, reversal.entryId));
    expect(audit).toMatchObject({ action: 'reverse', entity: 'journal_entries' });
  });

  it('reversing the same entry twice is 409 ALREADY_REVERSED with nothing written', async () => {
    await withTx(db, async (tx) => {
      const before = await counts(tx);
      const err = await reverseEntry(tx, original.entryId, { date: '2026-12-21', reason: 'again' }, actor).catch(
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(DomainError);
      expect(err).toMatchObject({ code: 'ALREADY_REVERSED', status: 409 });
      expect(await counts(tx)).toEqual(before);
    });
  });

  it('two concurrent reversals of one entry: exactly one wins, the other is ALREADY_REVERSED', async () => {
    const target = await post(entry(simple(2_000), { prefix: 'CV' }));
    const attempt = () =>
      withTx(db, (tx) => reverseEntry(tx, target.entryId, { date: '2026-12-22', reason: 'race' }, actor)).then(
        (r) => r.entryNo,
        (e: DomainError) => e.code,
      );
    const outcomes = (await Promise.all([attempt(), attempt()])).sort();
    expect(outcomes).toEqual(['ALREADY_REVERSED', 'REV/26-27/00002']);
    const reversals = await db.select().from(journalEntries).where(eq(journalEntries.reversalOf, target.entryId));
    expect(reversals).toHaveLength(1);
    // The losing transaction gave its number back: the REV series continues without a gap,
    // and the CV series never saw the reversal.
    const next = await post(entry(simple(), { prefix: 'CV' }));
    expect(next.entryNo).toBe('CV/26-27/00002');
    const nextRev = await withTx(db, (tx) => reverseEntry(tx, next.entryId, { date: '2026-12-22', reason: 'x' }, actor));
    expect(nextRev.entryNo).toBe('REV/26-27/00003');
  });

  it('a reversal dated in a locked month is PERIOD_LOCKED', async () => {
    const target = await post(entry(simple(), { date: '2027-02-10' }));
    expect((await as(ownerToken, 'POST', '/api/periods/2027-02/lock')).statusCode).toBe(200);
    await withTx(db, async (tx) => {
      const err = await reverseEntry(tx, target.entryId, { date: '2027-02-12', reason: 'x' }, actor).catch(
        (e: unknown) => e,
      );
      expect(err).toMatchObject({ code: 'PERIOD_LOCKED', status: 422 });
    });
    // ...but can be reversed in an open month.
    const r = await withTx(db, (tx) => reverseEntry(tx, target.entryId, { date: '2027-04-02', reason: 'x' }, actor));
    expect(r.entryNo).toBe('REV/27-28/00001'); // the reversal series is per FY
  });

  it('reverses even when an account on the entry has been deactivated since', async () => {
    const [ledger] = await db
      .insert(accounts)
      .values({ code: '1128', name: 'Old Bank', kind: 'asset', parentId: A['1120']!, isCashBank: true })
      .returning();
    const target = await post(
      entry([
        { accountId: ledger!.id, debitPaise: 900 },
        { accountId: A['1110']!, creditPaise: 900 },
      ]),
    );
    await db.update(accounts).set({ active: false }).where(eq(accounts.id, ledger!.id));
    const r = await withTx(db, (tx) => reverseEntry(tx, target.entryId, { date: '2026-12-23', reason: 'closed' }, actor));
    expect((await linesOf(r.entryId)).map((l) => [l.accountId, l.creditPaise])).toContainEqual([ledger!.id, 900]);
  });

  it('a reversal entry can itself be reversed (re-instating the original)', async () => {
    const r = await withTx(db, (tx) => reverseEntry(tx, reversal.entryId, { date: '2026-12-24', reason: 'undo' }, actor));
    const [row] = await db.select().from(journalEntries).where(eq(journalEntries.id, r.entryId));
    expect(row).toMatchObject({ reversalOf: reversal.entryId, narration: `Reversal of ${reversal.entryNo}: undo` });
  });

  it('unknown entry is 404 ENTRY_NOT_FOUND; a blank reason or bad date is rejected', async () => {
    const tryReverse = (id: string, date: string, reason: string) =>
      withTx(db, (tx) => reverseEntry(tx, id, { date, reason }, actor)).catch((e: unknown) => e);
    expect(await tryReverse(randomUUID(), '2026-12-25', 'x')).toMatchObject({ code: 'ENTRY_NOT_FOUND', status: 404 });
    expect(await tryReverse('nope', '2026-12-25', 'x')).toMatchObject({ code: 'ENTRY_NOT_FOUND', status: 404 });
    const target = await post(entry(simple()));
    expect(await tryReverse(target.entryId, '2026-12-25', '   ')).toMatchObject({ code: 'REASON_REQUIRED', status: 422 });
    expect(await tryReverse(target.entryId, '2026-02-30', 'x')).toMatchObject({ code: 'BAD_DATE', status: 422 });
    expect(await db.select().from(journalEntries).where(eq(journalEntries.reversalOf, target.entryId))).toHaveLength(0);
  });

  it('a reversal dated before the original is 422 BAD_DATE with nothing written; same day is fine', async () => {
    const target = await post(entry(simple(), { date: '2026-12-11' }));
    await withTx(db, async (tx) => {
      const before = await counts(tx);
      const err = await reverseEntry(tx, target.entryId, { date: '2026-12-10', reason: 'x' }, actor).catch(
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(DomainError);
      expect(err).toMatchObject({ code: 'BAD_DATE', status: 422 });
      expect(await counts(tx)).toEqual(before);
    });
    const r = await withTx(db, (tx) => reverseEntry(tx, target.entryId, { date: '2026-12-11', reason: 'x' }, actor));
    expect(r.entryNo).toMatch(/^REV\/26-27\/\d{5}$/);
  });

  it('postEntry refuses the reversal series for ordinary postings', async () => {
    await expect(post(entry(simple(), { prefix: 'REV' }))).rejects.toThrow(/reversals only/);
  });
});
