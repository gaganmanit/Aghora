import type { FastifyInstance } from 'fastify';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  ERROR_MESSAGES,
  importRequestSchema,
  milliToQty,
  OPENING_MAX_ROWS,
  OPENING_STOCK_IMPORT_HEADER,
  openingStockRefSchema,
  qtyToMilli,
  qtyValuePaise,
  readCsvList,
  rupeesToPaise,
  SITE_STOCK_ACCOUNT,
  type ImportRowResult,
  type OpeningStockRef,
} from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import type { PostLine } from '../accounting/posting.js';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { openingBalanceRows, openingBalances } from '../db/schema/accounting.js';
import { projects } from '../db/schema/masters.js';
import { items, stockMovements } from '../db/schema/procurement.js';
import { nextRevision } from '../db/revision.js';
import { DomainError } from '../errors.js';
import { importFingerprint, ImportHasErrors, runImport, sendImportErrors } from '../imports/importRuns.js';
import { lineNoOf, openingRows, registerOpeningSection, type OpeningRowRecord } from '../opening/openingBalances.js';
import { lockStock } from '../procurement/stock.js';
// Pass 11, 3.2: the opening's tools and machines section is registered with this module.
import './openingAssets.js';

/**
 * Pass 11, 3.1 (research S1): opening stock on a site, the `site_stock` section of the one opening.
 * Each row is a site, an item, its quantity on the start date and its rate; its value (quantity ×
 * rate) is debited to 1195 Site Stock for the site. When the opening posts, each row becomes one
 * OPENING stock movement, so every stock reading (balance, average cost, audit, summary) sees it.
 * A site that already has movements takes no opening stock: it is counted with a stock audit.
 * Material already charged to a client or expensed is not brought back into stock (CA to confirm).
 */

const rowNo = (r: OpeningRowRecord) => ((r.lineNo - 1) % 1000) + 1;
const SOURCE = 'opening_balance';

/** A transaction (not the pool): only then can the stock locks be taken. */
const isTx = (db: DbOrTx): db is Tx => 'rollback' in db;

/** 409 OPENING_STOCK_AFTER_MOVEMENTS when a site has a movement that is not from an opening. */
async function assertNoMovements(db: DbOrTx, projectIds: string[]): Promise<void> {
  if (projectIds.length === 0) return;
  const [moved] = await db
    .select({ code: projects.code })
    .from(stockMovements)
    .innerJoin(projects, eq(projects.id, stockMovements.projectId))
    .where(and(inArray(stockMovements.projectId, projectIds), ne(stockMovements.sourceType, SOURCE)))
    .orderBy(asc(projects.code))
    .limit(1);
  if (moved) throw new DomainError('OPENING_STOCK_AFTER_MOVEMENTS', 409, ERROR_MESSAGES.OPENING_STOCK_AFTER_MOVEMENTS(moved.code));
}

/** The quantity (thousandths) and value of a row, or null when it is not a usable row. */
function valueOf(ref: OpeningStockRef): { milli: bigint; valuePaise: number } | null {
  const milli = qtyToMilli(ref.qty);
  if (milli <= 0n) return null;
  const valuePaise = qtyValuePaise(milli, ref.ratePaise);
  return valuePaise > 0 ? { milli, valuePaise } : null;
}

