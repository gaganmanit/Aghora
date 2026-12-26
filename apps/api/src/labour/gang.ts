import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  ERROR_MESSAGES,
  gangSchema,
  importRequestSchema,
  LABOUR_IMPORT_HEADER,
  LABOUR_SKILL_LABEL,
  readCsvList,
  readSkill,
  rupeesToPaise,
  type GangRow,
  type ImportResult,
  type ImportRowResult,
  type LabourSkill,
  type MinDailyWage,
} from '@aghora/shared';
import { rupeesText } from '../alerts/text.js';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { parties } from '../db/schema/masters.js';
import { importFingerprint, ImportHasErrors, runImport, sendImportErrors } from '../imports/importRuns.js';
import { duplicatesAmong, partyPool } from '../masters/parties.js';
import { getSetting } from '../masters/settings.js';
import { belowMinimum } from './wages.js';

/**
 * Pass 11, 3.5 (research L1): the office adds a gang in one go, each with a daily rate, so the first
 * wage sheet never meets a missing rate. One grid (up to 50) or a list (CSV), both through the import
 * runner: every row is checked, a mistake is shown on its row and nothing is added until it is
 * corrected; a labourer like one already on the books (the same name or phone) is added only when
 * ticked; a rate under the minimum for the skill warns on its row and still saves. A supervisor still
 * adds a new labourer on site as before (ruling 12); this is the office's grid beside it.
 */

export type GangRowResult = ImportRowResult & { name?: string; warning?: string };
type Checked = GangRowResult & { party?: { name: string; skill: LabourSkill; phone: string | null; dailyRatePaise: number } };

const PHONE_RE = /^\+?\d{10,15}$/;
const normal = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();

/** Checks each row of a gang (as the grid or a list gives it). */
async function checkGang(db: DbOrTx, rows: Array<{ row: number; input: GangRow; error?: string }>): Promise<Checked[]> {
  const minimum = await getSetting<MinDailyWage | null>(db, 'labour.min_daily_wage').catch(() => null);
  const firstRow = new Map<string, number>();
  const out: Checked[] = [];
  // Review M-10: the parties are read once for the gang, not once per row.
  const pool = await partyPool(db);
  for (const { row, input, error } of rows) {
    const name = input.name.trim().replace(/\s+/g, ' ');
    const base = { row, label: name, name };
    if (error) {
      out.push({ ...base, status: 'error', message: error });
      continue;
    }
    const skill = readSkill(input.skill);
    const phone = input.phone?.trim() || null;
    const rate = input.dailyRatePaise ?? 0;
    const message =
      name.length < 2 ? ERROR_MESSAGES.LABOUR_GANG_NAME
      : !skill ? ERROR_MESSAGES.LABOUR_GANG_SKILL
      : phone && !PHONE_RE.test(phone) ? ERROR_MESSAGES.LABOUR_GANG_PHONE
      : rate <= 0 ? ERROR_MESSAGES.LABOUR_GANG_RATE
      : null;
    if (message) {
      out.push({ ...base, status: 'error', message });
      continue;
    }
    const earlier = firstRow.get(normal(name));
    if (earlier) {
      out.push({ ...base, status: 'error', message: ERROR_MESSAGES.PARTY_IMPORT_SAME_IN_LIST(earlier) });
      continue;
    }
    firstRow.set(normal(name), row);
    const low = belowMinimum(minimum, skill, rate);
    const warning = low ? ERROR_MESSAGES.LABOUR_BELOW_MINIMUM(LABOUR_SKILL_LABEL[low.skill].toLowerCase(), rupeesText(low.minimumPaise)) : undefined;
    const party = { name, skill: skill!, phone, dailyRatePaise: rate };
    const matches = duplicatesAmong(pool, { type: 'labour', name, phone });
    if (matches.length > 0) {
      out.push({ ...base, status: 'possible_duplicate', message: ERROR_MESSAGES.PARTY_SAME_NAME_OR_PHONE(matches.map((m) => m.name).join(', ')), ...(warning ? { warning } : {}), party });
      continue;
    }
    out.push({ ...base, status: 'new', ...(warning ? { warning, message: warning } : {}), party });
  }
  return out;
}

const shown = (rows: Checked[]): GangRowResult[] => rows.map(({ party: _p, ...r }) => r);

