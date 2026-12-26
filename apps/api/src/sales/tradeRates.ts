import type { FastifyInstance } from 'fastify';
import { asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  costMayBeOld,
  csvCell,
  ERROR_MESSAGES,
  importRequestSchema,
  readTradeRateList,
  STARTER_TRADE_RATES,
  STARTER_TRADE_SAC,
  TRADE_RATE_EXPORT_HEADER,
  tradeLineKey,
  tradeMarginBps,
  tradeOrder,
  tradeRateCreateSchema,
  tradeRatePatchSchema,
  type ImportRowResult,
  type TradeRate,
  type TradeRateCreate,
} from '@aghora/shared';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requireRole } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { importFingerprint, ImportHasErrors, runImport, sendImportErrors } from '../imports/importRuns.js';
import { getSetting } from '../masters/settings.js';
import { nextRevision, revisionChanged } from '../db/revision.js';
import { tradeRates } from '../db/schema/sales.js';
import { conflict, DomainError, isUniqueViolation } from '../errors.js';
import { actorAndAudit, notFound, officeOnly } from './common.js';
import { rateAnalysisRoutes, workedCosts } from './rateAnalysis.js';

/**
 * Pass 11, 2b.1: the trade rate list. The office reads it with our cost (the accountant enters
 * it); the owner and the accountant add and edit lines, audited. A line is never deleted: made
 * inactive, it leaves new quotations, and every quotation keeps its own copy of what it used.
 */

const idParams = z.object({ id: z.string().uuid() });
const listQuery = z.object({ active: z.enum(['true', 'false']).optional() });

export type TradeRateRow = typeof tradeRates.$inferSelect;