registerOpeningSection({
  key: 'site_stock',
  refSchema: openingStockRefSchema,
  async lines(db, rows) {
    if (rows.length === 0) return [];
    const refs = rows.map((r) => r.ref as OpeningStockRef);
    const known = new Set(
      (await db.select({ id: items.id }).from(items).where(inArray(items.id, [...new Set(refs.map((r) => r.itemId.toLowerCase()))]))).map((i) => i.id),
    );
    const seen = new Set<string>();
    const stock = (await systemAccount(db, SITE_STOCK_ACCOUNT)).id;
    const out: PostLine[] = [];
    rows.forEach((r, i) => {
      const n = rowNo(r);
      const ref = refs[i]!;
      const v = valueOf(ref);
      if (!r.projectId || !known.has(ref.itemId.toLowerCase()) || !v || r.creditPaise !== 0 || r.debitPaise !== v.valuePaise) {
        throw new DomainError('OPENING_STOCK_ROW', 422, ERROR_MESSAGES.OPENING_STOCK_ROW(n));
      }
      const key = `${r.projectId}:${ref.itemId.toLowerCase()}`;
      if (seen.has(key)) throw new DomainError('OPENING_ITEM_TWICE', 422, ERROR_MESSAGES.OPENING_ITEM_TWICE(n));
      seen.add(key);
      out.push({ accountId: stock, projectId: r.projectId, debitPaise: v.valuePaise });
    });
    // Under the stock locks of each site and item, so a delivery cannot slip in between the check and the post.
    if (isTx(db)) for (const key of [...seen].sort()) await lockStock(db, key.slice(0, 36), key.slice(37));
    await assertNoMovements(db, [...new Set(rows.map((r) => r.projectId!))]);
    return out;
  },

  async onPosted(tx, rows, ctx) {
    for (const r of rows) {
      const ref = r.ref as OpeningStockRef;
      const v = valueOf(ref)!;
      await tx.insert(stockMovements).values({
        projectId: r.projectId!,
        itemId: ref.itemId.toLowerCase(),
        date: ctx.asOf,
        type: 'OPENING',
        qty: milliToQty(v.milli),
        unitCostPaise: ref.ratePaise,
        valuePaise: v.valuePaise,
        sourceType: SOURCE,
        sourceId: ctx.openingId,
        sourceNo: ctx.entryNo,
        note: 'Opening stock',
        journalEntryId: ctx.entryId,
        createdBy: ctx.actor.id,
      });
    }
  },

  /** The opening's reversal takes the stock back out: one negating OPENING movement each. */
  async onCancelled(tx, _rows, ctx) {
    const made = await tx
      .select()
      .from(stockMovements)
      .where(and(eq(stockMovements.type, 'OPENING'), eq(stockMovements.sourceType, SOURCE), eq(stockMovements.sourceId, ctx.openingId), sql`${stockMovements.qty} > 0`));
    for (const m of made) {
      await lockStock(tx, m.projectId, m.itemId);
      await tx.insert(stockMovements).values({
        projectId: m.projectId,
        itemId: m.itemId,
        date: ctx.asOf,
        type: 'OPENING',
        qty: milliToQty(-qtyToMilli(m.qty)),
        unitCostPaise: m.unitCostPaise,
        valuePaise: -(m.valuePaise ?? 0),
        sourceType: SOURCE,
        sourceId: ctx.openingId,
        sourceNo: m.sourceNo,
        note: 'Opening cancelled',
        journalEntryId: m.journalEntryId,
        createdBy: ctx.actor.id,
      });
    }
  },
});

type CheckedRow = ImportRowResult & { name?: string; ref?: OpeningStockRef; valuePaise?: number };

/**
 * Checks a list of opening stock for one site: each code must be an item, the quantity and the rate
 * above zero. An item already on this site's rows of the opening is `already_there`; the same item
 * twice in the list is a mistake on the second row.
 */
async function checkStockList(db: DbOrTx, openingId: string, projectId: string, csv: string): Promise<CheckedRow[]> {
  const read = readCsvList(csv, OPENING_STOCK_IMPORT_HEADER, OPENING_MAX_ROWS);
  if (read.error) throw new DomainError('IMPORT_BAD_LIST', 422, read.error);
  const codes = [...new Set(read.rows.map((r) => r.cells.item_code.toUpperCase()).filter(Boolean))];
  const byCode = new Map(
    codes.length === 0
      ? []
      : (await db.select({ id: items.id, code: items.code, name: items.name }).from(items).where(inArray(sql`upper(${items.code})`, codes))).map((i) => [i.code.toUpperCase(), i]),
  );
  const there = new Set(
    ((await openingRows(db, openingId)).get('site_stock') ?? []).filter((r) => r.projectId === projectId).map((r) => (r.ref as OpeningStockRef).itemId.toLowerCase()),
  );
  const firstRow = new Map<string, number>();
  return read.rows.map(({ row, cells, error }) => {
    const label = cells.item_code;
    if (error) return { row, label, status: 'error', message: error };
    const item = byCode.get(cells.item_code.toUpperCase());
    if (!item) return { row, label, status: 'error', message: ERROR_MESSAGES.OPENING_STOCK_UNKNOWN_ITEM(cells.item_code || '(blank)') };
    const base = { row, label: item.code, name: item.name };
    const qty = openingStockRefSchema.shape.qty.safeParse(cells.qty);
    if (!qty.success || qtyToMilli(qty.data) <= 0n) return { ...base, status: 'error', message: ERROR_MESSAGES.OPENING_STOCK_QTY };
    let ratePaise: number;
    try {
      ratePaise = rupeesToPaise(cells.rate);
    } catch {
      ratePaise = 0;
    }
    if (ratePaise <= 0) return { ...base, status: 'error', message: ERROR_MESSAGES.OPENING_STOCK_RATE };
    const earlier = firstRow.get(item.id);
    if (earlier) return { ...base, status: 'error', message: ERROR_MESSAGES.OPENING_STOCK_SAME_IN_LIST(earlier) };
    firstRow.set(item.id, row);
    if (there.has(item.id)) return { ...base, status: 'already_there', message: ERROR_MESSAGES.OPENING_STOCK_ALREADY_THERE };
    const ref: OpeningStockRef = { itemId: item.id, qty: milliToQty(qtyToMilli(qty.data)), ratePaise };
    return { ...base, status: 'new', ref, valuePaise: valueOf(ref)!.valuePaise };
  });
}

