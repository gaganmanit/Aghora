import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, eq, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  ACTIONS,
  ERROR_MESSAGES,
  OPENING_SECTIONS,
  dateSchema,
  openingCreateSchema,
  openingRowsSchema,
  type OpeningSection,
} from '@aghora/shared';
import { firstOpenDay } from '../accounting/periods.js';
import { todayIst, transition, withPeople } from '../approvals/workflow.js';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { openingBalanceRows, openingBalances } from '../db/schema/accounting.js';
import { nextRevision, revisionChanged } from '../db/revision.js';
import { conflict, DomainError } from '../errors.js';
import { assertNoEarlierEntries, dateText, lineNoOf, liveOpening, openingRows, openingSection, openingSections, type OpeningRowRecord } from './openingBalances.js';
import './sections.js';

const idParams = z.object({ id: z.string().uuid() });
const sectionParams = z.object({ id: z.string().uuid(), section: z.enum(OPENING_SECTIONS) });
const actionParams = z.object({ id: z.string().uuid(), action: z.enum(ACTIONS) });
const actionBody = z.object({ comment: z.string().max(500).optional(), date: dateSchema.optional() }).strict();

const notFound = () => new DomainError('DOC_NOT_FOUND', 404, 'Document not found');

const sum = (rows: OpeningRowRecord[], side: 'debitPaise' | 'creditPaise') => rows.reduce((s, r) => s + r[side], 0);

/** The live opening with its rows and totals by section, and for the whole (debit, credit, difference). */
export async function openingDetail(db: DbOrTx) {
  const opening = await liveOpening(db);
  const registered = openingSections().map((d) => d.key);
  if (!opening) return { opening: null, sections: registered };
  const rows = await openingRows(db, opening.id);
  const bySection = Object.fromEntries(
    registered.map((key) => {
      const list = rows.get(key) ?? [];
      return [key, { rows: list, debitPaise: sum(list, 'debitPaise'), creditPaise: sum(list, 'creditPaise') }];
    }),
  ) as Record<OpeningSection, { rows: OpeningRowRecord[]; debitPaise: number; creditPaise: number }>;
  const all = registered.flatMap((k) => rows.get(k) ?? []);
  const debitPaise = sum(all, 'debitPaise');
  const creditPaise = sum(all, 'creditPaise');
  const { requestFingerprint: _f, requestId: _r, ...doc } = opening;
  return {
    opening: { ...(await withPeople(db, doc)), bySection, debitPaise, creditPaise, differencePaise: debitPaise - creditPaise },
    sections: registered,
  };
}

function actorAndAudit(req: FastifyRequest) {
  const { ip, device } = auditContext(req);
  return { actor: { id: req.user.id, role: req.user.role }, audit: { ip, device } };
}

/**
 * Pass 11, 1.1: the opening balances. The owner and the accountant make and edit the one opening;
 * the manager reads and verifies it; the owner approves (it posts) and may cancel it until something
 * else posts. Supervisors never see it.
 */
