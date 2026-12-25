import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultAgreement } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { auditLog } from '../db/schema/documents.js';
import { projects } from '../db/schema/masters.js';
import { signedConstructionAgreements } from '../db/schema/sales.js';
import { addDays } from './common.js';
import { setSetting } from '../masters/settings.js';
import { COMPANY_GSTIN, call, multipart, SAMPLE, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { agreementPdfFixture, uploadSignedAgreement } from './agreementFixture.js';

let w: VoucherWorld;
let sequence = 0;
const today = todayIst();
beforeAll(async () => {
  w = await voucherWorld();
  // Pass 11, 2.1: a quotation adding GST goes out with the firm's GSTIN (or the approver's confirmation).
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
});
afterAll(async () => {
  await w?.ctx.close();
});
const go = (actor: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w.app, actor, method, path, body);
async function ok(res: Awaited<ReturnType<typeof go>>, status = 200) {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
}
async function fail(res: Awaited<ReturnType<typeof go>>, status: number, code: string) {
  expect(res.statusCode, res.body).toBe(status);
  expect(res.json().code).toBe(code);
}
async function acceptedQuote(extra = false) {
  const lead = await ok(
    await go(w.accountant, 'POST', '/api/leads', {
      name: 'Fictional signed client',
      phone: '9826000099',
      source: 'referral',
      location: 'Bhopal',
    }),
    201,
  );
  const q = await ok(
    await go(w.accountant, 'POST', '/api/quotations', {
      leadId: lead.id,
      quoteDate: today,
      validUntil: addDays(today, 30),
      floors: [{ name: 'Ground floor', areaSqft: '1000' }],
      tiers: [
        { tier: 'essential', ratePaise: 145000 },
        { tier: 'smart', ratePaise: 155000 },
        { tier: 'premium', ratePaise: 170000 },
      ],
      stages: [
        { name: 'Advance', bps: 1000 },
        { name: 'Handover', bps: 9000 },
      ],
    }),
    201,
  );
  if (extra) {
    const state = await ok(await go(w.owner, 'GET', `/api/quotations/${q.id}/agreement`));
    const draft = defaultAgreement('premium');
    draft.items = [{ kind: 'service', description: 'Landscape design', qty: '1', unit: 'job', ratePaise: 500000, allowancePaise: 0 }];
    await ok(await go(w.owner, 'PUT', `/api/quotations/${q.id}/agreement`, { revision: 0, basis: state.basis, draft }));
  }
  await ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
  await ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
  await ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/send`, {}));
  return ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/accept`, { tier: 'premium' }));
}
function conversion(q: { id: string }, revision?: number) {
  return {
    quotationId: q.id,
    tier: 'premium',
    agreementRevision: revision,
    client: { partyId: w.clientId },
    project: { code: 'SIGNED-' + ++sequence, name: 'Fictional house', siteAddress: 'Bhopal', stateCode: '23' },
    bookingDate: today,
  };
}
async function prebooking(extra = false) {
  const q = await acceptedQuote(extra);
  const b = await ok(await go(w.owner, 'POST', `/api/leads/${q.leadId}/convert`, conversion(q, extra ? 1 : undefined)), 201);
  expect(b).toMatchObject({ stage: 'pre_booking', agreementDate: null, signedAgreement: null });
  return { q, b };
}
function fields(q: any, b: any, patch: Record<string, string> = {}) {
  return {
    clientSigner: 'Fictional Client',
    aghoraSigner: 'Fictional Partner',
    clientSignedOn: today,
    aghoraSignedOn: today,
    clientConfirmed: 'true',
    aghoraConfirmed: 'true',
    quotationId: q.id,
    quotationVersion: String(q.version),
    agreementRevision: String(b.agreementRevision ?? 0),
    tier: b.tier,
    taxablePaise: String(b.agreementValuePaise),
    ...patch,
  };
}

