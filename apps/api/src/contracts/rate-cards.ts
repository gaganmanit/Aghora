import type { FastifyInstance } from 'fastify';
import { asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  ERROR_MESSAGES,
  MEASURE_TYPES,
  normCreateSchema,
  normPatchSchema,
  RATE_CARD_IMPORT_HEADER,
  rateCardCopySchema,
  rateCardCreateSchema,
  rateCardImportSchema,
  rateCardPatchSchema,
  rateItemSchema,
  readCsvList,
  rupeesToPaise,
  type ImportResult,
  type ImportRowResult,
  type MeasureType,
  type NormCreate,
  type RateItemInput,
} from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { importFingerprint, ImportHasErrors, runImport, sendImportErrors } from '../imports/importRuns.js';
import { getSetting } from '../masters/settings.js';
import { writeAudit } from '../audit/audit.js';
import { assertGstRates } from '../bills/common.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { materialNorms, rateCardItems, rateCards, workOrderItems } from '../db/schema/contracts.js';
import { parties } from '../db/schema/masters.js';
import { items } from '../db/schema/procurement.js';
import { DomainError, isUniqueViolation } from '../errors.js';
import { loadItems } from '../procurement/common.js';
import { actorAndAudit, loadContractor, qtyOut, type AuditInfo } from './common.js';
import type { Actor } from '../accounting/posting.js';

const idParams = z.object({ id: z.string().uuid() });
const cardListQuery = z.object({ contractorId: z.string().uuid().optional() });

// The screen sends the card's head with the list; the preview reads the list only.
const importParams = z.object({ csv: z.string().min(1).max(500_000) });

const cardNotFound = () => new DomainError('RATE_CARD_NOT_FOUND', 404, 'Rate card not found');
const normNotFound = () => new DomainError('NORM_NOT_FOUND', 404, 'Norm not found');
const normNameTaken = () => new DomainError('NORM_NAME_TAKEN', 409, 'A norm with this name already exists');

// --- material norms ---------------------------------------------------------------------------------

export async function listNorms(db: DbOrTx) {
  const rows = await db
    .select({
      id: materialNorms.id,
      name: materialNorms.name,
      activityUom: materialNorms.activityUom,
      itemId: materialNorms.itemId,
      itemCode: items.code,
      itemName: items.name,
      itemUom: items.uom,
      qtyPerUnit: materialNorms.qtyPerUnit,
      tolerancePct: materialNorms.tolerancePct,
      active: materialNorms.active,
    })
    .from(materialNorms)
    .innerJoin(items, eq(items.id, materialNorms.itemId))
    .orderBy(asc(materialNorms.name));
  return rows.map((r) => ({ ...r, qtyPerUnit: qtyOut(r.qtyPerUnit)!, tolerancePct: Number(r.tolerancePct) }));
}

async function checkNormItem(db: DbOrTx, itemId: string) {
  await loadItems(db, [itemId]);
}

/** Norm ids that exist (active unless allowed), 422 UNKNOWN_NORM otherwise. */
export async function assertNorms(db: DbOrTx, ids: ReadonlyArray<string | null | undefined>, keep: readonly string[] = []) {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  if (wanted.length === 0) return new Map<string, typeof materialNorms.$inferSelect>();
  const rows = await db.select().from(materialNorms).where(inArray(materialNorms.id, wanted));
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const id of wanted) {
    const n = byId.get(id);
    if (!n) throw new DomainError('UNKNOWN_NORM', 422, 'Unknown material norm');
    if (!n.active && !keep.includes(id)) throw new DomainError('NORM_INACTIVE', 422, `Norm ${n.name} is inactive`);
  }
  return byId;
}

// --- rate cards ---------------------------------------------------------------------------------------

