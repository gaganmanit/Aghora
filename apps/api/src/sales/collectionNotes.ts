import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { collectionNoteSchema, ERROR_MESSAGES, formatINR, type CollectionNoteInput } from '@aghora/shared';
import { registerEscalationSource, registerEvaluatorStep, type EscalationItem } from '../alerts/escalations.js';
import { notify } from '../alerts/notifications.js';
import { dateText, rupeesText } from '../alerts/text.js';
import { openInvoices, plusDays } from '../analytics/outstanding.js';
import { todayIst } from '../approvals/workflow.js';
import { auditContext, writeAudit } from '../audit/audit.js';
import type { DbOrTx } from '../db/client.js';
import { salesInvoices } from '../db/schema/bills.js';
import { users } from '../db/schema/identity.js';
import { parties } from '../db/schema/masters.js';
import { collectionNotes } from '../db/schema/sales.js';
import { DomainError, conflict } from '../errors.js';
import { notFound, officeOnly } from './common.js';

/**
 * Pass 13, 2.4 (research B2): call notes and promised dates on unpaid demands. The office logs
 * what the client said, an optional promise (a date and an amount, not above what is unpaid) and
 * the next call date. Notes are never edited; the latest note is the one that counts. A promise
 * whose date has passed with less received since the call raises `promise_to_pay_due`: first a
 * reminder to the person who logged it, then the rule's levels (0170).
 */

export interface LastCall {
  id: string;
  note: string;
  /** The day of the call (IST). */
  on: string;
  byName: string;
  promisedOn: string | null;
  promisedPaise: number | null;
  nextCallOn: string | null;
}

const istDay = (at: Date) => todayIst(at);
const startOfIstDay = (date: string) => new Date(Date.parse(`${date}T00:00:00+05:30`));

function noteOut(n: typeof collectionNotes.$inferSelect & { byName: string }): LastCall & { salesInvoiceId: string; createdAt: Date } {
  return {
    id: n.id,
    salesInvoiceId: n.salesInvoiceId,
    note: n.note,
    on: istDay(n.createdAt),
    byName: n.byName,
    promisedOn: n.promisedOn,
    promisedPaise: n.promisedPaise === null ? null : Number(n.promisedPaise),
    nextCallOn: n.nextCallOn,
    createdAt: n.createdAt,
  };
}

const noteColumns = {
  id: collectionNotes.id,
  salesInvoiceId: collectionNotes.salesInvoiceId,
  note: collectionNotes.note,
  promisedOn: collectionNotes.promisedOn,
  promisedPaise: collectionNotes.promisedPaise,
  nextCallOn: collectionNotes.nextCallOn,
  requestId: collectionNotes.requestId,
  requestFingerprint: collectionNotes.requestFingerprint,
  createdBy: collectionNotes.createdBy,
  createdAt: collectionNotes.createdAt,
  byName: users.name,
};

/** The latest note on each of these invoices. */
export async function lastCalls(db: DbOrTx, invoiceIds: string[]): Promise<Map<string, LastCall>> {
  if (invoiceIds.length === 0) return new Map();
  const rows = await db
    .selectDistinctOn([collectionNotes.salesInvoiceId], noteColumns)
    .from(collectionNotes)
    .innerJoin(users, eq(users.id, collectionNotes.createdBy))
    .where(inArray(collectionNotes.salesInvoiceId, invoiceIds))
    .orderBy(collectionNotes.salesInvoiceId, desc(collectionNotes.createdAt), desc(collectionNotes.id));
  return new Map(
    rows.map((r) => {
      const { salesInvoiceId, createdAt: _at, ...call } = noteOut(r);
      return [salesInvoiceId, call];
    }),
  );
}

function fingerprint(invoiceId: string, actor: string, body: CollectionNoteInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        invoiceId: invoiceId.toLowerCase(),
        actor,
        note: body.note,
        promisedOn: body.promisedOn ?? null,
        promisedPaise: body.promisedPaise ?? null,
        nextCallOn: body.nextCallOn ?? null,
      }),
    )
    .digest('hex');
}