const shown = (rows: CheckedRow[]): Array<ImportRowResult & { name?: string }> => rows.map(({ ref: _r, valuePaise: _v, ...r }) => r);

const idParams = z.object({ id: z.string().uuid() });
const previewBody = z.object({ csv: z.string().min(1).max(500_000), projectId: z.string().uuid() }).strict();
const importBody = importRequestSchema.extend({ projectId: z.string().uuid() });

/**
 * Opening stock of one site by CSV (item_code,qty,rate), through the import runner: the preview
 * writes nothing; the import adds the new rows to the draft opening's site stock section, once.
 */
export async function openingStockRoutes(app: FastifyInstance): Promise<void> {
  const makers = [app.authenticate, requirePermission('vouchers.create')];

  app.post('/api/opening-balances/:id/site-stock/import/preview', { preHandler: makers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { csv, projectId } = previewBody.parse(req.body);
    return { rows: shown(await checkStockList(app.db, id, projectId.toLowerCase(), csv)) };
  });

  app.post('/api/opening-balances/:id/site-stock/import', { preHandler: makers }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const { csv, createAnyway = [], requestId, projectId: rawProject } = importBody.parse(req.body);
    const projectId = rawProject.toLowerCase();
    const scope = `${id.toLowerCase()}:${projectId}`;
    const actor = { id: req.user.id, role: req.user.role };
    const fingerprint = importFingerprint({ kind: 'opening_stock', scope, csv, createAnyway });
    try {
      const result = await app.db.transaction((tx) =>
        runImport(tx, { kind: 'opening_stock', scope, requestId, fingerprint, actor }, async () => {
          const [doc] = await tx.select().from(openingBalances).where(eq(openingBalances.id, id)).for('update');
          if (!doc) throw new DomainError('DOC_NOT_FOUND', 404, 'Document not found');
          if (doc.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, `A ${doc.status} opening cannot be edited`);
          if (doc.createdBy !== req.user.id) throw new DomainError('FORBIDDEN', 403, 'Only the person who made the opening can edit it');
          const rows = await checkStockList(tx, id, projectId, csv);
          if (rows.some((r) => r.status === 'error')) throw new ImportHasErrors(shown(rows), ERROR_MESSAGES.IMPORT_LIST_HAS_ERRORS);
          const fresh = rows.filter((r) => r.status === 'new');
          if (fresh.length > 0) {
            await assertNoMovements(tx, [projectId]);
            const before = (await openingRows(tx, id)).get('site_stock') ?? [];
            if (before.length + fresh.length > OPENING_MAX_ROWS) throw new DomainError('VALIDATION', 400, `Up to ${OPENING_MAX_ROWS} rows in a section`);
            const added = fresh.map((r, i) => ({
              openingId: id,
              section: 'site_stock',
              lineNo: lineNoOf('site_stock', before.length + i),
              projectId,
              debitPaise: r.valuePaise!,
              creditPaise: 0,
              ref: r.ref as Record<string, unknown>,
              note: null,
            }));
            await tx.insert(openingBalanceRows).values(added);
            await tx.update(openingBalances).set({ updatedAt: nextRevision(openingBalances.updatedAt) }).where(eq(openingBalances.id, id));
            await writeAudit(tx, {
              ...auditContext(req),
              action: 'update',
              entity: 'opening_balances',
              entityId: id,
              after: { section: 'site_stock', importedFromList: true, rows: added.map(({ openingId: _o, ...r }) => r) },
            });
          }
          return { rows: shown(rows), added: fresh.length, skipped: rows.length - fresh.length };
        }),
      );
      return reply.status(result.replayed ? 200 : 201).send(result);
    } catch (err) {
      if (err instanceof ImportHasErrors) return sendImportErrors(reply, err);
      throw err;
    }
  });
}