describe('signed construction agreement evidence', () => {
  it('rejects date-only execution and cannot execute turnkey conversion without a signed copy', async () => {
    const q = await acceptedQuote();
    const body = { ...conversion(q), agreementDate: today };
    const endpoint = `/api/leads/${q.leadId}/convert`;
    await fail(await go(w.accountant, 'POST', endpoint, body), 403, 'AGREEMENT_NEEDS_APPROVER');
    await fail(await go(w.manager, 'POST', endpoint, { ...body, agreementValuePaise: 1 }), 403, 'OWNER_APPROVAL_REQUIRED');
    await fail(await go(w.owner, 'POST', endpoint, body), 422, 'SIGNED_COPY_REQUIRED');
    expect(await w.db.select().from(projects).where(eq(projects.code, body.project.code))).toHaveLength(0);
    const b = await ok(await go(w.owner, 'POST', endpoint, conversion(q)), 201);
    await fail(await go(w.owner, 'POST', `/api/bookings/${b.id}/agreement`, { agreementDate: today }), 422, 'SIGNED_COPY_REQUIRED');
    await fail(await go(w.owner, 'GET', `/api/bookings/${b.id}/signed-agreement`), 404, 'FILE_NOT_FOUND');
    expect((await ok(await go(w.owner, 'GET', `/api/bookings/${b.id}`))).stage).toBe('pre_booking');
  });

  it('retains the PDF, both signers, exact quotation revision, hash and audit record', async () => {
    const { q, b } = await prebooking(true);
    const pdf = agreementPdfFixture('Negotiated Premium agreement revision 1');
    const digest = createHash('sha256').update(pdf).digest('hex');
    const body = await ok(await uploadSignedAgreement(w.app, w.owner, b.id, fields(q, b), pdf));
    expect(body).toMatchObject({
      stage: 'booked',
      agreementDate: today,
      agreementRevision: 1,
      signedAgreement: {
        clientSigner: 'Fictional Client',
        aghoraSigner: 'Fictional Partner',
        clientSignedOn: today,
        aghoraSignedOn: today,
        recordedBy: w.owner.id,
        sha256: digest,
        bytes: pdf.length,
        agreementRevision: 1,
        quotationId: q.id,
        quotationVersion: q.version,
        tier: 'premium',
        taxablePaise: 170500000,
      },
    });
    expect(body.signedAgreement.recordedAt).toBeTruthy();
    const summary = await ok(await go(w.owner,'GET','/api/agreements'));
    expect(summary).toContainEqual(expect.objectContaining({quotationId:q.id,revision:1,signedCopyOnFile:true}));
    const agreement = await ok(await go(w.owner,'GET',`/api/quotations/${q.id}/agreement`));
    expect(agreement).toMatchObject({signedCopyOnFile:true,editable:false});
    expect(body.signedAgreement.recorderName).toBeTruthy();
    const [retained] = await w.db.select().from(signedConstructionAgreements).where(eq(signedConstructionAgreements.bookingId, b.id));
    expect(retained?.sha256).toBe(digest);
    expect(retained?.pdf.equals(pdf)).toBe(true);
    const downloaded = await go(w.accountant, 'GET', `/api/bookings/${b.id}/signed-agreement`);
    expect(downloaded.statusCode, downloaded.body).toBe(200);
    expect(downloaded.headers['content-type']).toMatch(/^application\/pdf/);
    expect(downloaded.rawPayload.equals(pdf)).toBe(true);
    expect(downloaded.headers['content-disposition']).toContain('.pdf');
    expect(downloaded.headers['x-content-type-options']).toBe('nosniff');
    expect(createHash('sha256').update(downloaded.rawPayload).digest('hex')).toBe(digest);
    const audits = await w.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entity, 'bookings'), eq(auditLog.entityId, b.id), eq(auditLog.action, 'agreement')));
    expect(audits).toHaveLength(1);
    expect(audits[0]?.after).toMatchObject({ sha256: digest });
    await fail(await uploadSignedAgreement(w.app, w.owner, b.id, fields(q, b)), 409, 'INVALID_TRANSITION');
    await expect(
      w.db.execute(sql`update signed_construction_agreements set client_signer='Replacement' where booking_id=${b.id}`),
    ).rejects.toThrow();
    await expect(w.db.execute(sql`delete from signed_construction_agreements where booking_id=${b.id}`)).rejects.toThrow();
    await expect(w.db.execute(sql`truncate signed_construction_agreements`)).rejects.toThrow();
    await ok(await go(w.owner, 'POST', `/api/bookings/${b.id}/cancel`, { reason: 'Synthetic cancellation' }));
    expect((await go(w.owner, 'GET', `/api/bookings/${b.id}/signed-agreement`)).rawPayload.equals(pdf)).toBe(true);
  });

  it('requires explicit confirmation of both signatures and real nonfuture dates', async () => {
    const { q, b } = await prebooking();
    for (const patch of [
      { clientConfirmed: 'false' },
      { aghoraConfirmed: 'false' },
      { clientSigner: '' },
      { aghoraSigner: '' },
      { clientSignedOn: '2026-02-30' },
    ] as Record<string, string>[]) {
      await fail(await uploadSignedAgreement(w.app, w.owner, b.id, fields(q, b, patch)), 400, 'VALIDATION');
    }
    await fail(await uploadSignedAgreement(w.app, w.owner, b.id, fields(q, b, { clientSignedOn: addDays(today, 1) })), 422, 'BAD_DATE');
    await fail(
      await uploadSignedAgreement(
        w.app,
        w.owner,
        b.id,
        fields(q, b, { clientSignedOn: addDays(today, -1), aghoraSignedOn: addDays(today, -1) }),
      ),
      422,
      'BAD_DATE',
    );
    expect((await ok(await go(w.owner, 'GET', `/api/bookings/${b.id}`))).stage).toBe('pre_booking');
    await fail(await uploadSignedAgreement(w.app, w.owner, b.id, fields(q, b, { clientSignedOn: addDays(today, -1) })), 422, 'BAD_DATE');
    const signed = await ok(await uploadSignedAgreement(w.app, w.manager, b.id, fields(q, b)));
    expect(signed).toMatchObject({
      stage: 'booked', agreementDate: today, agreementRevision: 0,
      signedAgreement: { agreementRevision: 0, clientSignedOn: today, aghoraSignedOn: today },
    });
  });

  it('rejects absent files, disguised images, truncated PDF content and oversized files', async () => {
    const { q, b } = await prebooking();
    const empty = multipart(fields(q, b));
    await fail(
      await w.app.inject({
        method: 'POST',
        url: `/api/bookings/${b.id}/signed-agreement`,
        headers: { authorization: `Bearer ${w.owner.token}`, ...empty.headers },
        payload: empty.payload,
      }),
      400,
      'FILE_REQUIRED',
    );
    for (const content of [SAMPLE.png, SAMPLE.pdf, Buffer.from('%PDF-1.7\n%%EOF')]) {
      await fail(await uploadSignedAgreement(w.app, w.owner, b.id, fields(q, b), content), 415, 'UNSUPPORTED_FILE');
    }
    const big = Buffer.concat([agreementPdfFixture(), Buffer.alloc(15 * 1024 * 1024 + 1)]);
    await fail(await uploadSignedAgreement(w.app, w.owner, b.id, fields(q, b), big), 413, 'FILE_TOO_LARGE');
    expect((await ok(await go(w.owner, 'GET', `/api/bookings/${b.id}`))).signedAgreement).toBeNull();
  });

  it('checks approval before upload and protects evidence from site roles', async () => {
    const { q, b } = await prebooking(true);
    await fail(await uploadSignedAgreement(w.app, w.accountant, b.id, fields(q, b)), 403, 'FORBIDDEN');
    await fail(await uploadSignedAgreement(w.app, w.supervisor, b.id, fields(q, b)), 403, 'FORBIDDEN');
    await fail(await uploadSignedAgreement(w.app, w.manager, b.id, fields(q, b)), 403, 'OWNER_APPROVAL_REQUIRED');
    await ok(await uploadSignedAgreement(w.app, w.owner, b.id, fields(q, b)));
    await fail(await go(w.supervisor, 'GET', `/api/bookings/${b.id}/signed-agreement`), 403, 'FORBIDDEN');
  });

  it('rejects the wrong commercial basis and duplicate concurrent execution', async () => {
    const { q, b } = await prebooking(true);
    for (const patch of [
      { quotationId: '00000000-0000-4000-8000-000000000000' },
      { quotationVersion: '999' },
      { agreementRevision: '0' },
      { tier: 'smart' },
      { taxablePaise: '170000000' },
    ] as Record<string, string>[]) {
      await fail(await uploadSignedAgreement(w.app, w.owner, b.id, fields(q, b, patch)), 409, 'AGREEMENT_CONFLICT');
    }
    const requests = await Promise.all([
      uploadSignedAgreement(w.app, w.owner, b.id, fields(q, b)),
      uploadSignedAgreement(w.app, w.owner, b.id, fields(q, b)),
    ]);
    expect(requests.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(requests.find((r) => r.statusCode === 409)?.json().code).toBe('INVALID_TRANSITION');
    const audit = await w.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entity, 'bookings'), eq(auditLog.entityId, b.id), eq(auditLog.action, 'agreement')));
    expect(audit).toHaveLength(1);
  });
  it('prevents a signed PDF from being assigned to a different booking', async () => {
    const first = await prebooking();
    const second = await prebooking();
    const bytes = agreementPdfFixture('One synthetic signed agreement');
    await ok(await uploadSignedAgreement(w.app, w.owner, first.b.id, fields(first.q, first.b), bytes));
    await fail(await uploadSignedAgreement(w.app, w.owner, second.b.id, fields(second.q, second.b), bytes), 409, 'SIGNED_COPY_REUSED');
    expect((await ok(await go(w.owner, 'GET', `/api/bookings/${second.b.id}`))).stage).toBe('pre_booking');
  });

  it('rejects ambiguous repeated metadata and multiple file parts', async () => {
    const { q, b } = await prebooking();
    const pdf = agreementPdfFixture('Ambiguous upload test');
    const body = multipart(fields(q, b), { filename: 'copy.pdf', content: pdf, contentType: 'application/pdf' });
    const boundary = body.headers['content-type']!.split('boundary=')[1]!;
    const repeated = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="clientSigner"\r\n\r\nSomeone Else\r\n`);
    const duplicateField = Buffer.concat([repeated, body.payload]);
    const post = (payload: Buffer) =>
      w.app.inject({
        method: 'POST',
        url: `/api/bookings/${b.id}/signed-agreement`,
        headers: { authorization: `Bearer ${w.owner.token}`, ...body.headers },
        payload,
      });
    await fail(await post(duplicateField), 400, 'VALIDATION');
    const final = Buffer.from(`--${boundary}--\r\n`);
    const secondFile = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="second.pdf"\r\nContent-Type: application/pdf\r\n\r\n`,
      ),
      pdf,
      Buffer.from('\r\n'),
      final,
    ]);
    await fail(await post(Buffer.concat([body.payload.subarray(0, body.payload.length - final.length), secondFile])), 400, 'VALIDATION');
    expect((await ok(await go(w.owner, 'GET', `/api/bookings/${b.id}`))).signedAgreement).toBeNull();
  });
});