/** Rate cards (newest first) with their contractor, optionally of one contractor. */
export async function listRateCards(db: DbOrTx, contractorId?: string) {
  const cards = await db
    .select({
      id: rateCards.id,
      contractorId: rateCards.contractorId,
      contractorName: parties.name,
      title: rateCards.title,
      validFrom: rateCards.validFrom,
      notes: rateCards.notes,
      active: rateCards.active,
      createdAt: rateCards.createdAt,
    })
    .from(rateCards)
    .innerJoin(parties, eq(parties.id, rateCards.contractorId))
    .where(contractorId ? eq(rateCards.contractorId, contractorId) : undefined)
    .orderBy(desc(rateCards.validFrom), desc(rateCards.createdAt));
  const lines =
    cards.length === 0
      ? []
      : await db.select().from(rateCardItems).where(inArray(rateCardItems.rateCardId, cards.map((c) => c.id))).orderBy(asc(rateCardItems.lineNo));
  return cards.map((c) => ({ ...c, items: lines.filter((l) => l.rateCardId === c.id) }));
}

export async function getRateCard(db: DbOrTx, id: string) {
  const [c] = await db
    .select({
      id: rateCards.id,
      contractorId: rateCards.contractorId,
      contractorName: parties.name,
      title: rateCards.title,
      validFrom: rateCards.validFrom,
      notes: rateCards.notes,
      active: rateCards.active,
      createdAt: rateCards.createdAt,
    })
    .from(rateCards)
    .innerJoin(parties, eq(parties.id, rateCards.contractorId))
    .where(eq(rateCards.id, id));
  if (!c) throw cardNotFound();
  const lines = await db.select().from(rateCardItems).where(eq(rateCardItems.rateCardId, id)).orderBy(asc(rateCardItems.lineNo));
  return { ...c, items: lines };
}
export type RateCardDetail = Awaited<ReturnType<typeof getRateCard>>;

async function checkItems(db: DbOrTx, list: RateItemInput[], keepNorms: string[] = []) {
  await assertGstRates(db, list.map((i) => i.gstBps));
  await assertNorms(db, list.map((i) => i.normId), keepNorms);
}

export async function createRateCard(tx: Tx, input: z.infer<typeof rateCardCreateSchema>, actor: Actor, audit: AuditInfo) {
  await loadContractor(tx, input.contractorId);
  await checkItems(tx, input.items);
  const [card] = await tx
    .insert(rateCards)
    .values({ contractorId: input.contractorId, title: input.title, validFrom: input.validFrom, notes: input.notes ?? null, createdBy: actor.id })
    .returning({ id: rateCards.id });
  await tx.insert(rateCardItems).values(input.items.map((i, n) => itemRow(card!.id, n + 1, i)));
  const after = await getRateCard(tx, card!.id);
  await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'rate_cards', entityId: card!.id, after });
  return after;
}

function itemRow(rateCardId: string, lineNo: number, i: RateItemInput) {
  return {
    rateCardId,
    lineNo,
    description: i.description,
    uom: i.uom,
    measureType: i.measureType,
    ratePaise: i.ratePaise,
    gstBps: i.gstBps,
    sac: i.sac ?? null,
    normId: i.normId ?? null,
    active: i.active,
    trade: i.trade ?? null,
  };
}

/**
 * Edits a rate card. `items` lists the card's items as they should be: items with an id are
 * updated in place (only the owner may change an existing rate: RATE_CHANGE_OWNER_ONLY;
 * work orders keep the rate they were issued at), new ones are added, and items left out are
 * removed, or only deactivated when a work order uses them.
 */
