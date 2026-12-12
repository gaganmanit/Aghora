import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  CONTRACTOR_ADVANCES_ACCOUNT,
  contractorCreateSchema,
  contractorProfileSchema,
  RETENTION_PAYABLE_ACCOUNT,
  tdsSectionForPan,
  type ContractorProfileInput,
} from '@aghora/shared';
import { writeAudit } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { contractorProfiles, rateCardItems, rateCards, raBills, workOrders } from '../db/schema/contracts.js';
import { parties, projects } from '../db/schema/masters.js';
import { DomainError } from '../errors.js';
import { actorAndAudit, loadContractor, partyBalances } from './common.js';

const idParams = z.object({ id: z.string().uuid() });

const notFound = () => new DomainError('PARTY_NOT_FOUND', 404, 'Contractor not found');

/** Live (not cancelled) RA bill and issued work-order figures per contractor. */
async function contractorStats(db: DbOrTx, ids: string[]) {
  if (ids.length === 0) return new Map<string, { openWorkOrders: number; workOrderValuePaise: number; billedGrossPaise: number; pendingBills: number }>();
  const wo = await db
    .select({
      id: workOrders.contractorId,
      open: sql<number>`count(*) filter (where ${workOrders.status} = 'posted' and ${workOrders.workStatus} = 'open')::int`,
      value: sql<string>`coalesce(sum(${workOrders.valuePaise}) filter (where ${workOrders.status} = 'posted'), 0)::text`,
    })
    .from(workOrders)
    .where(inArray(workOrders.contractorId, ids))
    .groupBy(workOrders.contractorId);
  const ra = await db
    .select({
      id: raBills.contractorId,
      gross: sql<string>`coalesce(sum(${raBills.grossPaise}) filter (where ${raBills.status} = 'posted'), 0)::text`,
      pending: sql<number>`count(*) filter (where ${raBills.status} in ('submitted', 'verified'))::int`,
    })
    .from(raBills)
    .where(inArray(raBills.contractorId, ids))
    .groupBy(raBills.contractorId);
  const out = new Map(ids.map((id) => [id, { openWorkOrders: 0, workOrderValuePaise: 0, billedGrossPaise: 0, pendingBills: 0 }]));
  for (const r of wo) Object.assign(out.get(r.id)!, { openWorkOrders: r.open, workOrderValuePaise: Number(r.value) });
  for (const r of ra) Object.assign(out.get(r.id)!, { billedGrossPaise: Number(r.gross), pendingBills: r.pending });
  return out;
}

/** Contractor parties with their profile; with money (balances, values) for the office. */
export async function listContractors(db: DbOrTx, withMoney: boolean) {
  const rows = await db
    .select({
      id: parties.id,
      name: parties.name,
      gstin: parties.gstin,
      pan: parties.pan,
      stateCode: parties.stateCode,
      phone: parties.phone,
      trade: parties.trade,
      active: parties.active,
      model: contractorProfiles.model,
      trades: contractorProfiles.trades,
      defaultRetentionBps: contractorProfiles.defaultRetentionBps,
      tdsSection: contractorProfiles.tdsSection,
    })
    .from(parties)
    .leftJoin(contractorProfiles, eq(contractorProfiles.partyId, parties.id))
    .where(eq(parties.type, 'contractor'))
    .orderBy(asc(parties.name));
  if (!withMoney) return rows.map((r) => ({ id: r.id, name: r.name, trade: r.trade, trades: r.trades, model: r.model, active: r.active }));
  const ids = rows.map((r) => r.id);
  const stats = await contractorStats(db, ids);
  const payable = await partyBalances(db, '2110', ids);
  const retention = await partyBalances(db, RETENTION_PAYABLE_ACCOUNT, ids);
  const advance = await partyBalances(db, CONTRACTOR_ADVANCES_ACCOUNT, ids);
  return rows.map((r) => ({
    ...r,
    ...stats.get(r.id)!,
    payablePaise: 0 - (payable.get(r.id) ?? 0),
    retentionHeldPaise: 0 - (retention.get(r.id) ?? 0),
    advanceOutstandingPaise: advance.get(r.id) ?? 0,
  }));
}

