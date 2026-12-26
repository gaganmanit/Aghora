import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DOC_TYPES } from '@aghora/shared';
import { postEntry } from '../accounting/posting.js';
import { getDocType, isRegisteredDocType } from '../approvals/workflow.js';
import { projects } from '../db/schema/masters.js';
import { stockTransfers } from '../db/schema/inventory.js';
import { call, voucherWorld, type Signed } from '../test/fixtures.js';
import { openDocuments, POSTING_DOC_PATHS, postingDocTypes } from './monthClose.js';

/**
 * Review I-3: the month lock's "owner only when documents are open" rule counts every document
 * type that posts, read from the registry, so a stock transfer waiting for approval counts and a
 * new posting type cannot be missed.
 */
let w: Awaited<ReturnType<typeof voucherWorld>>;
let otherProject: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const lock = (u: Signed, month: string) => call(w.app, u, 'POST', `/api/periods/${month}/lock`);

beforeAll(async () => {
  w = await voucherWorld();
  const [p] = await w.db.insert(projects).values({ code: 'P-2', name: 'Second site', type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' }).returning({ id: projects.id });
  otherProject = p!.id;
  // A posting in November so the month has books to close.
  await w.db.transaction((tx) =>
    postEntry(tx, {
      date: '2026-11-10', narration: 'Fictional site expense', sourceType: 'month_lock_fixture', sourceId: randomUUID(), prefix: 'JV',
      lines: [{ accountId: w.A['5100']!, projectId: w.projectId, debitPaise: 10_000 }, { accountId: w.A['1110']!, creditPaise: 10_000 }],
    }, { id: w.owner.id, role: 'owner' }),
  );
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('posting document types come from the registry', () => {
  it('every registered type whose approval calls postEntry is counted', () => {
    const posting = postingDocTypes();
    for (const t of DOC_TYPES) {
      if (!isRegisteredDocType(t)) continue;
      // A new type that posts on approval but keeps no journal entry on its table fails here.
      if (/\bpostEntry\)?\(/.test(getDocType(t).post.toString())) expect(posting, t).toContain(t);
    }
    expect(posting).toEqual(expect.arrayContaining(['voucher', 'purchase_bill', 'sales_invoice', 'wage_sheet', 'grn', 'ra_bill', 'debit_note', 'wastage', 'stock_audit', 'asset_writeoff', 'site_cash', 'stock_transfer', 'opening_balance']));
    // Pass 12, 1.4: the client's measurement book numbers and locks a sheet; it posts nothing.
    expect(isRegisteredDocType('job_measurement')).toBe(true);
    expect(getDocType('job_measurement').postsToLedger).toBe(false);
    expect(posting).not.toContain('job_measurement');
    // Pass 13, 2.5: a returned cheque is no document of its own; it posts through the voucher (its
    // receipt's cancel step, a reversal in the month the cheque came back), so the month lock already
    // counts it with the vouchers.
    expect((DOC_TYPES as readonly string[]).includes('cheque_return')).toBe(false);
    expect(posting).toContain('voucher');
  });

  it('every posting type links to its own page', () => {
    for (const t of postingDocTypes()) expect(POSTING_DOC_PATHS[t] ?? `no page for ${t}`, t).toMatch(/^\/.+\/$/);
  });
});

describe('month lock with a stock transfer waiting (I-3)', () => {
  it('an open transfer makes the accountant\'s lock 409, and the owner may lock', async () => {
    const [t] = await w.db
      .insert(stockTransfers)
      .values({ fromProjectId: w.projectId, toProjectId: otherProject, transferDate: '2026-11-28', createdBy: w.accountant.id })
      .returning({ id: stockTransfers.id });
    const open = await openDocuments(w.db, '2026-11-01', '2026-11-30');
    expect(open).toEqual([expect.objectContaining({ docType: 'stock_transfer', id: t!.id, link: `/stock-control/transfers/${t!.id}` })]);
    const refused = await lock(w.accountant, '2026-11');
    expect(refused.statusCode).toBe(409);
    expect(JSON.parse(refused.body).code).toBe('OPEN_DOCUMENTS_OWNER_LOCKS');
    ok(await lock(w.owner, '2026-11'));
  });
});