async function withName(db: DbOrTx, id: string) {
  const [row] = await db.select(noteColumns).from(collectionNotes).innerJoin(users, eq(users.id, collectionNotes.createdBy)).where(eq(collectionNotes.id, id));
  const { createdAt: _at, ...out } = noteOut(row!);
  return out;
}

/** Logs a call. Returns the note and whether it was saved earlier under the same request id. */
export async function logCall(db: DbOrTx, invoiceId: string, actor: string, body: CollectionNoteInput, audit: ReturnType<typeof auditContext>) {
  return db.transaction(async (tx) => {
    // One call at a time per demand, so a resend finds the first save.
    const [inv] = await tx
      .select({ id: salesInvoices.id, status: salesInvoices.status, projectId: salesInvoices.projectId })
      .from(salesInvoices)
      .where(eq(salesInvoices.id, invoiceId))
      .for('update');
    if (!inv) throw notFound('Invoice');
    const requestFingerprint = body.requestId ? fingerprint(invoiceId, actor, body) : null;
    if (body.requestId) {
      const [prev] = await tx
        .select({ id: collectionNotes.id, requestFingerprint: collectionNotes.requestFingerprint })
        .from(collectionNotes)
        .where(and(eq(collectionNotes.createdBy, actor), eq(collectionNotes.requestId, body.requestId)));
      if (prev) {
        if (prev.requestFingerprint !== requestFingerprint) throw conflict('COLLECTION_NOTE_REQUEST_CHANGED');
        return { note: await withName(tx, prev.id), replayed: true };
      }
    }
    if (inv.status !== 'posted') throw new DomainError('INVOICE_NOT_POSTED', 409, ERROR_MESSAGES.INVOICE_NOT_POSTED);
    const unpaid = (await openInvoices(tx, inv.projectId ?? undefined)).find((o) => o.id === inv.id)?.outstandingPaise ?? 0;
    if (unpaid <= 0) throw new DomainError('NOTHING_UNPAID', 409, ERROR_MESSAGES.NOTHING_UNPAID);
    const today = todayIst();
    if ((body.promisedOn && body.promisedOn < today) || (body.nextCallOn && body.nextCallOn < today)) {
      throw new DomainError('PROMISE_DATE_PAST', 422, ERROR_MESSAGES.PROMISE_DATE_PAST);
    }
    if (body.promisedPaise && body.promisedPaise > unpaid) {
      throw new DomainError('PROMISE_ABOVE_UNPAID', 422, ERROR_MESSAGES.PROMISE_ABOVE_UNPAID(formatINR(unpaid).replace(/\.00$/, '')));
    }
    const [row] = await tx
      .insert(collectionNotes)
      .values({
        salesInvoiceId: invoiceId,
        note: body.note,
        promisedOn: body.promisedOn ?? null,
        promisedPaise: body.promisedPaise ?? null,
        nextCallOn: body.nextCallOn ?? null,
        requestId: body.requestId ?? null,
        requestFingerprint,
        createdBy: actor,
        // The server's clock, as todayIst() above reads it.
        createdAt: new Date(),
      })
      .returning({ id: collectionNotes.id });
    await writeAudit(tx, {
      ...audit,
      action: 'log_call',
      entity: 'collection_notes',
      entityId: row!.id,
      after: { salesInvoiceId: invoiceId, promisedOn: body.promisedOn ?? null, promisedPaise: body.promisedPaise ?? null, nextCallOn: body.nextCallOn ?? null },
    });
    return { note: await withName(tx, row!.id), replayed: false };
  });
}

export async function collectionNoteRoutes(app: FastifyInstance): Promise<void> {
  const params = z.object({ id: z.string().uuid() });

  app.get('/api/sales-invoices/:id/collection-notes', { preHandler: officeOnly(app) }, async (req) => {
    const { id } = params.parse(req.params);
    const rows = await app.db
      .select(noteColumns)
      .from(collectionNotes)
      .innerJoin(users, eq(users.id, collectionNotes.createdBy))
      .where(eq(collectionNotes.salesInvoiceId, id))
      .orderBy(desc(collectionNotes.createdAt), desc(collectionNotes.id));
    return rows.map((r) => {
      const { createdAt: _at, ...out } = noteOut(r);
      return out;
    });
  });

  app.post('/api/sales-invoices/:id/collection-notes', { preHandler: officeOnly(app) }, async (req, reply) => {
    const { id } = params.parse(req.params);
    const body = collectionNoteSchema.parse(req.body);
    const { note, replayed } = await logCall(app.db, id, req.user.id, body, auditContext(req));
    return reply.status(replayed ? 200 : 201).send(note);
  });
}

