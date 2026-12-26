import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, eq, or, sql } from 'drizzle-orm';
import { z, ZodError } from 'zod';
import { csvCell, ERROR_MESSAGES, gstinCheckCharacterOk, importRequestSchema, PARTY_EXPORT_HEADER, readPartyList, type ImportRowResult, gstinPanMismatch, normalisePartyName, PARTY_TYPES, phoneTail, partyCreateSchema, partyEditSchema, partyPatchSchema } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import { importFingerprint, ImportHasErrors, runImport, sendImportErrors } from '../imports/importRuns.js';
import type { DbOrTx } from '../db/client.js';
import { accounts } from '../db/schema/accounting.js';
import { parties, type PartyType } from '../db/schema/masters.js';
import { DomainError } from '../errors.js';
import { rupeesText } from '../alerts/text.js';
import { labourBalance } from '../labour/wages.js';
import { getSetting } from './settings.js';

const idParams = z.object({ id: z.string().uuid() });
const listQuery = z.object({
  type: z.enum(PARTY_TYPES).optional(),
  active: z.enum(['true', 'false']).optional(),
});

const notFound = () => new DomainError('PARTY_NOT_FOUND', 404, 'Party not found');
const forbidden = () => new DomainError('FORBIDDEN', 403, 'You do not have permission to do this');

/** Bank JSON is stored without key order. Compare its meaningful fields in a fixed order. */
function bankIdentity(value: unknown) {
  if (value === null || typeof value !== 'object') return null;
  const bank = value as Record<string, unknown>;
  return JSON.stringify([bank.accountNo ?? null, bank.ifsc ?? null, bank.accountName ?? null, bank.bankName ?? null]);
}

/** Next free ledger code under a group account (3100 -> 3101, 3102, ...). */
async function nextLedgerCode(tx: DbOrTx, groupCode: string): Promise<string> {
  const [group] = await tx.select({ id: accounts.id, code: accounts.code }).from(accounts).where(eq(accounts.systemKey, groupCode));
  if (!group) throw new Error(`Account group not found: ${groupCode}`);
  const children = await tx.select({ code: accounts.code }).from(accounts).where(eq(accounts.parentId, group.id));
  const max = children.reduce((m, c) => Math.max(m, Number(c.code)), Number(group.code));
  const next = max + 1;
  if (next >= Number(group.code) + 100) throw new DomainError('LEDGER_CODES_EXHAUSTED', 409, 'No free ledger code left');
  return String(next);
}

/** Capital and Current ledgers of a new partner, in the caller's transaction. */
async function createPartnerLedgers(tx: DbOrTx, party: { id: string; name: string }): Promise<void> {
  // Serialise code allocation so two partners created at once cannot pick the same code.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('partner-ledger-codes'))`);
  for (const [groupCode, suffix] of [['3100', 'Capital'], ['3200', 'Current']] as const) {
    const [group] = await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.systemKey, groupCode));
    await tx.insert(accounts).values({
      code: await nextLedgerCode(tx, groupCode),
      name: `${party.name} ${suffix}`,
      kind: 'equity',
      parentId: group!.id,
      isGroup: false,
      partyId: party.id,
    });
  }
}

/**
 * Pass 9, 1.8: a PAN that disagrees with its GSTIN is refused with its own code (422), not as
 * a generic validation error, so the form can show the PAN the GSTIN carries.
 */
function parseParty<T>(parse: () => T): T {
  try {
    return parse();
  } catch (e) {
    if (e instanceof ZodError) {
      const issue = e.issues.find((i) => i.code === 'custom' && (i.params as { code?: string } | undefined)?.code === 'GSTIN_PAN_MISMATCH');
      if (issue) throw new DomainError('GSTIN_PAN_MISMATCH', 422, issue.message);
    }
    throw e;
  }
}

/** Pass 9, 1.8: warnings that never block a save. */
const withWarnings = <T extends { gstin: string | null; pan: string | null }>(row: T) => ({
  ...row,
  warnings: [
    ...(row.gstin && !gstinCheckCharacterOk(row.gstin) ? ['GSTIN_CHECK_CHARACTER' as const] : []),
    // Review I-3: saved before the PAN rule; edits still save, and the office is told.
    ...(gstinPanMismatch(row) ? ['GSTIN_PAN_MISMATCH' as const] : []),
  ],
});

