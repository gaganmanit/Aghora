import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { qaTemplates } from '../db/schema/quality.js';
import { systemAccount } from '../accounting/accounts.js';
import { attachReceipt, billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';
import { STARTER_TEMPLATES } from './starter-templates.js';

let w: BillWorld;
let rcc: { id: string; itemCount: number };

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const code = (res: { statusCode: number; body: string }) => JSON.parse(res.body).code as string;
const photo = (u: Signed, docType: string, docId: string) => upload(w.app, u, { docType, docId }, { filename: 'site.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });

/** An inspection filled in by the supervisor: every check passes except those in `fails`. */
async function inspect(opts: { milestone?: string; fails?: number[]; reinspectionOf?: string; location?: string }) {
  const q = ok(
    await call(w.app, w.supervisor, 'POST', '/api/qa-inspections', {
      projectId: w.projectId,
      templateId: rcc.id,
      inspectionDate: '2026-12-08',
      location: opts.location ?? 'Plinth beams, grid A-D',
      milestone: opts.milestone,
      reinspectionOf: opts.reinspectionOf,
    }),
    201,
  );
  const fails = new Set(opts.fails ?? []);
  ok(
    await call(w.app, w.supervisor, 'PATCH', `/api/qa-inspections/${q.id}`, {
      items: q.items.map((i: { lineNo: number }) => ({ lineNo: i.lineNo, result: fails.has(i.lineNo) ? 'fail' : 'pass', remark: fails.has(i.lineNo) ? 'Cover blocks missing at two places' : null })),
    }),
  );
  ok(await photo(w.supervisor, 'qa_inspection', q.id), 201);
  ok(await call(w.app, w.supervisor, 'POST', `/api/qa-inspections/${q.id}/submit`, {}));
  return q.id as string;
}

beforeAll(async () => {
  w = await billWorld();
  const templates = ok(await call(w.app, w.supervisor, 'GET', '/api/qa-templates'));
  rcc = templates.find((t: { code: string }) => t.code === 'RCC-SLAB');
}, 60_000);

afterAll(async () => {
  await w?.ctx.close();
});

describe('checklist templates', () => {
  it('seeds the Indian residential starter checklists once, and only managers edit them', async () => {
    const all = ok(await call(w.app, w.manager, 'GET', '/api/qa-templates'));
    expect(all.map((t: { code: string }) => t.code).sort()).toEqual(STARTER_TEMPLATES.map((t) => t.code).sort());
    expect(rcc.itemCount).toBeGreaterThan(8);
    expect((await call(w.app, w.supervisor, 'POST', '/api/qa-templates', { code: 'X', name: 'x', stage: 'finishing', items: [{ text: 'a' }] })).statusCode).toBe(403);
    const t = ok(await call(w.app, w.manager, 'POST', '/api/qa-templates', { code: 'gate-1', name: 'Main gate', stage: 'finishing', items: [{ text: 'Hinges greased', critical: false }] }), 201);
    expect(t.code).toBe('GATE-1');
    expect(code(await call(w.app, w.manager, 'POST', '/api/qa-templates', { code: 'GATE-1', name: 'x', stage: 'finishing', items: [{ text: 'a' }] }))).toBe('CODE_TAKEN');
    const [row] = await w.db.select().from(qaTemplates).where(eq(qaTemplates.code, 'RCC-SLAB'));
    expect(row!.stage).toBe('rcc_slab');
  });
});

describe('inspections and the billing gate', () => {
  let failed: string;
  let invoiceId: string;

  it('a submitted checklist needs every check, a remark for each fail and a photo', async () => {
    const q = ok(await call(w.app, w.supervisor, 'POST', '/api/qa-inspections', { projectId: w.projectId, templateId: rcc.id, inspectionDate: '2026-12-08', location: 'Slab 1' }), 201);
    expect(code(await call(w.app, w.supervisor, 'POST', `/api/qa-inspections/${q.id}/submit`, {}))).toBe('CHECKLIST_INCOMPLETE');
    ok(await call(w.app, w.supervisor, 'PATCH', `/api/qa-inspections/${q.id}`, { items: q.items.map((i: { lineNo: number }) => ({ lineNo: i.lineNo, result: i.lineNo === 1 ? 'fail' : 'na' })) }));
    expect(code(await call(w.app, w.supervisor, 'POST', `/api/qa-inspections/${q.id}/submit`, {}))).toBe('REMARK_REQUIRED');
    ok(await call(w.app, w.supervisor, 'PATCH', `/api/qa-inspections/${q.id}`, { items: [{ lineNo: 1, result: 'pass' }] }));
    expect(code(await call(w.app, w.supervisor, 'POST', `/api/qa-inspections/${q.id}/submit`, {}))).toBe('ATTACHMENT_REQUIRED');
    // Supervisors are kept to their sites.
    expect((await call(w.app, w.supervisor, 'POST', '/api/qa-inspections', { projectId: w.otherProjectId, templateId: rcc.id, inspectionDate: '2026-12-08', location: 'x' })).statusCode).toBe(403);
    ok(await call(w.app, w.supervisor, 'POST', `/api/qa-inspections/${q.id}/discard`, {}));
  });

  it('a failed inspection of a milestone blocks the gate as soon as it is submitted', async () => {
    failed = await inspect({ milestone: 'Plinth  Level', fails: [2, 3] });
    const gate = ok(await call(w.app, w.accountant, 'GET', `/api/quality/gate?projectId=${w.projectId}&milestone=plinth%20level`));
    expect(gate.blocked).toBe(true);
    expect(gate.reasons[0]).toMatch(/awaiting sign-off: 2 checks need rework/);
    // Another milestone is free.
    expect(ok(await call(w.app, w.accountant, 'GET', `/api/quality/gate?projectId=${w.projectId}&milestone=Slab%201`)).blocked).toBe(false);
    expect((await call(w.app, w.supervisor, 'GET', `/api/quality/gate?projectId=${w.projectId}`)).statusCode).toBe(403);
    // Manager signs off the failure.
    const signed = ok(await call(w.app, w.manager, 'POST', `/api/qa-inspections/${failed}/approve`, {}));
    expect(signed).toMatchObject({ status: 'posted', result: 'fail', open: true });
    expect(signed.docNo).toMatch(/^QI\/26-27\//);
    expect(ok(await call(w.app, w.accountant, 'GET', `/api/quality/milestones?projectId=${w.projectId}`))).toEqual([{ milestone: 'Plinth  Level', blocked: true }]);
  });

  it('the sales invoice of that milestone cannot be approved until a re-inspection passes', async () => {
    const inv = ok(
      await call(w.app, w.accountant, 'POST', '/api/sales-invoices', {
        partyId: w.gstClientId,
        projectId: w.projectId,
        invoiceDate: '2026-12-11',
        placeOfSupply: '23',
        milestone: 'Plinth level',
        lines: [{ description: 'Running bill 2: plinth', taxablePaise: 5_00_000_00, gstBps: 1800 }],
      }),
      201,
    );
    invoiceId = inv.id;
    expect(inv.milestone).toBe('Plinth level');
    ok(await call(w.app, w.accountant, 'POST', `/api/sales-invoices/${invoiceId}/submit`, {}));
    ok(await call(w.app, w.manager, 'POST', `/api/sales-invoices/${invoiceId}/verify`, {}));
    const refused = await call(w.app, w.owner, 'POST', `/api/sales-invoices/${invoiceId}/approve`, {});
    expect(refused.statusCode).toBe(409);
    expect(code(refused)).toBe('QA_GATE_BLOCKED');

    // A re-inspection must re-check a failed one of the same project.
    const passed = await inspect({ milestone: 'Plinth level', reinspectionOf: failed });
    expect(code(await call(w.app, w.supervisor, 'POST', '/api/qa-inspections', { projectId: w.projectId, templateId: rcc.id, inspectionDate: '2026-12-09', location: 'x', reinspectionOf: passed }))).toBe('BAD_REINSPECTION');
    // Still blocked until the re-inspection is signed off.
    expect(code(await call(w.app, w.owner, 'POST', `/api/sales-invoices/${invoiceId}/approve`, {}))).toBe('QA_GATE_BLOCKED');
    ok(await call(w.app, w.manager, 'POST', `/api/qa-inspections/${passed}/approve`, {}));
    const original = ok(await call(w.app, w.manager, 'GET', `/api/qa-inspections/${failed}`));
    expect(original.open).toBe(false);
    expect(original.resolvedBy).toBe(passed);
    const posted = ok(await call(w.app, w.owner, 'POST', `/api/sales-invoices/${invoiceId}/approve`, {}));
    expect(posted.status).toBe('posted');
  });

  it('invoices without a milestone are not held', async () => {
    await inspect({ milestone: 'Slab 2', fails: [1] });
    const inv = ok(await call(w.app, w.accountant, 'POST', '/api/sales-invoices', { partyId: w.gstClientId, projectId: w.projectId, invoiceDate: '2026-12-11', placeOfSupply: '23', lines: [{ description: 'Extra work', taxablePaise: 10_000_00, gstBps: 1800 }] }), 201);
    ok(await call(w.app, w.accountant, 'POST', `/api/sales-invoices/${inv.id}/submit`, {}));
    ok(await call(w.app, w.manager, 'POST', `/api/sales-invoices/${inv.id}/verify`, {}));
    ok(await call(w.app, w.owner, 'POST', `/api/sales-invoices/${inv.id}/approve`, {}));
  });
});

describe('snags, handover and DLP', () => {
  let snag: { id: string; docNo: string };
  let handoverId: string;
  let ticketId: string;

  it('logs snags per unit with photos; the handover waits until every snag of the unit is closed', async () => {
    snag = ok(
      await call(w.app, w.supervisor, 'POST', '/api/snags', {
        projectId: w.projectId,
        unit: 'Flat 302',
        location: 'Master bathroom',
        description: 'Floor slope towards the door; water stands near the drain',
        category: 'tiling',
        severity: 'major',
        assigneeType: 'contractor',
        assigneeContractorId: w.contractorId,
        dueDate: '2026-12-20',
      }),
      201,
    );
    expect(snag.docNo).toMatch(/^SNG\/26-27\//);
    ok(await photo(w.supervisor, 'snag', snag.id), 201);
    const h = ok(
      await call(w.app, w.manager, 'POST', '/api/handovers', {
        projectId: w.projectId,
        unit: 'flat  302',
        handoverDate: '2026-12-11',
        receivedBy: 'Mr Verma',
        dlpMonths: 12,
        checklist: [
          { label: 'Main door keys (2 sets)', handed: true },
          { label: 'Warranty cards and manuals', handed: false, note: 'Lift card to follow' },
        ],
      }),
      201,
    );
    handoverId = h.id;
    expect(h.dlpEndsOn).toBe('2027-12-10');
    expect(h.snags).toMatchObject({ total: 1, closed: 0 });
    expect(code(await call(w.app, w.manager, 'POST', '/api/handovers', { projectId: w.projectId, unit: 'Flat 302', handoverDate: '2026-12-11', receivedBy: 'x', dlpMonths: 12, checklist: [] }))).toBe('UNIT_HANDOVER_EXISTS');
    expect(code(await call(w.app, w.manager, 'POST', `/api/handovers/${handoverId}/submit`, {}))).toBe('SNAGS_OPEN');
    expect((await call(w.app, w.supervisor, 'POST', '/api/handovers', { projectId: w.projectId, unit: 'Flat 303', handoverDate: '2026-12-11', receivedBy: 'x', dlpMonths: 12, checklist: [] })).statusCode).toBe(403);
  });

  it('a fix needs an after-photo and a manager’s check; a rejected fix reopens the snag', async () => {
    const s1 = ok(await call(w.app, w.supervisor, 'POST', `/api/snags/${snag.id}/fixes`, { note: 'Retiled with slope' }), 201);
    const fixId = s1.fixes[0].id;
    expect(code(await call(w.app, w.supervisor, 'POST', `/api/snags/${snag.id}/fixes`, { note: 'again' }))).toBe('FIX_IN_PROGRESS');
    expect(code(await call(w.app, w.supervisor, 'POST', `/api/rectifications/${fixId}/submit`, {}))).toBe('ATTACHMENT_REQUIRED');
    ok(await photo(w.supervisor, 'rectification', fixId), 201);
    expect(ok(await call(w.app, w.supervisor, 'POST', `/api/rectifications/${fixId}/submit`, {})).status).toBe('fixed');
    expect(code(await call(w.app, w.manager, 'POST', `/api/rectifications/${fixId}/reject`, {}))).toBe('COMMENT_REQUIRED');
    expect(ok(await call(w.app, w.manager, 'POST', `/api/rectifications/${fixId}/reject`, { comment: 'Water still stands' })).status).toBe('open');

    // The rejected fix goes back to its recorder to redo: no second fix meanwhile.
    expect(code(await call(w.app, w.supervisor, 'POST', `/api/snags/${snag.id}/fixes`, { note: 'Drain lowered by 10 mm' }))).toBe('FIX_IN_PROGRESS');
    const fix2 = fixId;
    ok(await photo(w.supervisor, 'rectification', fix2), 201);
    ok(await call(w.app, w.supervisor, 'POST', `/api/rectifications/${fix2}/submit`, {}));
    // The supervisor cannot accept their own fix.
    expect((await call(w.app, w.supervisor, 'POST', `/api/rectifications/${fix2}/approve`, {})).statusCode).toBe(403);
    const closed = ok(await call(w.app, w.manager, 'POST', `/api/rectifications/${fix2}/approve`, {}));
    expect(closed.status).toBe('closed');
    expect(closed.closedAt).toBeTruthy();
  });

  it('issues the handover certificate (HC number) once snags are closed', async () => {
    ok(await call(w.app, w.manager, 'POST', `/api/handovers/${handoverId}/submit`, {}));
    expect((await call(w.app, w.manager, 'POST', `/api/handovers/${handoverId}/approve`, {})).statusCode).toBe(403); // not the preparer
    const issued = ok(await call(w.app, w.owner, 'POST', `/api/handovers/${handoverId}/approve`, {}));
    expect(issued).toMatchObject({ status: 'posted', dlpActive: true, clientName: null });
    expect(issued.docNo).toMatch(/^HC\/26-27\//);
    expect(issued.issuedAt).toBeTruthy();
    expect(issued.company.name).toBeTruthy();
    expect(issued.snags).toMatchObject({ total: 1, closed: 1, pending: [] });
    expect(issued.certificateSnapshot).toMatchObject({ version: 1, closedSnags: 1, warranties: [] });
  });

  it('client defect tickets during the DLP are routed to the contractor and hold retention', async () => {
    const before = ok(await call(w.app, w.accountant, 'GET', `/api/dlp/retention-gate?projectId=${w.projectId}`));
    expect(before).toMatchObject({ blocked: true, dlpEndsOn: '2027-12-10', handedOverUnits: 1, dlpExpired: false });
    const t = ok(
      await call(w.app, w.manager, 'POST', '/api/dlp-tickets', {
        projectId: w.projectId,
        handoverId,
        reportedOn: '2026-12-12',
        reportedBy: 'Mrs Verma',
        description: 'Seepage on the bedroom wall after rain',
        category: 'waterproofing',
        severity: 'major',
        contractorId: w.contractorId,
      }),
      201,
    );
    ticketId = t.id;
    expect(t.docNo).toMatch(/^DT\/26-27\//);
    expect(t.dueDate).toBe('2026-12-19'); // 7-day SLA by default
    expect(code(await call(w.app, w.manager, 'POST', '/api/dlp-tickets', { projectId: w.projectId, handoverId, reportedOn: '2026-12-01', reportedBy: 'x', description: 'x', category: 'civil', severity: 'minor' }))).toBe('BAD_DATE');
    // After the DLP the gate is still held by the open ticket.
    const later = ok(await call(w.app, w.accountant, 'GET', `/api/dlp/retention-gate?projectId=${w.projectId}&contractorId=${w.contractorId}&asOf=2028-01-01`));
    expect(later.blocked).toBe(true);
    expect(later.reasons).toHaveLength(1);
    expect(later.openTickets[0]).toMatchObject({ id: ticketId, contractorName: 'Ram Civil Works' });
    // Cannot withdraw a handover with tickets.
    expect(code(await call(w.app, w.owner, 'POST', `/api/handovers/${handoverId}/cancel`, { comment: 'x' }))).toBe('TICKETS_EXIST');

    const t1 = ok(await call(w.app, w.supervisor, 'POST', `/api/dlp-tickets/${ticketId}/fixes`, { note: 'Exterior crack filled, wall repainted' }), 201);
    const fix = t1.fixes[0].id;
    ok(await photo(w.supervisor, 'rectification', fix), 201);
    ok(await call(w.app, w.supervisor, 'POST', `/api/rectifications/${fix}/submit`, {}));
    ok(await call(w.app, w.manager, 'POST', `/api/rectifications/${fix}/approve`, {}));
    const free = ok(await call(w.app, w.accountant, 'GET', `/api/dlp/retention-gate?projectId=${w.projectId}&asOf=2028-01-01`));
    expect(free).toMatchObject({ blocked: false, reasons: [], dlpExpired: true });
    // Today it is still inside the DLP.
    expect(ok(await call(w.app, w.accountant, 'GET', `/api/dlp/retention-gate?projectId=${w.projectId}`)).blocked).toBe(true);
    // A project with nothing handed over is held too.
    expect(ok(await call(w.app, w.accountant, 'GET', `/api/dlp/retention-gate?projectId=${w.otherProjectId}`)).reasons[0]).toMatch(/No unit of this project has been handed over/);
  });

  it('a voucher releasing retention (Dr 2150) is refused while the gate is shut', async () => {
    const pay = async (projectId: string) => {
      const v = ok(
        await call(w.app, w.accountant, 'POST', '/api/vouchers', {
          type: 'payment', date: '2026-12-12', narration: 'Retention released to Ram Civil Works',
          lines: [
            { accountId: (await systemAccount(w.db, '2150')).id, partyId: w.contractorId, projectId, debitPaise: 50_000_00 },
            { accountId: (await systemAccount(w.db, '1110')).id, creditPaise: 50_000_00 },
          ],
        }),
        201,
      );
      await attachReceipt(w, v.id);
      return call(w.app, w.accountant, 'POST', `/api/vouchers/${v.id}/submit`, {});
    };
    // Inside the DLP.
    const inDlp = await pay(w.projectId);
    expect(code(inDlp)).toBe('RETENTION_HELD');
    expect(JSON.parse(inDlp.body).message).toMatch(/defect liability period runs until 2027-12-10/);
    // Nothing handed over yet.
    expect(JSON.parse((await pay(w.otherProjectId)).body).message).toMatch(/No unit of this project has been handed over/);
  });
});

describe('warranties', () => {
  it('keeps the register and lists those ending inside the alert window', async () => {
    const lift = ok(await call(w.app, w.accountant, 'POST', '/api/warranties', { projectId: w.projectId, item: 'Lift (8 passenger)', category: 'lift', vendorName: 'Kone Elevators', startDate: '2026-01-15', periodMonths: 12, reference: 'KN-77812' }), 201);
    expect(lift.endsOn).toBe('2027-01-14');
    expect(lift.state).toBe('expiring');
    const pump = ok(await call(w.app, w.manager, 'POST', '/api/warranties', { projectId: w.projectId, unit: 'Flat 302', item: 'Booster pump', category: 'pump', vendorId: w.vendorId, startDate: '2026-12-11', periodMonths: 24 }), 201);
    expect(pump).toMatchObject({ endsOn: '2028-12-10', state: 'active', vendorName: 'Shree Cement' });
    expect(code(await call(w.app, w.manager, 'POST', '/api/warranties', { projectId: w.projectId, item: 'x', category: 'pump', startDate: '2026-12-11', periodMonths: 24 }))).toBe('VALIDATION');
    expect((await call(w.app, w.supervisor, 'POST', '/api/warranties', { projectId: w.projectId, item: 'x', category: 'pump', vendorName: 'x', startDate: '2026-12-11', periodMonths: 24 })).statusCode).toBe(403);
    ok(await photo(w.accountant, 'warranty', lift.id), 201);
    const expiring = ok(await call(w.app, w.manager, 'GET', '/api/warranties?view=expiring&asOf=2026-12-12'));
    expect(expiring.rows.map((r: { id: string }) => r.id)).toEqual([lift.id]);
    // Supervisors read their sites' register.
    expect(ok(await call(w.app, w.supervisor, 'GET', '/api/warranties')).rows).toHaveLength(2);
    // A warranty that ran out before the handover date is not passed on to the buyer.
    ok(await call(w.app, w.manager, 'POST', '/api/warranties', { projectId: w.projectId, item: 'Site DG set', category: 'other', vendorName: 'Kirloskar dealer', startDate: '2024-01-01', periodMonths: 12 }), 201);
    // The handover lists the unit's warranties and the project-wide ones still running.
    const h = ok(await call(w.app, w.manager, 'GET', `/api/handovers?projectId=${w.projectId}`));
    const detail = ok(await call(w.app, w.manager, 'GET', `/api/handovers/${h[0].id}`));
    expect(detail.warranties).toHaveLength(2);
    expect(detail.warranties.map((x: { item: string }) => x.item)).not.toContain('Site DG set');
    const retired = ok(await call(w.app, w.manager, 'PATCH', `/api/warranties/${pump.id}`, { active: false }));
    expect(retired.state).toBe('retired');
  });
});

describe('quality summary', () => {
  it('gives the pass rate, open fails, snags, DLP tickets and expiring warranties (office roles only)', async () => {
    const s = ok(await call(w.app, w.owner, 'GET', '/api/quality/summary?asOf=2026-12-12'));
    // Signed off: the failed plinth check and its passing re-inspection.
    expect(s.inspections).toMatchObject({ signedOff: 2, passed: 1, passRatePct: 50, openFails: 1, awaitingSignoff: 1 });
    expect(s.snags).toMatchObject({ open: 0, awaitingCheck: 0 });
    expect(s.dlpTickets).toMatchObject({ open: 0, awaitingCheck: 0 });
    expect(s.handovers).toMatchObject({ issued: 1, unitsInDlp: 1 });
    expect(s.warranties).toMatchObject({ alertDays: 60, expiring: 1 });
    expect((await call(w.app, w.supervisor, 'GET', '/api/quality/summary')).statusCode).toBe(403);
  });
});