/**
 * The latest note of each posted invoice still unpaid, when it carries a promise whose date has
 * passed and the client's receipts since the call's day are below the promised amount. A receipt
 * that meets it, a new note, or the invoice paid in full takes it off the list.
 */
export async function brokenPromises(db: DbOrTx, now: Date) {
  const today = todayIst(now);
  const latest = await db
    .selectDistinctOn([collectionNotes.salesInvoiceId], {
      ...noteColumns,
      partyId: salesInvoices.partyId,
      projectId: salesInvoices.projectId,
      docNo: salesInvoices.docNo,
      client: parties.name,
      makerActive: users.active,
    })
    .from(collectionNotes)
    .innerJoin(users, eq(users.id, collectionNotes.createdBy))
    .innerJoin(salesInvoices, and(eq(salesInvoices.id, collectionNotes.salesInvoiceId), eq(salesInvoices.status, 'posted')))
    .innerJoin(parties, eq(parties.id, salesInvoices.partyId))
    .orderBy(collectionNotes.salesInvoiceId, desc(collectionNotes.createdAt), desc(collectionNotes.id));
  const due = latest.filter((n) => n.promisedOn && n.promisedOn < today);
  if (due.length === 0) return [];
  const unpaid = new Map((await openInvoices(db)).map((o) => [o.id, o.outstandingPaise]));
  const out = [];
  for (const n of due) {
    if ((unpaid.get(n.salesInvoiceId) ?? 0) <= 0) continue;
    const since = istDay(n.createdAt);
    // The client's receipts (token and payment, posted) dated on or after the call's day.
    const got = await db.execute<{ paise: string | null }>(sql`
      select sum(r.amount_paise) as paise from booking_receipts r
      join vouchers v on v.id = r.voucher_id and v.status = 'posted'
      join bookings b on b.id = r.booking_id
      where b.client_party_id = ${n.partyId} and r.kind in ('token', 'payment') and v.date >= ${since}`);
    const receivedPaise = Number(got.rows[0]?.paise ?? 0);
    if (receivedPaise >= Number(n.promisedPaise)) continue;
    out.push({ ...n, receivedPaise });
  }
  return out;
}

const promiseTitle = (n: { client: string; docNo: string | null; promisedPaise: number | null; promisedOn: string | null }) =>
  `Promised payment not received: ${n.client}, ${n.docNo ?? 'demand'}, ${rupeesText(Number(n.promisedPaise))} by ${dateText(n.promisedOn)}`;

/** Source promise_to_pay_due: one item per broken promise (entity: the note), from the day after the promised date. */
registerEscalationSource('promise_to_pay_due', {
  label: 'Promised payment not received',
  async list(db, _rule, now): Promise<EscalationItem[]> {
    return (await brokenPromises(db, now)).map((n) => ({
      entityType: 'collection_note',
      entityId: n.id,
      title: promiseTitle(n),
      link: n.projectId ? `/?projectId=${n.projectId}` : '/',
      projectId: n.projectId,
      since: startOfIstDay(plusDays(n.promisedOn!, 1)),
    }));
  },
});

/**
 * Claude's call (owner can change): a broken promise first reminds only the person who logged the
 * call (he made it and knows the client), once; the rule's levels follow.
 */
registerEvaluatorStep('promise-to-pay', async (db, now) => {
  let sent = 0;
  for (const n of await brokenPromises(db, now)) {
    if (!n.makerActive) continue;
    sent += await notify(db, [n.createdBy], {
      kind: 'promise_to_pay_due',
      severity: 'warning',
      title: promiseTitle(n),
      body: `${rupeesText(n.receivedPaise)} received since the call on ${dateText(istDay(n.createdAt))}. Call again, then log what they said.`,
      link: n.projectId ? `/?projectId=${n.projectId}` : '/',
      entityType: 'collection_note',
      entityId: n.id,
      dedupeKey: `promise:${n.id}`,
    });
  }
  return sent;
});