const same = (a: string | null | undefined, b: string | null | undefined) => (a?.trim().toUpperCase() || null) === (b?.trim().toUpperCase() || null);

const withoutConfirm = <T extends { confirmDuplicate?: boolean }>({ confirmDuplicate: _c, ...rest }: T) => rest;

/** The PAN a party trades under: its own, else the one inside its GSTIN. */
const panOf = (p: { pan?: string | null; gstin?: string | null }) => p.pan ?? p.gstin?.slice(2, 12) ?? null;

/**
 * Parties that are likely the same as a new one: the same GSTIN, or the same PAN (given, or
 * inside the GSTIN) under a different GSTIN, such as a branch in another state. Pass 11, 1.8:
 * also, within the same type, the same name (normalisePartyName) or the same phone (phoneTail),
 * for the vendor without a GSTIN entered twice. The same GSTIN first, then the same PAN.
 */
export async function partyDuplicates(
  db: DbOrTx,
  p: { type: PartyType; name: string; phone?: string | null; gstin?: string | null; pan?: string | null; excludeId?: string },
) {
  const pan = panOf(p);
  const rows = await db
    .select(poolColumns)
    .from(parties)
    .where(
      or(
        p.gstin ? eq(parties.gstin, p.gstin) : undefined,
        pan ? or(eq(parties.pan, pan), sql`substr(${parties.gstin}, 3, 10) = ${pan}`) : undefined,
        eq(parties.type, p.type),
      ),
    );
  return duplicatesAmong(rows, p);
}

const poolColumns = { id: parties.id, name: parties.name, type: parties.type, gstin: parties.gstin, pan: parties.pan, phone: parties.phone };
export type PoolParty = { id: string; name: string; type: PartyType; gstin: string | null; pan: string | null; phone: string | null };

/** Review M-10: every party, read once for a whole list and matched in memory row by row. */
export async function partyPool(db: DbOrTx): Promise<PoolParty[]> {
  return (await db.select(poolColumns).from(parties)) as PoolParty[];
}

/**
 * `partyDuplicates` over parties already read: the same GSTIN first, then the same PAN, then (same
 * type) the same name or phone, each group by name.
 */