/** One contractor: party, profile, rate cards with items, work orders, RA bills and balances. */
export async function getContractor(db: DbOrTx, id: string) {
  const [p] = await db.select().from(parties).where(eq(parties.id, id));
  if (!p || p.type !== 'contractor') throw notFound();
  const [profile] = await db.select().from(contractorProfiles).where(eq(contractorProfiles.partyId, id));
  const cards = await db.select().from(rateCards).where(eq(rateCards.contractorId, id)).orderBy(desc(rateCards.validFrom), desc(rateCards.createdAt));
  const cardItems =
    cards.length === 0
      ? []
      : await db
          .select()
          .from(rateCardItems)
          .where(inArray(rateCardItems.rateCardId, cards.map((c) => c.id)))
          .orderBy(asc(rateCardItems.lineNo));
  const wos = await db
    .select({
      id: workOrders.id,
      docNo: workOrders.docNo,
      title: workOrders.title,
      projectId: workOrders.projectId,
      projectCode: projects.code,
      woDate: workOrders.woDate,
      contractModel: workOrders.contractModel,
      valuePaise: workOrders.valuePaise,
      status: workOrders.status,
      workStatus: workOrders.workStatus,
    })
    .from(workOrders)
    .innerJoin(projects, eq(projects.id, workOrders.projectId))
    .where(and(eq(workOrders.contractorId, id), ne(workOrders.status, 'cancelled')))
    .orderBy(desc(workOrders.woDate), desc(workOrders.createdAt));
  const bills = await db
    .select({
      id: raBills.id,
      docNo: raBills.docNo,
      raSeq: raBills.raSeq,
      workOrderId: raBills.workOrderId,
      woNo: workOrders.docNo,
      billDate: raBills.billDate,
      grossPaise: raBills.grossPaise,
      netPayablePaise: raBills.netPayablePaise,
      retentionPaise: raBills.retentionPaise,
      status: raBills.status,
    })
    .from(raBills)
    .innerJoin(workOrders, eq(workOrders.id, raBills.workOrderId))
    .where(and(eq(raBills.contractorId, id), ne(raBills.status, 'cancelled')))
    .orderBy(desc(raBills.billDate), desc(raBills.createdAt));
  const [stats] = [...(await contractorStats(db, [id])).values()];
  return {
    ...p,
    profile: profile ?? null,
    suggestedTdsSection: tdsSectionForPan(p.pan),
    rateCards: cards.map((c) => ({ ...c, items: cardItems.filter((i) => i.rateCardId === c.id) })),
    workOrders: wos,
    raBills: bills,
    ...stats!,
    payablePaise: 0 - ((await partyBalances(db, '2110', [id])).get(id) ?? 0),
    retentionHeldPaise: 0 - ((await partyBalances(db, RETENTION_PAYABLE_ACCOUNT, [id])).get(id) ?? 0),
    advanceOutstandingPaise: (await partyBalances(db, CONTRACTOR_ADVANCES_ACCOUNT, [id])).get(id) ?? 0,
  };
}

function profileValues(input: ContractorProfileInput, pan: string | null) {
  return {
    model: input.model,
    trades: input.trades ?? null,
    defaultRetentionBps: input.defaultRetentionBps,
    tdsSection: input.tdsSection ?? tdsSectionForPan(pan),
    notes: input.notes ?? null,
  };
}

/**
 * Contractors: the office lists and reads them with balances; supervisors get names, trades
 * and models only (for the daily report). contracts.manage creates a contractor (party and
 * profile together) and sets the profile of a contractor party made in Masters.
 */
export async function contractorRoutes(app: FastifyInstance): Promise<void> {
  const writers = [app.authenticate, requirePermission('contracts.manage')];

  app.get('/api/contractors', { preHandler: app.authenticate }, async (req) => listContractors(app.db, req.user.role !== 'supervisor'));

  app.get('/api/contractors/:id', { preHandler: [app.authenticate, requireRole('owner', 'manager', 'accountant')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    return getContractor(app.db, id);
  });

  app.post('/api/contractors', { preHandler: writers }, async (req, reply) => {
    const body = contractorCreateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const id = await app.db.transaction(async (tx) => {
      const [party] = await tx
        .insert(parties)
        .values({
          type: 'contractor',
          name: body.name,
          gstin: body.gstin ?? null,
          pan: body.pan ?? null,
          stateCode: body.stateCode ?? (body.gstin ? body.gstin.slice(0, 2) : null),
          phone: body.phone ?? null,
          address: body.address ?? null,
          trade: body.trade ?? null,
        })
        .returning();
      const [profile] = await tx
        .insert(contractorProfiles)
        .values({ partyId: party!.id, ...profileValues(body.profile, party!.pan) })
        .returning();
      await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'parties', entityId: party!.id, after: { ...party, profile } });
      return party!.id;
    });
    return reply.status(201).send(await getContractor(app.db, id));
  });

  app.put('/api/contractors/:id/profile', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = contractorProfileSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const party = await loadContractor(tx, id, { allowInactive: true });
      const [before] = await tx.select().from(contractorProfiles).where(eq(contractorProfiles.partyId, id)).for('update');
      const values = { ...profileValues(body, party.pan), updatedAt: new Date() };
      const [after] = await tx
        .insert(contractorProfiles)
        .values({ partyId: id, ...values })
        .onConflictDoUpdate({ target: contractorProfiles.partyId, set: values })
        .returning();
      await writeAudit(tx, { actor, ...audit, action: before ? 'update' : 'create', entity: 'contractor_profiles', entityId: id, before: before ?? null, after });
    });
    return getContractor(app.db, id);
  });
}
