import { createHash } from 'node:crypto';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { ERROR_MESSAGES, milliToQty, qtyToMilli, type ClientMaterialMove } from '@aghora/shared';
import { writeAudit } from '../audit/audit.js';
import { assertProjectAccess, type AuthUser } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { users } from '../db/schema/identity.js';
import { bookings, clientMaterialMoves } from '../db/schema/sales.js';
import { conflict, DomainError } from '../errors.js';
import type { AuditInfo } from '../procurement/common.js';
import { worksBooking } from './jobLines.js';

/**
 * Pass 12, 3.9: material the client supplies (tiles, sanitaryware), by quantity only. Received,
 * used, returned to the client and broken, per material and unit; the balance with us is received
 * less the rest and never goes below zero. Received and broken need a photo filed in Documents on
 * the site. Nothing is valued, nothing posts and nothing is a stock movement: the value of free
 * material in the tax value of the work is for the CA to confirm. Every reply is built from a field
 * list with no money, so a supervisor reads it as it is.
 */

const key = (material: string, unit: string) => `${material.trim().toLowerCase()}\u0000${unit.trim().toLowerCase()}`;
const trimQty = (q: string) => milliToQty(qtyToMilli(q)).replace(/\.?0+$/, '');

function requestFields(bookingId: string, body: ClientMaterialMove, actorId: string) {
  if (!body.requestId) return { requestId: null, requestFingerprint: null };
  const requestFingerprint = createHash('sha256')
    .update(JSON.stringify({
      actorId: actorId.toLowerCase(), bookingId: bookingId.toLowerCase(), material: body.material.trim(), unit: body.unit.trim(), movedOn: body.movedOn,
      kind: body.kind, qty: milliToQty(qtyToMilli(body.qty)), photo: body.photoDocumentId?.toLowerCase() ?? null, note: body.note?.trim() || null,
    }))
    .digest('hex');
  return { requestId: body.requestId.toLowerCase(), requestFingerprint };
}

const moveColumns = {
  id: clientMaterialMoves.id,
  bookingId: clientMaterialMoves.bookingId,
  projectId: clientMaterialMoves.projectId,
  material: clientMaterialMoves.material,
  unit: clientMaterialMoves.unit,
  movedOn: clientMaterialMoves.movedOn,
  kind: clientMaterialMoves.kind,
  qty: clientMaterialMoves.qty,
  photoDocumentId: clientMaterialMoves.photoDocumentId,
  note: clientMaterialMoves.note,
  createdBy: clientMaterialMoves.createdBy,
  createdByName: users.name,
  createdAt: clientMaterialMoves.createdAt,
};

async function moveById(db: DbOrTx, id: string) {
  const [row] = await db.select(moveColumns).from(clientMaterialMoves).leftJoin(users, eq(users.id, clientMaterialMoves.createdBy)).where(eq(clientMaterialMoves.id, id));
  return { ...row!, qty: milliToQty(qtyToMilli(row!.qty)) };
}

/** Each material's received, used, returned, broken and balance, from its moves. */
function balances(moves: ReadonlyArray<{ material: string; unit: string; kind: string; qty: string }>) {
  const by = new Map<string, { material: string; unit: string; received: bigint; used: bigint; returned: bigint; broken: bigint }>();
  for (const m of moves) {
    const k = key(m.material, m.unit);
    const b = by.get(k) ?? { material: m.material, unit: m.unit, received: 0n, used: 0n, returned: 0n, broken: 0n };
    b[m.kind as 'received' | 'used' | 'returned' | 'broken'] += qtyToMilli(m.qty);
    by.set(k, b);
  }
  return [...by.values()].map((b) => ({
    material: b.material,
    unit: b.unit,
    receivedQty: milliToQty(b.received),
    usedQty: milliToQty(b.used),
    returnedQty: milliToQty(b.returned),
    brokenQty: milliToQty(b.broken),
    balanceQty: milliToQty(b.received - b.used - b.returned - b.broken),
  }));
}