export function duplicatesAmong(
  rows: readonly PoolParty[],
  p: { type: PartyType; name: string; phone?: string | null; gstin?: string | null; pan?: string | null; excludeId?: string },
) {
  const pan = panOf(p);
  const name = normalisePartyName(p.name);
  const tail = phoneTail(p.phone);
  const rank = (r: PoolParty) => (p.gstin && r.gstin === p.gstin ? 0 : pan && panOf(r) === pan ? 1 : 2);
  return rows
    .filter((r) => r.id !== p.excludeId)
    .filter(
      (r) =>
        rank(r) < 2 ||
        (r.type === p.type && ((name !== '' && normalisePartyName(r.name) === name) || (tail !== null && phoneTail(r.phone) === tail))),
    )
    .sort((a, b) => rank(a) - rank(b) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** Pass 11, 1.8: the warning names why: the same GSTIN or PAN, else the same name or phone. */
function duplicateMessage(p: { gstin?: string | null; pan?: string | null }, matches: Array<{ name: string; gstin: string | null; pan: string | null }>): string {
  const pan = panOf(p);
  const byTax = matches.filter((m) => (!!p.gstin && m.gstin === p.gstin) || (!!pan && panOf(m) === pan));
  return byTax.length > 0
    ? ERROR_MESSAGES.PARTY_POSSIBLE_DUPLICATE(byTax.map((m) => m.name).join(', '))
    : ERROR_MESSAGES.PARTY_SAME_NAME_OR_PHONE(matches.map((m) => m.name).join(', '));
}

/** Pass 11, 1.5: the parties a GST state matters for. */
const STATE_DEFAULT_TYPES: readonly PartyType[] = ['vendor', 'contractor', 'client'];

/**
 * Pass 11, 1.5: a vendor, contractor or client with no GSTIN and no state starts in the firm's own
 * state (company.state_code); the form shows it and it can be changed. A GSTIN still sets the state.
 */
export async function withDefaultState<T extends { type: PartyType; gstin?: string | null; stateCode?: string | null }>(db: DbOrTx, p: T): Promise<T> {
  if (!STATE_DEFAULT_TYPES.includes(p.type) || p.gstin || p.stateCode) return p;
  const own = await getSetting<string | null>(db, 'company.state_code').catch(() => null);
  return own ? { ...p, stateCode: own } : p;
}

export async function partyRoutes(app: FastifyInstance): Promise<void> {
  const write = [app.authenticate, requirePermission('masters.write')];

  app.get('/api/parties', { preHandler: app.authenticate }, async (req) => {
    const q = listQuery.parse(req.query);
    // Supervisors need labourer lists for attendance, nothing else.
    if (req.user.role === 'supervisor' && q.type !== 'labour') throw forbidden();
    const conds = [
      q.type ? eq(parties.type, q.type) : undefined,
      q.active ? eq(parties.active, q.active === 'true') : undefined,
    ];
    const rows = await app.db
      .select()
      .from(parties)
      .where(and(...conds))
      .orderBy(parties.name);
    return rows.map(withWarnings);
  });

  // Pass 11, 1.7: parties in by a checked list (through the import runner), and out as a CSV.
  const importers = [app.authenticate, requirePermission('masters.write')];
  app.post('/api/parties/import/preview', { preHandler: importers }, async (req) => {
    const { csv } = z.object({ csv: z.string().min(1).max(500_000) }).strict().parse(req.body);
    return { rows: (await checkPartyList(app.db, csv)).map(shownPartyRow) };
  });

  app.post('/api/parties/import', { preHandler: importers }, async (req, reply) => {
    const { csv, createAnyway = [], requestId } = importRequestSchema.parse(req.body);
    const anyway = new Set(createAnyway);
    const fingerprint = importFingerprint({ kind: 'parties', scope: null, csv, createAnyway });
    try {
      const result = await app.db.transaction(async (tx) =>
        runImport(tx, { kind: 'parties', scope: null, requestId, fingerprint, actor: { id: req.user.id, role: req.user.role } }, async () => {
          const rows = await checkPartyList(tx, csv);
          const shown = rows.map(shownPartyRow);
          if (rows.some((r) => r.status === 'error')) throw new ImportHasErrors(shown, ERROR_MESSAGES.IMPORT_LIST_HAS_ERRORS);
          let added = 0;
          for (const r of rows) {
            if (r.status === 'already_there' || (r.status === 'possible_duplicate' && !anyway.has(r.row))) continue;
            const [row] = await tx.insert(parties).values(r.party!).returning();
            await writeAudit(tx, { ...auditContext(req), action: 'create', entity: 'parties', entityId: row!.id, after: { ...row, importedFromList: true, row: r.row } });
            added += 1;
          }
          return { rows: shown, added, skipped: rows.length - added };
        }),
      );
      return reply.status(result.replayed ? 200 : 201).send(result);
    } catch (err) {
      if (err instanceof ImportHasErrors) return sendImportErrors(reply, err);
      throw err;
    }
  });

  app.get('/api/parties/export', { preHandler: [app.authenticate, requireRole('owner', 'accountant')] }, async (req, reply) => {
    const { type } = z.object({ type: z.enum(PARTY_TYPES).optional() }).parse(req.query);
    const rows = await app.db.select().from(parties).where(type ? eq(parties.type, type) : undefined).orderBy(parties.type, parties.name);
    const lines = [
      PARTY_EXPORT_HEADER.join(','),
      ...rows.map((p) => {
        const bank = p.bank as { accountName?: string; accountNo?: string; ifsc?: string } | null;
        return [p.type, p.name, p.gstin, p.pan, p.phone, p.stateCode, p.address, p.creditDays, p.msmeType, bank?.accountName, bank?.accountNo, bank?.ifsc].map(csvCell).join(',');
      }),
    ];
    return reply
      .header('cache-control', 'no-store')
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="parties${type ? `-${type}` : ''}.csv"`)
      .send(lines.join('\r\n') + '\r\n');
  });

  app.get('/api/parties/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    const [row] = await app.db.select().from(parties).where(eq(parties.id, id));
    if (!row) throw notFound();
    if (req.user.role === 'supervisor' && row.type !== 'labour') throw forbidden();
    return row;
  });

  app.post('/api/parties', { preHandler: write }, async (req, reply) => {
    const { confirmDuplicate, ...parsed } = parseParty(() => partyCreateSchema.parse(req.body));
    const body = await withDefaultState(app.db, parsed);
    const matches = await partyDuplicates(app.db, body);
    if (matches.length > 0 && confirmDuplicate !== true) {
      // A warning, not a refusal: branches can share a PAN. The screen asks "Create anyway?".
      return reply.status(409).send({
        code: 'PARTY_POSSIBLE_DUPLICATE',
        message: duplicateMessage(body, matches),
        details: { matches },
      });
    }
    const created = await app.db.transaction(async (tx) => {
      const [row] = await tx.insert(parties).values(body).returning();
      if (row!.type === 'partner') await createPartnerLedgers(tx, row!);
      const after = matches.length > 0 ? { ...row, confirmedDuplicate: true, matches: matches.map((m) => m.id) } : row;
      await writeAudit(tx, { ...auditContext(req), action: 'create', entity: 'parties', entityId: row!.id, after });
      return row!;
    });
    return reply.status(201).send(withWarnings(created));
  });

  app.patch('/api/parties/:id', { preHandler: write }, async (req) => {
    const { id } = idParams.parse(req.params);
    // Pass 10, 3.8: `confirmBalanceDue` is read here, beside the party's own fields.
    const { confirmBalanceDue: confirmRaw, ...fields } = (req.body ?? {}) as Record<string, unknown>;
    const confirmBalanceDue = z.boolean().optional().parse(confirmRaw) === true;
    const patch = partyPatchSchema.parse(fields);
    return app.db.transaction(async (tx) => {
      const [before] = await tx.select().from(parties).where(eq(parties.id, id)).for('update');
      if (!before) throw notFound();
      // Pass 10, 3.8 (research L2): a labourer leaving with wages owed is paid within two working
      // days (Code on Wages 2019, section 17(2); CA to confirm). Making him inactive says what he is
      // owed; repeating with confirmBalanceDue saves, and the figure goes to the audit row.
      let balanceDueOnLeavingPaise: number | null = null;
      if (before.type === 'labour' && before.active && patch.active === false) {
        const { balancePaise } = await labourBalance(tx, id);
        if (balancePaise > 0) {
          if (!confirmBalanceDue) throw new DomainError('LABOUR_BALANCE_DUE', 409, ERROR_MESSAGES.LABOUR_BALANCE_DUE(before.name, rupeesText(balancePaise)));
          balanceDueOnLeavingPaise = balancePaise;
        }
      }
      // Re-validate the whole party so cross-field rules (GSTIN state, labour rate, ...) hold.
      // Review I-3: PAN-against-GSTIN only when the edit changes the PAN or the GSTIN.
      const panOrGstinChanged = ('pan' in patch && !same(patch.pan, before.pan)) || ('gstin' in patch && !same(patch.gstin, before.gstin));
      const merged = parseParty(() => (panOrGstinChanged ? partyCreateSchema : partyEditSchema).parse({
        type: before.type as PartyType,
        name: before.name,
        gstin: before.gstin,
        pan: before.pan,
        stateCode: before.stateCode,
        phone: before.phone,
        address: before.address,
        bank: before.bank,
        trade: before.trade,
        tradeName: before.tradeName,
        creditDays: before.creditDays,
        msmeType: before.msmeType,
        udyamNo: before.udyamNo,
        dailyRatePaise: before.dailyRatePaise,
        profitShareBps: before.profitShareBps,
        skill: before.skill,
        language: before.language,
        active: before.active,
        ...patch,
      }));
      // Pass 9, 1.8: a new GSTIN has not been checked on the portal yet.
      const gstinChanged = (merged.gstin ?? null) !== (before.gstin?.trim().toUpperCase() ?? null);
      // Every identity edit invalidates pending visits, including a vendor not yet verified.
      const identityChanged = before.type === 'vendor' &&
        ((merged.gstin ?? null) !== (before.gstin?.trim().toUpperCase() ?? null) || bankIdentity(merged.bank ?? null) !== bankIdentity(before.bank ?? null));
      const reverify = identityChanged && before.verificationStatus === 'verified';
      const [after] = await tx
        .update(parties)
        .set({ ...withoutConfirm(merged), ...(gstinChanged ? { gstinCheckedOn: null, gstinCheckedBy: null } : {}), ...(identityChanged ? { verificationRevision: randomUUID() } : {}), ...(reverify ? { verificationStatus: 'unverified' as const, verificationId: null } : {}) })
        .where(eq(parties.id, id))
        .returning();
      if (reverify) {
        await writeAudit(tx, {
          ...auditContext(req),
          action: 'verification_reset',
          entity: 'parties',
          entityId: id,
          before: { verificationStatus: before.verificationStatus, gstin: before.gstin, bank: before.bank },
          after: { verificationStatus: 'unverified', gstin: after!.gstin, bank: after!.bank },
        });
      }
      if (before.type === 'partner' && after!.name !== before.name) {
        for (const [groupCode, suffix] of [['3100', 'Capital'], ['3200', 'Current']] as const) {
          const [group] = await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.systemKey, groupCode));
          await tx
            .update(accounts)
            .set({ name: `${after!.name} ${suffix}` })
            .where(and(eq(accounts.partyId, id), eq(accounts.parentId, group!.id)));
        }
      }
      await writeAudit(tx, { ...auditContext(req), action: 'update', entity: 'parties', entityId: id, before, after: balanceDueOnLeavingPaise === null ? after : { ...after, balanceDueOnLeavingPaise } });
      return withWarnings(after!);
    });
  });

  // Pass 9, 1.8: the office confirmed on the GST portal that the GSTIN is active.
  app.post('/api/parties/:id/gstin-checked', { preHandler: write }, async (req) => {
    const { id } = idParams.parse(req.params);
    return app.db.transaction(async (tx) => {
      const [before] = await tx.select().from(parties).where(eq(parties.id, id)).for('update');
      if (!before) throw notFound();
      if (!before.gstin) throw new DomainError('NO_GSTIN', 422, 'This party has no GSTIN to check.');
      const [after] = await tx.update(parties).set({ gstinCheckedOn: todayIst(), gstinCheckedBy: req.user.id }).where(eq(parties.id, id)).returning();
      await writeAudit(tx, { ...auditContext(req), action: 'gstin_checked', entity: 'parties', entityId: id, after: { gstin: after!.gstin, gstinCheckedOn: after!.gstinCheckedOn } });
      return withWarnings(after!);
    });
  });
}

type PartyRowStatus = ImportRowResult['status'];

/**
 * Pass 11, 1.7: each row of a party list as new, already there (the same type with the same
 * GSTIN, or the same name and phone), a possible duplicate (1.8's check, or the same name
 * earlier in the list) or a mistake. Parties without a GSTIN start in the firm's state (1.5).
 */
async function checkPartyList(db: DbOrTx, csv: string) {
  const read = readPartyList(csv);
  if (read.error) throw new DomainError('IMPORT_BAD_LIST', 422, read.error);
  const out: Array<{ row: number; type: string; name: string; status: PartyRowStatus; message?: string; party?: NonNullable<(typeof read.rows)[number]['party']> }> = [];
  // Review M-10: the parties are read once for the list, not once per row.
  const pool = await partyPool(db);
  for (const r of read.rows) {
    const base = { row: r.row, type: r.type, name: r.name };
    if (r.error || !r.party) {
      out.push({ ...base, status: 'error' as PartyRowStatus, message: r.error });
      continue;
    }
    const party = await withDefaultState(db, r.party);
    const matches = duplicatesAmong(pool, party);
    const there = matches.find(
      (m) =>
        m.type === party.type &&
        ((!!party.gstin && m.gstin === party.gstin) || (normalisePartyName(m.name) === normalisePartyName(party.name) && phoneTail(m.phone) === phoneTail(party.phone))),
    );
    if (there) out.push({ ...base, party, status: 'already_there' as PartyRowStatus, message: ERROR_MESSAGES.PARTY_ALREADY_THERE });
    else if (matches.length > 0) out.push({ ...base, party, status: 'possible_duplicate' as PartyRowStatus, message: duplicateMessage(party, matches) });
    else if (r.sameAsRow !== undefined) out.push({ ...base, party, status: 'possible_duplicate' as PartyRowStatus, message: ERROR_MESSAGES.PARTY_IMPORT_SAME_IN_LIST(r.sameAsRow) });
    else out.push({ ...base, party, status: 'new' as PartyRowStatus });
  }
  return out;
}

const shownPartyRow = (r: { row: number; type: string; name: string; status: PartyRowStatus; message?: string }): ImportRowResult & { name: string } => ({
  row: r.row,
  name: r.name,
  label: r.type,
  status: r.status,
  ...(r.message !== undefined && { message: r.message }),
});