export function tradeRateOut(r: TradeRateRow): TradeRate {
  return {
    id: r.id,
    trade: r.trade,
    description: r.description,
    unit: r.unit,
    costRatePaise: r.costRatePaise,
    sellRatePaise: r.sellRatePaise,
    marginBps: tradeMarginBps(r.sellRatePaise, r.costRatePaise),
    sac: r.sac,
    gstBps: r.gstBps,
    active: r.active,
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** The list in trade order, then by description. */
export async function listTradeRates(db: DbOrTx, f: { active?: boolean } = {}): Promise<TradeRate[]> {
  const rows = await db.select().from(tradeRates).where(f.active === undefined ? undefined : eq(tradeRates.active, f.active)).orderBy(asc(tradeRates.description));
  return rows.sort((a, b) => tradeOrder(a.trade) - tradeOrder(b.trade) || a.description.localeCompare(b.description)).map(tradeRateOut);
}


/** Rupees for the CSV, always with two decimals ("28.00"), or blank. */
const csvRupees = (paise: number | null) => (paise == null ? '' : `${Math.floor(paise / 100)}.${String(paise % 100).padStart(2, '0')}`);

/** The lines already in the list, by trade, description (any case) and unit. */
async function lineKeys(db: DbOrTx): Promise<Set<string>> {
  return new Set((await db.select({ trade: tradeRates.trade, description: tradeRates.description, unit: tradeRates.unit }).from(tradeRates)).map(tradeLineKey));
}

/** 2b.2: each row of a list as new, already in the list, or a mistake (a cell, or a GST rate not in Settings). */
async function checkTradeRateList(db: DbOrTx, csv: string): Promise<Array<ImportRowResult & { line?: TradeRateCreate }>> {
  const read = readTradeRateList(csv);
  if (read.error) throw new DomainError('IMPORT_BAD_LIST', 422, read.error);
  const there = await lineKeys(db);
  const rates = await getSetting<number[]>(db, 'gst.rates');
  return read.rows.map((r) => {
    if (r.error || !r.line) return { row: r.row, label: r.label, status: 'error' as const, message: r.error };
    if (there.has(tradeLineKey(r.line))) return { row: r.row, label: r.label, status: 'already_there' as const, message: ERROR_MESSAGES.TRADE_RATE_ALREADY_THERE };
    if (r.line.gstBps != null && !rates.includes(r.line.gstBps)) return { row: r.row, label: r.label, status: 'error' as const, message: ERROR_MESSAGES.IMPORT_GST_RATE(String(r.line.gstBps / 100)) };
    return { row: r.row, label: r.label, status: 'new' as const, line: r.line };
  });
}

const shown = (rows: Array<ImportRowResult & { line?: unknown }>): ImportRowResult[] => rows.map(({ line: _l, ...r }) => r);

const exists = (err: unknown) =>
  isUniqueViolation(err, 'trade_rates_line_unique') ? new DomainError('TRADE_RATE_EXISTS', 409, ERROR_MESSAGES.TRADE_RATE_EXISTS) : err;

export async function tradeRateRoutes(app: FastifyInstance): Promise<void> {
  const editors = [app.authenticate, requireRole('owner', 'accountant')];

  app.get('/api/trade-rates', { preHandler: officeOnly(app) }, async (req) => {
    const { active } = listQuery.parse(req.query);
    const rows = await listTradeRates(app.db, { active: active === undefined ? undefined : active === 'true' });
    // Pass 13, 2.2: "Cost may be out of date" when the worked cost is more than 5% above the typed cost.
    const worked = await workedCosts(app.db);
    return rows.map((r) => ({ ...r, costMayBeOld: costMayBeOld(r.costRatePaise, worked.get(r.id) ?? null) }));
  });
  // Pass 13, 2.2: the rate analysis of a line.
  await rateAnalysisRoutes(app);

  app.post('/api/trade-rates', { preHandler: editors }, async (req, reply) => {
    const body = tradeRateCreateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    try {
      const row = await app.db.transaction(async (tx) => {
        const [made] = await tx
          .insert(tradeRates)
          .values({
            trade: body.trade, description: body.description, unit: body.unit,
            costRatePaise: body.costRatePaise ?? null, sellRatePaise: body.sellRatePaise ?? null,
            sac: body.sac ?? null, gstBps: body.gstBps ?? null, active: body.active ?? true,
            createdBy: actor.id, updatedBy: actor.id,
          })
          .returning();
        await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'trade_rates', entityId: made!.id, after: tradeRateOut(made!) });
        return made!;
      });
      return reply.status(201).send(tradeRateOut(row));
    } catch (err) {
      throw exists(err);
    }
  });

  app.patch('/api/trade-rates/:id', { preHandler: editors }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { expectedUpdatedAt, ...patch } = tradeRatePatchSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    try {
      const row = await app.db.transaction(async (tx) => {
        const [before] = await tx.select().from(tradeRates).where(eq(tradeRates.id, id)).for('update');
        if (!before) throw notFound('Trade rate');
        if (revisionChanged(expectedUpdatedAt, before.updatedAt)) throw conflict('TRADE_RATE_CHANGED');
        const [after] = await tx
          .update(tradeRates)
          .set({ ...patch, updatedBy: actor.id, updatedAt: nextRevision(tradeRates.updatedAt) })
          .where(eq(tradeRates.id, id))
          .returning();
        await writeAudit(tx, { actor, ...audit, action: 'update', entity: 'trade_rates', entityId: id, before: tradeRateOut(before), after: tradeRateOut(after!) });
        return after!;
      });
      return tradeRateOut(row);
    } catch (err) {
      throw exists(err);
    }
  });

  // 2b.2: the starter list loads from the screen with no rates; lines already there are kept.
  app.get('/api/trade-rates/starter', { preHandler: editors }, async () => {
    const there = await lineKeys(app.db);
    return { lines: STARTER_TRADE_RATES.map((l) => ({ ...l, alreadyThere: there.has(tradeLineKey(l)) })) };
  });
  app.post('/api/trade-rates/starter', { preHandler: editors }, async (req) => {
    return app.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('import:trade_rates'))`);
      let added = 0;
      for (const l of STARTER_TRADE_RATES) {
        const rows = await tx.insert(tradeRates).values({ ...l, sac: STARTER_TRADE_SAC, createdBy: null, updatedBy: req.user.id }).onConflictDoNothing().returning({ id: tradeRates.id });
        added += rows.length;
      }
      if (added > 0) await writeAudit(tx, { ...auditContext(req), action: 'create', entity: 'trade_rates', entityId: 'starter-list', after: { added, listed: STARTER_TRADE_RATES.length } });
      return { added };
    });
  });

  // 2b.2: a list in by CSV through the import runner of 1.6 (preview writes nothing).
  app.post('/api/trade-rates/import/preview', { preHandler: editors }, async (req) => {
    const { csv } = z.object({ csv: z.string().min(1).max(500_000) }).parse(req.body);
    return { rows: shown(await checkTradeRateList(app.db, csv)) };
  });
  app.post('/api/trade-rates/import', { preHandler: editors }, async (req, reply) => {
    const { csv, createAnyway = [], requestId } = importRequestSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const fingerprint = importFingerprint({ kind: 'trade_rates', scope: null, csv, createAnyway });
    try {
      const result = await app.db.transaction((tx) =>
        runImport(tx, { kind: 'trade_rates', scope: null, requestId, fingerprint, actor }, async () => {
          const rows = await checkTradeRateList(tx, csv);
          if (rows.some((r) => r.status === 'error')) throw new ImportHasErrors(shown(rows), ERROR_MESSAGES.IMPORT_HAS_ERRORS);
          let added = 0;
          for (const r of rows) {
            if (r.status !== 'new' || !r.line) continue;
            const l = r.line;
            const [made] = await tx
              .insert(tradeRates)
              .values({ trade: l.trade, description: l.description, unit: l.unit, costRatePaise: l.costRatePaise ?? null, sellRatePaise: l.sellRatePaise ?? null, sac: l.sac ?? null, gstBps: l.gstBps ?? null, createdBy: actor.id, updatedBy: actor.id })
              .returning();
            await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'trade_rates', entityId: made!.id, after: { ...tradeRateOut(made!), importedFromList: true, row: r.row } });
            added += 1;
          }
          return { rows: shown(rows), added, skipped: rows.length - added };
        }),
      );
      return reply.status(result.replayed ? 200 : 201).send(result);
    } catch (err) {
      if (err instanceof ImportHasErrors) return sendImportErrors(reply, err);
      throw err;
    }
  });

  app.get('/api/trade-rates/export', { preHandler: editors }, async (_req, reply) => {
    const lines = [
      TRADE_RATE_EXPORT_HEADER.join(','),
      ...(await listTradeRates(app.db)).map((r) =>
        [r.trade, r.description, r.unit, csvRupees(r.costRatePaise), csvRupees(r.sellRatePaise), r.sac, r.gstBps == null ? '' : r.gstBps / 100, r.active ? 'true' : 'false'].map(csvCell).join(','),
      ),
    ];
    return reply
      .header('cache-control', 'no-store')
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', 'attachment; filename="trade-rates.csv"')
      .send(lines.join('\r\n') + '\r\n');
  });
}