export async function updateRateCard(tx: Tx, id: string, patch: z.infer<typeof rateCardPatchSchema>, actor: Actor, audit: AuditInfo) {
  const [locked] = await tx.select().from(rateCards).where(eq(rateCards.id, id)).for('update');
  if (!locked) throw cardNotFound();
  const before = await getRateCard(tx, id);
  await tx
    .update(rateCards)
    .set({
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.validFrom !== undefined ? { validFrom: patch.validFrom } : {}),
      ...(patch.notes !== undefined ? { notes: patch.notes ?? null } : {}),
      ...(patch.active !== undefined ? { active: patch.active } : {}),
      updatedAt: new Date(),
    })
    .where(eq(rateCards.id, id));

  if (patch.items) {
    const existing = new Map(before.items.map((i) => [i.id, i]));
    for (const i of patch.items) {
      if (i.id && !existing.has(i.id)) throw new DomainError('BAD_RATE_ITEM', 422, 'An item is not on this rate card');
      const old = i.id ? existing.get(i.id) : undefined;
      if (old && old.ratePaise !== i.ratePaise && actor.role !== 'owner') {
        throw new DomainError('RATE_CHANGE_OWNER_ONLY', 403, `Only the owner can change the agreed rate of ${old.description}`);
      }
    }
    await checkItems(tx, patch.items, before.items.map((i) => i.normId).filter((x): x is string => !!x));
    const keptIds = new Set(patch.items.map((i) => i.id).filter(Boolean));
    const dropped = before.items.filter((i) => !keptIds.has(i.id)).map((i) => i.id);
    const used = new Set(
      dropped.length === 0
        ? []
        : (await tx.select({ id: workOrderItems.rateItemId }).from(workOrderItems).where(inArray(workOrderItems.rateItemId, dropped))).map((r) => r.id),
    );
    // Move every line out of the way first (line numbers are unique per card), then renumber.
    await tx.update(rateCardItems).set({ lineNo: sql`${rateCardItems.lineNo} + 100000` }).where(eq(rateCardItems.rateCardId, id));
    const removable = dropped.filter((d) => !used.has(d));
    if (removable.length) await tx.delete(rateCardItems).where(inArray(rateCardItems.id, removable));
    let n = 0;
    for (const d of dropped.filter((d) => used.has(d))) {
      await tx.update(rateCardItems).set({ active: false, lineNo: 50000 + ++n }).where(eq(rateCardItems.id, d));
    }
    for (const [k, i] of patch.items.entries()) {
      const row = itemRow(id, k + 1, i);
      if (i.id) await tx.update(rateCardItems).set(row).where(eq(rateCardItems.id, i.id));
      else await tx.insert(rateCardItems).values(row);
    }
  }
  const after = await getRateCard(tx, id);
  await writeAudit(tx, { actor, ...audit, action: 'update', entity: 'rate_cards', entityId: id, before, after });
  return after;
}

// --- Pass 11, 3.3: copy a card, or make one from a list ---------------------------------------------

/** What the import runner keeps for a copy or a list: the card it made. */
type CardRun = ImportResult & { cardId: string };

/**
 * A new card for `contractorId` with every active line of `sourceId` (description, unit, measure
 * type, rate, GST, SAC and norm). The source is not changed. Audited with `copiedFrom`. A retry
 * with the same request id returns the first card; the same id with another copy gets 409.
 */
export async function copyRateCard(tx: Tx, sourceId: string, input: z.infer<typeof rateCardCopySchema>, actor: Actor, audit: AuditInfo) {
  const scope = `copy:${sourceId.toLowerCase()}`;
  const fingerprint = importFingerprint({ kind: 'rate_card', scope, csv: JSON.stringify({ contractorId: input.contractorId.toLowerCase(), name: input.name ?? null }) });
  const run = (await runImport(tx, { kind: 'rate_card', scope, requestId: input.requestId, fingerprint, actor }, async () => {
    const source = await getRateCard(tx, sourceId);
    const lines = source.items.filter((l) => l.active);
    await loadContractor(tx, input.contractorId);
    const [card] = await tx
      .insert(rateCards)
      .values({ contractorId: input.contractorId, title: input.name ?? `${source.title} (copy)`, validFrom: todayIst(), notes: source.notes, createdBy: actor.id })
      .returning({ id: rateCards.id });
    if (lines.length > 0) {
      await tx.insert(rateCardItems).values(
        lines.map((l, n) => ({ rateCardId: card!.id, lineNo: n + 1, description: l.description, uom: l.uom, measureType: l.measureType, ratePaise: l.ratePaise, gstBps: l.gstBps, sac: l.sac, normId: l.normId, active: true, trade: l.trade })),
      );
    }
    const after = await getRateCard(tx, card!.id);
    await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'rate_cards', entityId: card!.id, after: { ...after, copiedFrom: sourceId } });
    // One row per line copied, so the run's counts add up (import_runs_counts_check).
    const rows: ImportRowResult[] = lines.map((l, n) => ({ row: n + 1, status: 'new', label: l.description }));
    return { rows, added: lines.length, skipped: 0, cardId: card!.id } as CardRun;
  })) as CardRun & { replayed?: true };
  return { card: await getRateCard(tx, run.cardId), replayed: run.replayed === true };
}