/** Records a move. The same request id again returns the first move (replayed). */
export async function recordClientMaterial(tx: Tx, bookingId: string, body: ClientMaterialMove, user: AuthUser, audit: AuditInfo) {
  const b = await worksBooking(tx, bookingId);
  if (!b.projectId) throw new DomainError('NOT_FOUND', 404, 'Project not found');
  assertProjectAccess(user, b.projectId);
  const request = requestFields(bookingId, body, user.id);
  if (request.requestId) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('client_material_request'), hashtext(${`${user.id.toLowerCase()}:${request.requestId}`}))`);
    const [first] = await tx.select({ id: clientMaterialMoves.id, fp: clientMaterialMoves.requestFingerprint, bookingId: clientMaterialMoves.bookingId }).from(clientMaterialMoves)
      .where(and(eq(clientMaterialMoves.createdBy, user.id), eq(clientMaterialMoves.requestId, request.requestId)));
    if (first) {
      if (first.fp !== request.requestFingerprint || first.bookingId !== bookingId) throw conflict('CLIENT_MATERIAL_REQUEST_CHANGED');
      return { move: await moveById(tx, first.id), replayed: true };
    }
  }
  if (body.kind === 'received' || body.kind === 'broken' || body.photoDocumentId) {
    const ok = body.photoDocumentId
      ? (await tx.select({ id: dmsDocuments.id }).from(dmsDocuments)
          .where(and(eq(dmsDocuments.id, body.photoDocumentId), eq(dmsDocuments.projectId, b.projectId), isNull(dmsDocuments.archivedAt)))).length > 0
      : false;
    if (!ok) throw new DomainError('CLIENT_MATERIAL_PHOTO', 422, ERROR_MESSAGES.CLIENT_MATERIAL_PHOTO);
  }
  // One writer at a time per job, so two phones cannot both use the last boxes.
  await tx.select({ id: bookings.id }).from(bookings).where(eq(bookings.id, bookingId)).for('update');
  if (body.kind !== 'received') {
    const moves = await tx.select({ material: clientMaterialMoves.material, unit: clientMaterialMoves.unit, kind: clientMaterialMoves.kind, qty: clientMaterialMoves.qty }).from(clientMaterialMoves).where(eq(clientMaterialMoves.bookingId, bookingId));
    const here = balances(moves.filter((m) => key(m.material, m.unit) === key(body.material, body.unit)));
    const held = here.length ? qtyToMilli(here[0]!.balanceQty) : 0n;
    if (qtyToMilli(body.qty) > held) {
      throw new DomainError('CLIENT_MATERIAL_MORE_THAN_HELD', 422, ERROR_MESSAGES.CLIENT_MATERIAL_MORE_THAN_HELD(`${trimQty(milliToQty(held > 0n ? held : 0n))} ${body.unit.trim()}`));
    }
  }
  const [row] = await tx
    .insert(clientMaterialMoves)
    .values({
      bookingId, projectId: b.projectId, material: body.material.trim(), unit: body.unit.trim(), movedOn: body.movedOn, kind: body.kind,
      qty: milliToQty(qtyToMilli(body.qty)), photoDocumentId: body.photoDocumentId?.toLowerCase() ?? null, note: body.note?.trim() || null, createdBy: user.id, ...request,
    })
    .returning({ id: clientMaterialMoves.id });
  const move = await moveById(tx, row!.id);
  await writeAudit(tx, { actor: { id: user.id, role: user.role }, ...audit, action: 'create', entity: 'client_material_moves', entityId: row!.id, after: move });
  return { move, replayed: false };
}

/** The job's client material: the balance per material, and every move, oldest first. No value, for anyone. */
export async function clientMaterialOf(db: DbOrTx, bookingId: string, user: AuthUser) {
  const b = await worksBooking(db, bookingId);
  if (b.projectId) assertProjectAccess(user, b.projectId);
  const moves = await db.select(moveColumns).from(clientMaterialMoves).leftJoin(users, eq(users.id, clientMaterialMoves.createdBy))
    .where(eq(clientMaterialMoves.bookingId, bookingId)).orderBy(asc(clientMaterialMoves.movedOn), asc(clientMaterialMoves.createdAt));
  const out = moves.map((m) => ({ ...m, qty: milliToQty(qtyToMilli(m.qty)) }));
  return { bookingId, bookingNo: b.bookingNo, projectId: b.projectId, materials: balances(out), moves: out };
}

/** What is left with us, per material (for the completion note, 3.11). */
export async function clientMaterialLeft(db: DbOrTx, bookingId: string) {
  const moves = await db.select({ material: clientMaterialMoves.material, unit: clientMaterialMoves.unit, kind: clientMaterialMoves.kind, qty: clientMaterialMoves.qty }).from(clientMaterialMoves).where(eq(clientMaterialMoves.bookingId, bookingId));
  return balances(moves).filter((m) => qtyToMilli(m.balanceQty) > 0n).map((m) => ({ material: m.material, unit: m.unit, qty: m.balanceQty }));
}