export async function openingRoutes(app: FastifyInstance): Promise<void> {
  const readers = [app.authenticate, requireRole('owner', 'manager', 'accountant')];
  const makers = [app.authenticate, requirePermission('vouchers.create')];

  app.get('/api/opening-balances/current', { preHandler: readers }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return openingDetail(app.db);
  });

  app.post('/api/opening-balances', { preHandler: makers }, async (req, reply) => {
    const body = openingCreateSchema.parse(req.body);
    const requestId = body.requestId.toLowerCase();
    const fingerprint = createHash('sha256')
      .update(JSON.stringify({ actorId: req.user.id.toLowerCase(), asOf: body.asOf, note: body.note ?? null }))
      .digest('hex');
    const { actor, audit } = actorAndAudit(req);
    const out = await app.db.transaction(async (tx) => {
      // One opening at a time: two first presses queue here, and the second sees the first.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('opening-balance'))`);
      const [first] = await tx
        .select()
        .from(openingBalances)
        .where(and(eq(openingBalances.createdBy, req.user.id), eq(openingBalances.requestId, requestId)));
      if (first) {
        if (first.requestFingerprint !== fingerprint) throw conflict('OPENING_REQUEST_CHANGED');
        return { replayed: true };
      }
      const [live] = await tx.select({ id: openingBalances.id }).from(openingBalances).where(ne(openingBalances.status, 'cancelled')).limit(1);
      if (live) throw new DomainError('OPENING_EXISTS', 409, ERROR_MESSAGES.OPENING_EXISTS);
      if (body.asOf > todayIst()) throw new DomainError('DATE_IN_FUTURE', 422, ERROR_MESSAGES.OPENING_DATE_IN_FUTURE);
      const open = await firstOpenDay(tx, body.asOf);
      if (open !== body.asOf) throw new DomainError('PERIOD_LOCKED', 422, ERROR_MESSAGES.OPENING_PERIOD_LOCKED(body.asOf.slice(0, 7), dateText(open)));
      await assertNoEarlierEntries(tx, body.asOf);
      const [row] = await tx
        .insert(openingBalances)
        .values({ asOf: body.asOf, note: body.note ?? null, requestId, requestFingerprint: fingerprint, createdBy: req.user.id })
        .returning();
      const { requestFingerprint: _f, ...after } = row!;
      await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'opening_balances', entityId: row!.id, after });
      return { replayed: false };
    });
    return reply.status(out.replayed ? 200 : 201).send(await openingDetail(app.db));
  });

  app.put('/api/opening-balances/:id/sections/:section', { preHandler: makers }, async (req) => {
    const { id, section } = sectionParams.parse(req.params);
    const def = openingSection(section);
    const body = openingRowsSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const [doc] = await tx.select().from(openingBalances).where(eq(openingBalances.id, id)).for('update');
      if (!doc) throw notFound();
      if (doc.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, `A ${doc.status} opening cannot be edited`);
      if (doc.createdBy !== req.user.id) throw new DomainError('FORBIDDEN', 403, 'Only the person who made the opening can edit it');
      if (revisionChanged(body.expectedRevision, doc.updatedAt)) throw conflict('OPENING_CHANGED');
      const rows: OpeningRowRecord[] = body.rows.map((r, i) => ({
        id: '',
        lineNo: lineNoOf(section, i),
        accountId: r.accountId ?? null,
        partyId: r.partyId ?? null,
        projectId: r.projectId ?? null,
        debitPaise: r.debitPaise ?? 0,
        creditPaise: r.creditPaise ?? 0,
        docNo: r.docNo ?? null,
        docDate: r.docDate ?? null,
        ref: r.ref ?? {},
        note: r.note ?? null,
      }));
      rows.forEach((r, i) => {
        const ref = def.refSchema.safeParse(r.ref);
        if (!ref.success) {
          const issue = ref.error.issues[0]!;
          throw new DomainError('VALIDATION', 400, `Row ${i + 1}: ${issue.message}`);
        }
      });
      await def.lockForSave?.(tx, rows);
      await def.lines(tx, rows, { openingId: id, asOf: doc.asOf });
      const before = (await openingRows(tx, id)).get(section) ?? [];
      await tx.delete(openingBalanceRows).where(and(eq(openingBalanceRows.openingId, id), eq(openingBalanceRows.section, section)));
      if (rows.length > 0) {
        await tx.insert(openingBalanceRows).values(rows.map(({ id: _id, ...r }) => ({ ...r, openingId: id, section })));
      }
      await tx.update(openingBalances).set({ updatedAt: nextRevision(openingBalances.updatedAt) }).where(eq(openingBalances.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'update', entity: 'opening_balances', entityId: id, before: { section, rows: before }, after: { section, rows } });
    });
    return openingDetail(app.db);
  });

  app.post('/api/opening-balances/:id/:action', { preHandler: readers }, async (req) => {
    const { id, action } = actionParams.parse(req.params);
    const body = actionBody.parse(req.body ?? {});
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction((tx) => transition(tx, 'opening_balance', id, action, actor, body.comment, { date: body.date, audit }));
    return openingDetail(app.db);
  });

  app.get('/api/opening-balances/:id', { preHandler: readers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const detail = await openingDetail(app.db);
    if (detail.opening?.id !== id) throw notFound();
    return detail;
  });
}
