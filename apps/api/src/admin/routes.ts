import { join } from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { asc, eq } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { csvCell, PARTY_EXPORT_HEADER } from '@aghora/shared';
import { requireRole } from '../auth/guard.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { items } from '../db/schema/procurement.js';
import { parties, projects } from '../db/schema/masters.js';
import { getSetting } from '../masters/settings.js';
import { backupStatus } from './backupStatus.js';

/**
 * Pass 11, 4.8 (research D3): the owner's view of the backup, and the owner's own copy of the
 * lists and the books as CSV files, one at a time (no zip: no new library).
 */
const exportQuery = z.discriminatedUnion('what', [
  z.object({ what: z.literal('parties') }),
  z.object({ what: z.literal('items') }),
  z.object({ what: z.literal('accounts') }),
  z.object({ what: z.literal('journal'), fy: z.string().regex(/^\d{2}-\d{2}$/, 'Financial year like 26-27') }),
]);

const rupees = (paise: number) => (paise / 100).toFixed(2);

function sendCsv(reply: FastifyReply, name: string, header: readonly string[], rows: unknown[][]) {
  const lines = [header.join(','), ...rows.map((r) => r.map((v) => csvCell(v as never)).join(','))];
  return reply
    .header('cache-control', 'no-store')
    .header('content-type', 'text/csv; charset=utf-8')
    .header('content-disposition', `attachment; filename="${name}.csv"`)
    .send(lines.join('\r\n') + '\r\n');
}

export async function adminRoutes(app: FastifyInstance): Promise<void> {
  const owner = [app.authenticate, requireRole('owner')];
  // The status file lives on the files volume the api already mounts (/data/files in production).
  const statusFile = () => process.env.BACKUP_STATUS_FILE || join(app.config.FILES_DIR, '_system', 'backup-status.json');

  app.get('/api/admin/backup-status', { preHandler: owner }, async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    const status = await backupStatus(new Date(), statusFile());
    return { ...status, restoreDrillOn: (await getSetting<string | null>(app.db, 'backup.restore_drill_on')) ?? null };
  });

  app.get('/api/admin/export', { preHandler: owner }, async (req, reply) => {
    const q = exportQuery.parse(req.query);
    if (q.what === 'parties') {
      const rows = await app.db.select().from(parties).orderBy(parties.type, parties.name);
      return sendCsv(
        reply,
        'parties',
        PARTY_EXPORT_HEADER,
        rows.map((p) => {
          const bank = p.bank as { accountName?: string; accountNo?: string; ifsc?: string } | null;
          return [p.type, p.name, p.gstin, p.pan, p.phone, p.stateCode, p.address, p.creditDays, p.msmeType, bank?.accountName, bank?.accountNo, bank?.ifsc];
        }),
      );
    }
    if (q.what === 'items') {
      const rows = await app.db.select().from(items).orderBy(asc(items.code));
      return sendCsv(
        reply,
        'items',
        ['code', 'name', 'category', 'uom', 'hsn', 'gst_pct', 'active'],
        rows.map((i) => [i.code, i.name, i.category, i.uom, i.hsnSac, String(i.gstBps / 100), i.active ? 'yes' : 'no']),
      );
    }
    if (q.what === 'accounts') {
      const parent = alias(accounts, 'parent');
      const rows = await app.db
        .select({ a: accounts, parentCode: parent.code })
        .from(accounts)
        .leftJoin(parent, eq(parent.id, accounts.parentId))
        .orderBy(asc(accounts.code));
      return sendCsv(
        reply,
        'chart-of-accounts',
        ['code', 'name', 'kind', 'parent_code', 'is_group', 'is_cash_bank', 'active'],
        rows.map(({ a, parentCode }) => [a.code, a.name, a.kind, parentCode, a.isGroup ? 'yes' : 'no', a.isCashBank ? 'yes' : 'no', a.active ? 'yes' : 'no']),
      );
    }
    const rows = await app.db
      .select({
        entryNo: journalEntries.entryNo,
        date: journalEntries.date,
        narration: journalEntries.narration,
        code: accounts.code,
        account: accounts.name,
        debit: journalLines.debitPaise,
        credit: journalLines.creditPaise,
        party: parties.name,
        project: projects.code,
      })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
      .leftJoin(parties, eq(parties.id, journalLines.partyId))
      .leftJoin(projects, eq(projects.id, journalLines.projectId))
      .where(eq(journalEntries.fy, q.fy))
      .orderBy(asc(journalEntries.date), asc(journalEntries.entryNo), asc(journalLines.id));
    return sendCsv(
      reply,
      `journal-${q.fy}`,
      ['entry_no', 'date', 'narration', 'account_code', 'account_name', 'debit', 'credit', 'party', 'project'],
      rows.map((r) => [r.entryNo, r.date, r.narration, r.code, r.account, rupees(r.debit), rupees(r.credit), r.party, r.project]),
    );
  });
}
