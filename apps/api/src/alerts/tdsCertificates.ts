import type { FastifyInstance } from 'fastify';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ERROR_MESSAGES, TDS_CERTIFICATE_FORM_NOTE, tdsCertificateDue, tdsCertificateGivenSchema, tdsCertificateQuarterSchema } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { complianceFilings, tdsCertificates } from '../db/schema/compliance.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { users } from '../db/schema/identity.js';
import { DomainError } from '../errors.js';
import { tdsQuarter } from '../reports/tdsRegister.js';

/**
 * Pass 10, 4.6 (research A5): the TDS certificates (Form 16A, may now be Form 131 under the
 * Income-tax Act 2025; CA to confirm) owed to each deductee of a quarter. Recording the quarter's
 * statement makes one row per deductee from the statement's working (`tdsQuarter`); each is marked
 * given with its file in Documents.
 */

/** "2026-Q3" → the statement working's financial year ("26-27") and quarter (3). */
function quarterParts(quarter: string): { fy: string; q: 1 | 2 | 3 | 4 } {
  const y = Number(quarter.slice(0, 4));
  return { fy: `${String(y % 100).padStart(2, '0')}-${String((y + 1) % 100).padStart(2, '0')}`, q: Number(quarter.slice(6)) as 1 | 2 | 3 | 4 };
}

interface Deductee {
  partyId: string | null;
  deductee: string;
  pan: string | null;
  tdsPaise: number;
  sections: string[];
}

/** The quarter's deductees, with their TDS (corrections included) and sections. */
async function deducteesOf(db: DbOrTx, quarter: string): Promise<Deductee[]> {
  const { fy, q } = quarterParts(quarter);
  const working = await tdsQuarter(db, fy, q);
  const by = new Map<string, Deductee>();
  for (const d of working.deductions) {
    const key = d.partyId ?? `name:${d.deductee}`;
    const row = by.get(key) ?? { partyId: d.partyId, deductee: d.deductee, pan: d.pan, tdsPaise: 0, sections: [] };
    row.tdsPaise += d.tdsPaise;
    if (!row.sections.includes(d.section)) row.sections.push(d.section);
    by.set(key, row);
  }
  return [...by.values()];
}

/** Adds a row for each deductee of the quarter not yet listed; returns how many it added. Running it twice adds nothing. */
export async function makeCertificates(db: DbOrTx, quarter: string): Promise<number> {
  const dueOn = tdsCertificateDue(quarter);
  let added = 0;
  for (const d of (await deducteesOf(db, quarter)).filter((x) => x.tdsPaise > 0)) {
    if (d.partyId) {
      const rows = await db.insert(tdsCertificates).values({ quarter, partyId: d.partyId, deductee: d.deductee, pan: d.pan, tdsPaise: d.tdsPaise, dueOn }).onConflictDoNothing().returning({ id: tdsCertificates.id });
      added += rows.length;
    } else {
      const [seen] = await db.select({ id: tdsCertificates.id }).from(tdsCertificates).where(and(eq(tdsCertificates.quarter, quarter), isNull(tdsCertificates.partyId), eq(tdsCertificates.deductee, d.deductee)));
      if (seen) continue;
      await db.insert(tdsCertificates).values({ quarter, partyId: null, deductee: d.deductee, pan: d.pan, tdsPaise: d.tdsPaise, dueOn });
      added++;
    }
  }
  return added;
}

/**
 * Whether the quarter's certificates are all given, for the due list. Review M-7: a quarter filed
 * with TDS deducted but no certificate list made yet (filed before Pass 10, or "Make list" not run)
 * is not done: `listNotMade` is true and the item stays open.
 */
export async function certificateState(db: DbOrTx, quarter: string) {
  const [filing] = await db.select({ filedOn: complianceFilings.filedOn }).from(complianceFilings).where(and(eq(complianceFilings.kind, 'tds_return'), eq(complianceFilings.period, quarter)));
  const rows = await db.select({ givenOn: tdsCertificates.givenOn }).from(tdsCertificates).where(eq(tdsCertificates.quarter, quarter));
  const open = rows.filter((r) => !r.givenOn).length;
  const lastGiven = rows.reduce<string | null>((m, r) => (r.givenOn && (!m || r.givenOn > m) ? r.givenOn : m), null);
  const listNotMade = !!filing && rows.length === 0 && (await deducteesOf(db, quarter).catch(() => [])).some((d) => d.tdsPaise > 0);
  return { total: rows.length, open, statementFiled: !!filing, listNotMade, doneOn: filing && open === 0 && !listNotMade ? (lastGiven ?? filing.filedOn) : null };
}

