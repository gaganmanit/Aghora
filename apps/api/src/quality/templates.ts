import type { FastifyInstance } from 'fastify';
import { asc, eq, sql } from 'drizzle-orm';
import { ERROR_MESSAGES, qaTemplateCreateSchema, qaTemplatePatchSchema, TRADES, type Trade } from '@aghora/shared';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { qaInspections, qaTemplateItems, qaTemplates } from '../db/schema/quality.js';
import { DomainError, isUniqueViolation } from '../errors.js';
import { idParams } from '../inventory/common.js';

const notFound = () => new DomainError('NOT_FOUND', 404, 'Checklist not found');

/** Pass 12, 3.10: a checklist's trade is one of TRADES, or none. */
function tradeOf(trade: string | null | undefined): Trade | null | undefined {
  if (trade === undefined || trade === null) return trade;
  if (!(TRADES as readonly string[]).includes(trade)) throw new DomainError('UNKNOWN_TRADE', 422, ERROR_MESSAGES.UNKNOWN_TRADE);
  return trade as Trade;
}

export async function getTemplate(db: DbOrTx, id: string) {
  // Callers keep this shared lock through the checks read; replacements take UPDATE first.
  const [t] = await db.select().from(qaTemplates).where(eq(qaTemplates.id, id)).for('share');
  if (!t) throw notFound();
  const items = await db
    .select({ lineNo: qaTemplateItems.lineNo, text: qaTemplateItems.text, critical: qaTemplateItems.critical, hint: qaTemplateItems.hint })
    .from(qaTemplateItems)
    .where(eq(qaTemplateItems.templateId, id))
    .orderBy(asc(qaTemplateItems.lineNo));
  const [used] = await db.select({ n: sql<number>`count(*)::int` }).from(qaInspections).where(eq(qaInspections.templateId, id));
  return { ...t, items, inspectionCount: used?.n ?? 0 };
}

/**
 * Stage checklists: everyone signed in reads them (site roles fill them in); quality.manage
 * (owner, manager) adds and edits them. Changing a checklist's checks affects inspections
 * started afterwards only: each inspection keeps the copy it started with.
 */
export async function qaTemplateRoutes(app: FastifyInstance): Promise<void> {
  const managers = [app.authenticate, requirePermission('quality.manage')];

  app.get('/api/qa-templates', { preHandler: app.authenticate }, async () => {
    return app.db
      .select({
        id: qaTemplates.id,
        code: qaTemplates.code,
        name: qaTemplates.name,
        stage: qaTemplates.stage,
        description: qaTemplates.description,
        active: qaTemplates.active,
        trade: qaTemplates.trade,
        itemCount: sql<number>`(select count(*)::int from ${qaTemplateItems} i where i.template_id = "qa_templates"."id")`,
        criticalCount: sql<number>`(select count(*)::int from ${qaTemplateItems} i where i.template_id = "qa_templates"."id" and i.critical)`,
        inspectionCount: sql<number>`(select count(*)::int from ${qaInspections} q where q.template_id = "qa_templates"."id")`,
      })
      .from(qaTemplates)
      .orderBy(asc(qaTemplates.name));
  });

  app.get('/api/qa-templates/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    return app.db.transaction(tx => getTemplate(tx, id));
  });

  app.post('/api/qa-templates', { preHandler: managers }, async (req, reply) => {
    const body = qaTemplateCreateSchema.parse(req.body);
    try {
      const id = await app.db.transaction(async (tx) => {
        const [t] = await tx.insert(qaTemplates).values({ code: body.code, name: body.name, stage: body.stage, description: body.description ?? null, trade: tradeOf(body.trade) ?? null }).returning();
        await tx.insert(qaTemplateItems).values(body.items.map((c, i) => ({ templateId: t!.id, lineNo: i + 1, text: c.text, critical: c.critical, hint: c.hint ?? null })));
        await writeAudit(tx, { ...auditContext(req), action: 'create', entity: 'qa_templates', entityId: t!.id, after: body });
        return t!.id;
      });
      return reply.status(201).send(await app.db.transaction(tx => getTemplate(tx, id)));
    } catch (err) {
      if (isUniqueViolation(err, 'qa_templates_code_unique')) throw new DomainError('CODE_TAKEN', 409, `Checklist code ${body.code} is taken`);
      throw err;
    }
  });

  app.patch('/api/qa-templates/:id', { preHandler: managers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = qaTemplatePatchSchema.parse(req.body);
    await app.db.transaction(async (tx) => {
      // Serialize even an items-only replacement with inspection creation and detail reads.
      const [locked] = await tx.select({ id: qaTemplates.id }).from(qaTemplates).where(eq(qaTemplates.id, id)).for('update');
      if (!locked) throw notFound();
      const before = await getTemplate(tx, id);
      const { items, trade, ...rest } = patch;
      const head = { ...rest, ...(trade !== undefined ? { trade: tradeOf(trade) } : {}) };
      if (Object.keys(head).length > 0) await tx.update(qaTemplates).set({ ...head, updatedAt: new Date() }).where(eq(qaTemplates.id, id));
      if (items) {
        await tx.delete(qaTemplateItems).where(eq(qaTemplateItems.templateId, id));
        await tx.insert(qaTemplateItems).values(items.map((c, i) => ({ templateId: id, lineNo: i + 1, text: c.text, critical: c.critical, hint: c.hint ?? null })));
      }
      await writeAudit(tx, { ...auditContext(req), action: 'update', entity: 'qa_templates', entityId: id, before, after: patch });
    });
    return app.db.transaction(tx => getTemplate(tx, id));
  });
}
