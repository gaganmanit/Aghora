import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { postedBill } from '../bills/testing.js';
import { accounts } from './schema/accounting.js';
import { raBills } from './schema/contracts.js';
import { users } from './schema/identity.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { contractor, issuedWorkOrder, postedRaBill, verifiedMeasurement } from '../test/workOrders.js';
import { systemAccount } from '../accounting/accounts.js';

/**
 * Pass 11 review I-3: the sections of docs/reviews/pass-11/precheck.sql that must find something
 * when it is there, run as written: the phone clash pairs 0128 leaves (M-6), entries before the
 * posted opening and supplier bills already in its old dues (C-1), bills in the app that an opening
 * not yet approved also lists (re-review N-1), and RA bills whose journal is
 * not on their posting date after a roll-forward from a Pass 10 image (M-14). Names are fictional.
 */
const PRECHECK = fileURLToPath(new URL('../../../../docs/reviews/pass-11/precheck.sql', import.meta.url));
const FILE = readFileSync(PRECHECK, 'utf8');

/** The statements of a pre-check section, from its `\echo '== id.` line to the next psql line. */
function section(id: string): string[] {
  const lines = FILE.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`\\echo '== ${id}.`));
  expect(start, `section ${id}`).toBeGreaterThan(-1);
  const end = lines.findIndex((l, i) => i > start && (l.startsWith('\\') || l.startsWith('rollback;')));
  return lines.slice(start + 1, end).join('\n').split(/;\s*\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('--'));
}

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

let w: BillWorld;
let raEntryId: string;
const run = async (q: string) => (await w.db.execute(sql.raw(q))).rows as Array<Record<string, unknown>>;