export async function tdsCertificateRoutes(app: FastifyInstance): Promise<void> {
  const readers = [app.authenticate, requirePermission('reports.view')];
  const writers = [app.authenticate, requirePermission('gst.manage')];

  app.get('/api/tds-certificates', { preHandler: readers }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { quarter } = tdsCertificateQuarterSchema.parse(req.query);
    const [filing] = await app.db.select({ filedOn: complianceFilings.filedOn, reference: complianceFilings.reference }).from(complianceFilings).where(and(eq(complianceFilings.kind, 'tds_return'), eq(complianceFilings.period, quarter)));
    const sections = new Map((await deducteesOf(app.db, quarter).catch(() => [])).map((d) => [d.partyId ?? `name:${d.deductee}`, d.sections]));
    const rows = await app.db
      .select({
        id: tdsCertificates.id, quarter: tdsCertificates.quarter, partyId: tdsCertificates.partyId, deductee: tdsCertificates.deductee, pan: tdsCertificates.pan,
        tdsPaise: tdsCertificates.tdsPaise, dueOn: tdsCertificates.dueOn, givenOn: tdsCertificates.givenOn, documentId: tdsCertificates.documentId,
        documentTitle: dmsDocuments.title, givenByName: users.name,
      })
      .from(tdsCertificates)
      .leftJoin(dmsDocuments, eq(dmsDocuments.id, tdsCertificates.documentId))
      .leftJoin(users, eq(users.id, tdsCertificates.givenBy))
      .where(eq(tdsCertificates.quarter, quarter))
      .orderBy(asc(tdsCertificates.deductee));
    return {
      quarter,
      dueOn: tdsCertificateDue(quarter),
      note: TDS_CERTIFICATE_FORM_NOTE,
      statementFiled: filing ?? null,
      rows: rows.map((r) => ({ ...r, sections: sections.get(r.partyId ?? `name:${r.deductee}`) ?? [] })),
    };
  });

  /** Make certificate list: for a quarter filed before Pass 10. Needs the filing; twice adds nothing. */
  app.post('/api/tds-certificates/make', { preHandler: writers }, async (req) => {
    const { quarter } = tdsCertificateQuarterSchema.parse(req.body);
    return app.db.transaction(async (tx) => {
      const [filing] = await tx.select({ period: complianceFilings.period }).from(complianceFilings).where(and(eq(complianceFilings.kind, 'tds_return'), eq(complianceFilings.period, quarter)));
      if (!filing) throw new DomainError('TDS_RETURN_NOT_FILED', 409, ERROR_MESSAGES.TDS_RETURN_NOT_FILED);
      // Two presses at once wait for each other.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'tds_certificates:' + quarter}))`);
      const added = await makeCertificates(tx, quarter);
      await writeAudit(tx, { ...auditContext(req), action: 'make', entity: 'tds_certificates', entityId: quarter, after: { added } });
      return { quarter, added };
    });
  });

  /** A certificate given, with its file filed in Documents (422 CERTIFICATE_NEEDS_FILE). */
  app.post('/api/tds-certificates/:id/given', { preHandler: writers }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = tdsCertificateGivenSchema.parse(req.body);
    if (body.givenOn > todayIst()) throw new DomainError('FUTURE_DATE', 422, ERROR_MESSAGES.DATE_IN_FUTURE);
    return app.db.transaction(async (tx) => {
      const [before] = await tx.select().from(tdsCertificates).where(eq(tdsCertificates.id, id)).for('update');
      if (!before) throw new DomainError('NOT_FOUND', 404, 'Certificate not found');
      const [doc] = body.documentId ? await tx.select({ id: dmsDocuments.id }).from(dmsDocuments).where(and(eq(dmsDocuments.id, body.documentId), isNull(dmsDocuments.archivedAt))) : [];
      if (!doc) throw new DomainError('CERTIFICATE_NEEDS_FILE', 422, ERROR_MESSAGES.CERTIFICATE_NEEDS_FILE);
      const [after] = await tx.update(tdsCertificates).set({ givenOn: body.givenOn, documentId: doc.id, givenBy: req.user.id }).where(eq(tdsCertificates.id, id)).returning();
      await writeAudit(tx, { ...auditContext(req), action: 'given', entity: 'tds_certificates', entityId: id, before, after });
      return after!;
    });
  });
}
