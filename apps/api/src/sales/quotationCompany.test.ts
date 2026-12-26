import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { DEFAULT_PAYMENT_STAGES } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { auditLog } from '../db/schema/documents.js';
import { quotations, quoteTiers } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { billWorld, call, COMPANY_GSTIN, type BillWorld, type Signed } from '../test/fixtures.js';
import { addDays } from './common.js';

/** Pass 11, 2.1: the firm's address and GSTIN before a quotation goes out. Names are fictional. */

let w: BillWorld;
let leadId: string;
const today = todayIst();
const ADDRESS = '12 Fictional Road, Bhopal 462001';

const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w.app, user, method, path, body);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
const fails = (res: { statusCode: number; body: string; json(): any }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(res.json().code).toBe(code);
  return res.json();
};

async function make() {
  const tiers = await w.db.select().from(quoteTiers);
  return ok(
    await go(w.accountant, 'POST', '/api/quotations', {
      leadId, quoteDate: today, validUntil: addDays(today, 30), floors: [{ name: 'Ground floor', areaSqft: '1000' }],
      tiers: tiers.map((t) => ({ tier: t.tier, ratePaise: t.ratePaise })), stages: DEFAULT_PAYMENT_STAGES,
    }),
    201,
  );
}

beforeAll(async () => {
  w = await billWorld();
});
afterAll(async () => {
  await w?.ctx.close();
});
beforeEach(async () => {
  await setSetting(w.db, 'company.address', ADDRESS);
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
  leadId = ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Mrs A. Sharma (fictional)', phone: '9899000101', source: 'walk_in', path: 'turnkey' }), 201).id;
});

describe('the firm on a quotation (Pass 11, 2.1)', () => {
  it('an empty address stops approval', async () => {
    await setSetting(w.db, 'company.address', '   ');
    await setSetting(w.db, 'company.gstin', null);
    const q = await make();
    expect(q.companyMissing).toEqual(['COMPANY_ADDRESS_MISSING', 'COMPANY_GSTIN_MISSING']);
    // Submit saves, and says what is missing.
    const submitted = ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
    expect(submitted.status).toBe('submitted');
    expect(submitted.warnings).toEqual(['COMPANY_ADDRESS_MISSING', 'COMPANY_GSTIN_MISSING']);
    const refused = fails(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}), 422, 'COMPANY_ADDRESS_MISSING');
    expect(refused.message).toBe("Enter the firm's address in Settings before a quotation goes out.");
    // Confirming the missing GSTIN does not get round a missing address.
    ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/confirm-no-gstin`, {}));
    fails(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}), 422, 'COMPANY_ADDRESS_MISSING');
    await setSetting(w.db, 'company.address', ADDRESS);
    expect(ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {})).status).toBe('posted');
  });

  it('no GSTIN at 18% needs the confirmation', async () => {
    await setSetting(w.db, 'company.gstin', null);
    const q = await make();
    expect(q.gstBps).toBe(1800);
    const submitted = ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
    expect(submitted.warnings).toEqual(['COMPANY_GSTIN_MISSING']);
    fails(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}), 422, 'QUOTE_GSTIN_UNCONFIRMED');
    // Only someone who may approve it confirms: not its maker, not a supervisor.
    fails(await go(w.accountant, 'POST', `/api/quotations/${q.id}/confirm-no-gstin`, {}), 403, 'FORBIDDEN');
    expect((await go(w.supervisor, 'POST', `/api/quotations/${q.id}/confirm-no-gstin`, {})).statusCode).toBe(403);
    const confirmed = ok(await go(w.manager, 'POST', `/api/quotations/${q.id}/confirm-no-gstin`, {}));
    expect(confirmed.gstinMissingOkBy).toBe(w.manager.id);
    const approved = ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
    expect(approved.status).toBe('posted');
    expect(approved.documentContacts.company).toMatchObject({ companyAddress: ADDRESS, companyGstin: null });
    const [row] = await w.db.select().from(quotations).where(eq(quotations.id, q.id));
    expect(row!.gstinMissingOkBy).toBe(w.manager.id);
    expect(row!.gstinMissingOkAt).not.toBeNull();
    const audits = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'quotations'), eq(auditLog.entityId, q.id), eq(auditLog.action, 'confirm_no_gstin')));
    expect(audits).toHaveLength(1);
    expect(audits[0]!.actorId).toBe(w.manager.id);
  });

  it('with both, the snapshot has both', async () => {
    const q = await make();
    expect(q.companyMissing).toEqual([]);
    const submitted = ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
    expect(submitted.warnings).toEqual([]);
    const approved = ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
    expect(approved.documentContacts.company).toMatchObject({ companyAddress: ADDRESS, companyGstin: COMPANY_GSTIN });
    expect(approved.companyMissing).toEqual([]);
    expect(approved.gstinMissingOkBy).toBeNull();
    // Nothing to confirm once it is approved.
    fails(await go(w.owner, 'POST', `/api/quotations/${q.id}/confirm-no-gstin`, {}), 409, 'INVALID_TRANSITION');
  });
});