beforeAll(async () => {
  w = await billWorld();
}, 120_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('the Pass 11 pre-check', () => {
  it('is read-only and ends in ROLLBACK', () => {
    expect(FILE).toMatch(/^begin transaction isolation level repeatable read read only;$/m);
    expect(FILE.trim().endsWith('rollback;')).toBe(true);
    expect(FILE).not.toMatch(/^\s*(insert|update|delete|alter|create|drop|truncate)\b/im);
  });

  it('2b lists a phone clash pair 0128 or 0133 leaves as it is (expect 0 otherwise)', async () => {
    const [count, list] = section('2b');
    const counted = async () => Number((await run(count!))[0]!.clash_pairs_expect_0);
    expect(await counted()).toBe(0);
    await w.db.insert(users).values([
      { name: 'Clash A (fictional)', phone: '9800000003', role: 'supervisor', passwordHash: 'x' },
      { name: 'Clash B (fictional)', phone: '+919800000003', role: 'supervisor', passwordHash: 'x' },
    ]);
    expect(await counted()).toBe(1);
    expect(await run(list!)).toMatchObject([
      { ten_digits: '9800000003', name: 'Clash A (fictional)', saved_as: '9800000003' },
      { ten_digits: '9800000003', name: 'Clash B (fictional)', saved_as: '+919800000003' },
    ]);
    // Re-review nit (0133): a phone saved with spaces is read as its ten digits too, so its clash is listed.
    await w.db.insert(users).values([
      { name: 'Clash C (fictional)', phone: '9800000017', role: 'supervisor', passwordHash: 'x' },
      { name: 'Clash D (fictional)', phone: '+91 98000 00017', role: 'supervisor', passwordHash: 'x' },
      { name: 'Spaced alone (fictional)', phone: '+91 98000 00018', role: 'supervisor', passwordHash: 'x' },
    ]);
    expect(await counted()).toBe(2);
    expect((await run(list!)).slice(2)).toMatchObject([
      { ten_digits: '9800000017', name: 'Clash C (fictional)', saved_as: '9800000017' },
      { ten_digits: '9800000017', name: 'Clash D (fictional)', saved_as: '+91 98000 00017' },
    ]);
    const [byForm] = section('2a');
    const spaced = (await run(byForm!)).find((r) => r.saved_as === 'spaces, dashes or brackets (0133: ten digits)');
    expect(Number(spaced?.users)).toBe(2);
  });

  it('10 counts only quotations the accepted check refuses: not an open one, nor an accepted works one (expect 0 otherwise)', async () => {
    const [, wouldFail] = section('10');
    const counted = async () => Number((await run(wouldFail!))[0]!.would_fail_expect_0);
    const [lead] = (await w.db.execute<{ id: string }>(sql`
      insert into leads (lead_no, name, phone, source, created_by) values ('L-P11-10', 'Mr R. Jain (fictional)', '9800000010', 'walk_in', ${w.owner.id}) returning id`)).rows;
    const quote = (fields: string) => sql.raw(`
      insert into quotations (lead_id, quote_date, valid_until, built_up_sqft, gst_bps, created_by, ${fields.split('|')[0]})
      values ('${lead!.id}', '2026-12-01', '2026-12-31', 1000, 1800, '${w.owner.id}', ${fields.split('|')[1]})`);
    // A draft with no outcome (the re-review's false alarm), a turnkey quotation accepted on a tier,
    // and a works quotation accepted with no tier: all pass 0122's check.
    await w.db.execute(quote(`status|'draft'`));
    await w.db.execute(quote(`status, doc_no, outcome, accepted_tier|'posted', 'QT-P11-1', 'accepted', 'smart'`));
    await w.db.execute(quote(`status, doc_no, outcome, kind, works_taxable_paise, works_total_paise|'posted', 'QT-P11-2', 'accepted', 'works', 100000, 118000`));
    await w.db.execute(quote(`status, doc_no, outcome, kind, works_taxable_paise, works_total_paise|'posted', 'QT-P11-3', null, 'works', 100000, 118000`));
    expect(await counted()).toBe(0);
    // A turnkey quotation accepted with no tier is what the check refuses. It cannot be saved with the
    // check on, so it is counted with the check dropped inside a transaction that is rolled back.
    await expect(
      w.db.transaction(async (tx) => {
        await tx.execute(sql`alter table quotations drop constraint quotations_accepted_check`);
        await tx.execute(quote(`status, doc_no, outcome|'posted', 'QT-P11-4', 'accepted'`));
        const r = (await tx.execute(sql.raw(wouldFail!))).rows as Array<Record<string, unknown>>;
        throw new Error(`counted ${Number(r[0]!.would_fail_expect_0)}`);
      }),
    ).rejects.toThrow('counted 1');
    expect(await counted()).toBe(0);
  });

  it('7g finds an RA bill whose journal is not on its posting date (expect 0 otherwise)', async () => {
    const [count, list] = section('7g');
    const counted = async () => Number((await run(count!))[0]!.journal_not_on_posting_date_expect_0);
    const mistri = await contractor(w, 'Ramesh Mistri (fictional)', 'ABCPR1234K');
    const wo = await issuedWorkOrder(w, mistri, 'Brickwork', { woDate: '2026-12-02' });
    await verifiedMeasurement(w, wo, '2026-12-05', '10');
    const posted = await postedRaBill(w, wo.id, '2026-12-10');
    expect(await counted()).toBe(0);
    // The reviewer's M-14 row: the journal on the bill date (10 Dec), the posting date left on 15 Dec.
    await w.db.update(raBills).set({ postingDate: '2026-12-15' }).where(eq(raBills.id, posted.id));
    expect(await counted()).toBe(1);
    expect(await run(list!)).toMatchObject([{ id: posted.id, bill_date: '2026-12-10', posting_date: '2026-12-15', journal_date: '2026-12-10' }]);
    await w.db.update(raBills).set({ postingDate: '2026-12-10' }).where(eq(raBills.id, posted.id));
    raEntryId = posted.journalEntryId;
  });

  it('4d, 4e and 4f find an entry before the opening and a bill already in its old dues (expect 0 otherwise)', async () => {
    const [before] = section('4d');
    const [inOpening] = section('4e');
    // A bill dated after the start day, posted before the opening that also lists it.
    await postedBill(w, w.mhVendorId, 'OLD-9', '2026-12-05', 1_000_000);
    const group = await systemAccount(w.db, '1120');
    const [bank] = await w.db
      .insert(accounts)
      .values({ code: '1121', name: 'HDFC Bank ••4321 (fictional)', kind: 'asset', parentId: group.id, isCashBank: true })
      .returning({ id: accounts.id });
    const openingId = ok(await call(w.app, w.accountant, 'POST', '/api/opening-balances', { asOf: '2026-12-01', requestId: randomUUID() }), 201).opening.id;
    const put = async (section: string, rows: unknown[]) => {
      const current = ok(await call(w.app, w.accountant, 'GET', '/api/opening-balances/current'));
      ok(await call(w.app, w.accountant, 'PUT', `/api/opening-balances/${openingId}/sections/${section}`, { rows, expectedRevision: current.opening.updatedAt }));
    };
    await put('cash_bank', [{ accountId: bank!.id, debitPaise: 2_000_000 }]);
    await put('party_dues', [{ partyId: w.mhVendorId, creditPaise: 2_000_000, docNo: 'OLD 9', docDate: '2026-11-01', ref: { kind: 'bill' } }]);
    for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify']] as const) {
      ok(await call(w.app, user, 'POST', `/api/opening-balances/${openingId}/${action}`, {}));
    }
    // Re-review N-1: before the approval, 4f lists the posted OLD-9 that the opening also holds, and
    // the approval refuses it.
    const [inDues, inDuesList] = section('4f');
    const duesCount = async () => Number((await run(inDues!))[0]!.bill_in_opening_dues_expect_0);
    expect(await duesCount()).toBe(1);
    expect(await run(inDuesList!)).toMatchObject([{ kind: 'supplier bill', bill_no: 'OLD-9', status: 'posted', opening_doc_no: 'OLD 9', opening_status: 'verified' }]);
    const refused = await call(w.app, w.owner, 'POST', `/api/opening-balances/${openingId}/approve`, {});
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().code).toBe('OPENING_BILLS_IN_APP');
    // The state code before N-1 could leave: the opening approved with OLD-9 in the app. The old due's
    // number is moved away for the approval and back after it, with triggers off, as a superuser can.
    const docNo = (to: string) =>
      w.db.transaction(async (tx) => {
        await tx.execute(sql`set local session_replication_role = replica`);
        await tx.execute(sql`update opening_balance_rows set doc_no = ${to} where opening_id = ${openingId} and section = 'party_dues'`);
      });
    await docNo('OLD 9 ELSEWHERE');
    expect(await duesCount()).toBe(0);
    ok(await call(w.app, w.owner, 'POST', `/api/opening-balances/${openingId}/approve`, {}));
    await docNo('OLD 9');
    expect(Number((await run(before!))[0]!.before_opening_expect_0)).toBe(0);
    expect(Number((await run(inOpening!))[0]!.bill_in_opening_expect_0)).toBe(1);
    expect(await duesCount()).toBe(1);
    // An entry dated before the start day, as the code before C-1 let through. Entries are immutable,
    // so the row is moved with triggers off, as a superuser can.
    await w.db.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.execute(sql`update journal_entries set date = '2026-11-28' where id = ${raEntryId}`);
    });
    expect(Number((await run(before!))[0]!.before_opening_expect_0)).toBe(1);
  });
});