type CheckedLine = ImportRowResult & { line?: RateItemInput };

/** Checks a list of rate card lines: a known measure type, a rate above zero, a GST rate in Settings. */
async function checkRateCardList(db: DbOrTx, csv: string): Promise<CheckedLine[]> {
  const read = readCsvList(csv, RATE_CARD_IMPORT_HEADER, 300);
  if (read.error) throw new DomainError('IMPORT_BAD_LIST', 422, read.error);
  const rates = await getSetting<number[]>(db, 'gst.rates');
  const firstRow = new Map<string, number>();
  return read.rows.map(({ row, cells, error }) => {
    const label = cells.description;
    if (error) return { row, label, status: 'error', message: error };
    const measure = cells.measure_type.toLowerCase();
    if (!MEASURE_TYPES.includes(measure as MeasureType)) return { row, label, status: 'error', message: ERROR_MESSAGES.RATE_CARD_IMPORT_MEASURE(cells.measure_type) };
    let ratePaise = 0;
    try {
      ratePaise = rupeesToPaise(cells.rate);
    } catch {
      ratePaise = 0;
    }
    if (ratePaise <= 0) return { row, label, status: 'error', message: ERROR_MESSAGES.RATE_CARD_IMPORT_RATE };
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(cells.gst_pct)) return { row, label, status: 'error', message: ERROR_MESSAGES.RATE_CARD_IMPORT_GST };
    const gstBps = Math.round(Number(cells.gst_pct) * 100);
    if (!rates.includes(gstBps)) return { row, label, status: 'error', message: ERROR_MESSAGES.IMPORT_GST_RATE(cells.gst_pct) };
    const parsed = rateItemSchema.safeParse({ description: cells.description, uom: cells.uom, measureType: measure, ratePaise, gstBps, sac: cells.sac || null });
    if (!parsed.success) {
      const field = String(parsed.error.issues[0]?.path[0] ?? '');
      return { row, label, status: 'error', message: field === 'sac' ? ERROR_MESSAGES.RATE_CARD_IMPORT_SAC : field === 'ratePaise' ? ERROR_MESSAGES.RATE_CARD_IMPORT_RATE : ERROR_MESSAGES.RATE_CARD_IMPORT_LINE };
    }
    const key = `${parsed.data.description.toLowerCase()}|${parsed.data.uom.toLowerCase()}`;
    const earlier = firstRow.get(key);
    if (earlier) return { row, label, status: 'error', message: ERROR_MESSAGES.RATE_CARD_IMPORT_SAME_IN_LIST(earlier) };
    firstRow.set(key, row);
    return { row, label, status: 'new', line: parsed.data };
  });
}

const shownLines = (rows: CheckedLine[]): ImportRowResult[] => rows.map(({ line: _l, ...r }) => r);

/**
 * Material norms (everyone reads; norms.manage writes) and contractor rate cards (the office
 * reads, contracts.manage writes).
 */