/** Adds the checked rows (new ones, and possible duplicates ticked), in one transaction, under the request id. */
async function addGang(tx: Tx, req: FastifyRequest, kind: { scope: string; requestId: string; fingerprint: string }, rows: () => Promise<Checked[]>, anyway: Set<number>) {
  const actor = { id: req.user.id, role: req.user.role };
  return runImport(tx, { kind: 'labourers', scope: kind.scope, requestId: kind.requestId, fingerprint: kind.fingerprint, actor }, async (): Promise<ImportResult> => {
    const checked = await rows();
    if (checked.some((r) => r.status === 'error')) throw new ImportHasErrors(shown(checked), ERROR_MESSAGES.IMPORT_LIST_HAS_ERRORS);
    let added = 0;
    for (const r of checked) {
      if (!r.party || (r.status === 'possible_duplicate' && !anyway.has(r.row))) continue;
      const [row] = await tx.insert(parties).values({ type: 'labour', ...r.party, active: true }).returning();
      await writeAudit(tx, { ...auditContext(req), action: 'create', entity: 'parties', entityId: row!.id, after: { ...row, addedWithGang: true, row: r.row } });
      added += 1;
    }
    return { rows: shown(checked), added, skipped: checked.length - added };
  });
}

/** A list of labourers: name,skill,phone,daily_rate (in rupees). */
function readLabourList(csv: string) {
  const read = readCsvList(csv, LABOUR_IMPORT_HEADER, 500);
  return {
    error: read.error,
    rows: read.rows.map(({ row, cells, error }) => {
      let dailyRatePaise = 0;
      try {
        dailyRatePaise = cells.daily_rate ? rupeesToPaise(cells.daily_rate) : 0;
      } catch {
        dailyRatePaise = 0;
      }
      return { row, input: { name: cells.name, skill: cells.skill, phone: cells.phone || null, dailyRatePaise: Math.max(0, dailyRatePaise) }, error };
    }),
  };
}

async function checkLabourList(db: DbOrTx, csv: string) {
  const read = readLabourList(csv);
  if (read.error) throw new ImportHasErrors([], read.error);
  return checkGang(db, read.rows);
}

const previewBody = z.object({ csv: z.string().min(1).max(500_000) }).strict();

export async function gangRoutes(app: FastifyInstance): Promise<void> {
  // Office only: wages.create is the owner, the manager and the accountant (a supervisor gets 403).
  const office = [app.authenticate, requirePermission('wages.create')];

  app.post('/api/labourers/gang', { preHandler: office }, async (req, reply) => {
    const body = gangSchema.parse(req.body);
    const fingerprint = importFingerprint({ kind: 'labourers', scope: 'gang', csv: JSON.stringify(body.rows), createAnyway: body.createAnyway });
    try {
      const result = await app.db.transaction((tx) =>
        addGang(tx, req, { scope: 'gang', requestId: body.requestId, fingerprint }, () => checkGang(tx, body.rows.map((input, i) => ({ row: i + 1, input }))), new Set(body.createAnyway ?? [])),
      );
      return reply.status(result.replayed ? 200 : 201).send(result);
    } catch (err) {
      // The grid shows each mistake on its own row: `fields` keys them by row ("rows.2").
      if (err instanceof ImportHasErrors) {
        const fields = Object.fromEntries(err.rows.filter((r) => r.status === 'error' && r.message).map((r) => [`rows.${r.row}`, [r.message!]]));
        return reply.status(422).send({ code: 'IMPORT_HAS_ERRORS', message: err.userMessage, details: { rows: err.rows }, fields });
      }
      throw err;
    }
  });

  app.post('/api/labourers/import/preview', { preHandler: office }, async (req, reply) => {
    const { csv } = previewBody.parse(req.body);
    try {
      return { rows: shown(await checkLabourList(app.db, csv)) };
    } catch (err) {
      if (err instanceof ImportHasErrors) return reply.status(422).send({ code: 'IMPORT_BAD_LIST', message: err.userMessage });
      throw err;
    }
  });

  app.post('/api/labourers/import', { preHandler: office }, async (req, reply) => {
    const { csv, createAnyway = [], requestId } = importRequestSchema.parse(req.body);
    const fingerprint = importFingerprint({ kind: 'labourers', scope: 'list', csv, createAnyway });
    try {
      const result = await app.db.transaction((tx) => addGang(tx, req, { scope: 'list', requestId, fingerprint }, () => checkLabourList(tx, csv), new Set(createAnyway)));
      return reply.status(result.replayed ? 200 : 201).send(result);
    } catch (err) {
      if (err instanceof ImportHasErrors) return err.rows.length > 0 ? sendImportErrors(reply, err) : reply.status(422).send({ code: 'IMPORT_BAD_LIST', message: err.userMessage });
      throw err;
    }
  });
}