export async function rateCardRoutes(app: FastifyInstance): Promise<void> {
  const office = [app.authenticate, requireRole('owner', 'manager', 'accountant')];
  const writers = [app.authenticate, requirePermission('contracts.manage')];
  const normWriters = [app.authenticate, requirePermission('norms.manage')];

  app.get('/api/norms', { preHandler: app.authenticate }, async () => listNorms(app.db));

  app.post('/api/norms', { preHandler: normWriters }, async (req, reply) => {
    const body: NormCreate = normCreateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    try {
      const row = await app.db.transaction(async (tx) => {
        await checkNormItem(tx, body.itemId);
        const [n] = await tx
          .insert(materialNorms)
          .values({ ...body, tolerancePct: String(body.tolerancePct), createdBy: actor.id })
          .returning();
        await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'material_norms', entityId: n!.id, after: n });
        return n!;
      });
      return reply.status(201).send((await listNorms(app.db)).find((n) => n.id === row.id));
    } catch (err) {
      if (isUniqueViolation(err, 'material_norms_name_unique')) throw normNameTaken();
      throw err;
    }
  });

  app.patch('/api/norms/:id', { preHandler: normWriters }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = normPatchSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    try {
      await app.db.transaction(async (tx) => {
        const [before] = await tx.select().from(materialNorms).where(eq(materialNorms.id, id)).for('update');
        if (!before) throw normNotFound();
        if (patch.itemId) await checkNormItem(tx, patch.itemId);
        const { tolerancePct, ...rest } = patch;
        const [after] = await tx
          .update(materialNorms)
          .set({ ...rest, ...(tolerancePct !== undefined ? { tolerancePct: String(tolerancePct) } : {}), updatedAt: new Date() })
          .where(eq(materialNorms.id, id))
          .returning();
        await writeAudit(tx, { actor, ...audit, action: 'update', entity: 'material_norms', entityId: id, before, after });
      });
    } catch (err) {
      if (isUniqueViolation(err, 'material_norms_name_unique')) throw normNameTaken();
      throw err;
    }
    return (await listNorms(app.db)).find((n) => n.id === id);
  });

  app.get('/api/rate-cards', { preHandler: office }, async (req) => {
    const { contractorId } = cardListQuery.parse(req.query);
    return listRateCards(app.db, contractorId);
  });

  app.get('/api/rate-cards/:id', { preHandler: office }, async (req) => {
    const { id } = idParams.parse(req.params);
    return getRateCard(app.db, id);
  });

  app.post('/api/rate-cards', { preHandler: writers }, async (req, reply) => {
    const body = rateCardCreateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    return reply.status(201).send(await app.db.transaction((tx) => createRateCard(tx, body, actor, audit)));
  });

  // Pass 11, 3.3: a copy of another contractor's card, and a new card from a list.
  app.post('/api/rate-cards/:id/copy', { preHandler: writers }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = rateCardCopySchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const out = await app.db.transaction((tx) => copyRateCard(tx, id, body, actor, audit));
    return reply.status(out.replayed ? 200 : 201).send(out.card);
  });

  app.post('/api/rate-cards/import/preview', { preHandler: writers }, async (req) => {
    const { csv } = importParams.parse(req.body);
    return { rows: shownLines(await checkRateCardList(app.db, csv)) };
  });

  app.post('/api/rate-cards/import', { preHandler: writers }, async (req, reply) => {
    const body = rateCardImportSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const scope = `new:${body.contractorId.toLowerCase()}`;
    const fingerprint = importFingerprint({ kind: 'rate_card', scope, csv: JSON.stringify({ title: body.title, validFrom: body.validFrom ?? null, notes: body.notes ?? null, csv: body.csv }), createAnyway: body.createAnyway });
    try {
      const result = (await app.db.transaction((tx) =>
        runImport(tx, { kind: 'rate_card', scope, requestId: body.requestId, fingerprint, actor }, async () => {
          const rows = await checkRateCardList(tx, body.csv);
          if (rows.some((r) => r.status === 'error')) throw new ImportHasErrors(shownLines(rows), ERROR_MESSAGES.IMPORT_LIST_HAS_ERRORS);
          const card = await createRateCard(
            tx,
            { contractorId: body.contractorId, title: body.title, validFrom: body.validFrom ?? todayIst(), notes: body.notes ?? null, items: rows.map((r) => r.line!) },
            actor,
            audit,
          );
          return { rows: shownLines(rows), added: rows.length, skipped: 0, cardId: card.id } as CardRun;
        }),
      )) as CardRun & { replayed?: true };
      return reply.status(result.replayed ? 200 : 201).send(result);
    } catch (err) {
      if (err instanceof ImportHasErrors) return sendImportErrors(reply, err);
      throw err;
    }
  });

  app.patch('/api/rate-cards/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = rateCardPatchSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction((tx) => updateRateCard(tx, id, patch, actor, audit));
  });
}
