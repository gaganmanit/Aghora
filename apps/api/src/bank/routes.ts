import type { FastifyInstance, FastifyRequest } from 'fastify';
import { asc, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  csvCell,
  BANK_LINE_STATUSES,
  BANK_PRESETS,
  bankAutoMatchSchema,
  bankIgnoreSchema,
  bankImportSchema,
  bankManualMatchSchema,
  bankPreviewSchema,
  bankVoucherFromLineSchema,
  dateSchema,
} from '@aghora/shared';
import { auditContext } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import { todayIst } from '../approvals/workflow.js';
import { bankStatements } from '../db/schema/bank.js';
import { users } from '../db/schema/identity.js';
import {
  autoMatch,
  bankAccounts,
  bookLines,
  ignoreLine,
  importStatement,
  manualMatch,
  previewStatement,
  reconciliationStatement,
  releaseCancelledVoucher,
  statementLines,
  unmatch,
  voucherFromLine,
} from './reco.js';

const uuid = z.string().uuid();
const accountQuery = z.object({ accountId: uuid });
const linesQuery = z.object({ accountId: uuid, status: z.enum(BANK_LINE_STATUSES).optional(), from: dateSchema.optional(), to: dateSchema.optional() });
const bookQuery = z.object({
  accountId: uuid,
  unmatched: z.enum(['1', '0']).optional(),
  amountPaise: z.coerce.number().int().optional(),
  from: dateSchema.optional(),
  to: dateSchema.optional(),
});
const recoQuery = z.object({ accountId: uuid, asOf: dateSchema.optional(), format: z.enum(['json', 'csv']).optional() });
const idParams = z.object({ id: uuid });
const expectedLine = z.object({
  operatorId: uuid, accountId: uuid, status: z.enum(BANK_LINE_STATUSES),
  voucherId: uuid.nullable(), journalLineId: uuid.nullable(),
}).strict();

function ctx(req: FastifyRequest) {
  const { ip, device } = auditContext(req);
  return { actor: { id: req.user.id, role: req.user.role }, audit: { ip, device } };
}

/** Bank reconciliation: statement import (CSV), matching, vouchers for bank-only lines, the BRS. */
export async function bankRoutes(app: FastifyInstance): Promise<void> {
  const readers = [app.authenticate, requirePermission('reports.view')];
  const writers = [app.authenticate, requirePermission('bank.reconcile')];

  app.get('/api/bank/accounts', { preHandler: readers }, async () => bankAccounts(app.db));

  app.get('/api/bank/presets', { preHandler: readers }, async () =>
    Object.entries(BANK_PRESETS).map(([id, p]) => ({ id, label: p.label, mapping: p.mapping })),
  );

  app.post('/api/bank/statements/preview', { preHandler: writers, bodyLimit: 6 * 1024 * 1024 }, async (req) => {
    const body = bankPreviewSchema.parse(req.body);
    const p = previewStatement(body.content, body.mapping);
    return { ...p, lines: p.lines.slice(0, 200), lineCount: p.lines.length };
  });

  app.post('/api/bank/statements', { preHandler: writers, bodyLimit: 6 * 1024 * 1024 }, async (req, reply) => {
    const body = bankImportSchema.parse(req.body);
    const { actor, audit } = ctx(req);
    return reply.status(201).send(await app.db.transaction((tx) => importStatement(tx, body, actor, audit)));
  });

  app.get('/api/bank/statements', { preHandler: readers }, async (req) => {
    const { accountId } = accountQuery.parse(req.query);
    return app.db
      .select({
        id: bankStatements.id,
        fileName: bankStatements.fileName,
        fromDate: bankStatements.fromDate,
        toDate: bankStatements.toDate,
        lineCount: bankStatements.lineCount,
        duplicateCount: bankStatements.duplicateCount,
        closingBalancePaise: bankStatements.closingBalancePaise,
        mapping: bankStatements.mapping,
        importedAt: bankStatements.importedAt,
        importedByName: users.name,
      })
      .from(bankStatements)
      .innerJoin(users, eq(users.id, bankStatements.importedBy))
      .where(eq(bankStatements.accountId, accountId))
      .orderBy(desc(bankStatements.importedAt), asc(bankStatements.fromDate));
  });

  app.get('/api/bank/lines', { preHandler: readers }, async (req) => statementLines(app.db, linesQuery.parse(req.query)));

  app.get('/api/bank/book-lines', { preHandler: readers }, async (req) => {
    const q = bookQuery.parse(req.query);
    return bookLines(app.db, { accountId: q.accountId, unmatchedOnly: q.unmatched === '1', amountPaise: q.amountPaise, from: q.from, to: q.to });
  });

  app.post('/api/bank/auto-match', { preHandler: writers }, async (req) => {
    const body = bankAutoMatchSchema.extend({ expectedOperatorId: uuid.optional() }).parse(req.body);
    const { actor, audit } = ctx(req);
    return app.db.transaction((tx) => autoMatch(tx, body.accountId, body.dateWindowDays, actor, audit, body.expectedOperatorId));
  });

  app.post('/api/bank/lines/:id/match', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { journalLineId, expected } = bankManualMatchSchema.extend({ expected: expectedLine.optional() }).parse(req.body);
    const { actor, audit } = ctx(req);
    return app.db.transaction((tx) => manualMatch(tx, id, journalLineId, actor, audit, expected));
  });

  app.post('/api/bank/lines/:id/release-voucher', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = z.object({ voucherId: uuid, expectedOperatorId: uuid }).strict().parse(req.body);
    const { actor, audit } = ctx(req);
    return app.db.transaction(tx => releaseCancelledVoucher(tx, id, body, actor, audit));
  });

  app.post('/api/bank/lines/:id/unmatch', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { expected } = z.object({ expected: expectedLine.optional() }).strict().parse(req.body ?? {});
    const { actor, audit } = ctx(req);
    return app.db.transaction((tx) => unmatch(tx, id, actor, audit, expected));
  });

  app.post('/api/bank/lines/:id/ignore', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { reason, expected } = bankIgnoreSchema.extend({ expected: expectedLine.optional() }).parse(req.body);
    const { actor, audit } = ctx(req);
    return app.db.transaction((tx) => ignoreLine(tx, id, reason, actor, audit, expected));
  });

  app.post('/api/bank/lines/:id/voucher', { preHandler: [app.authenticate, requirePermission('bank.reconcile'), requirePermission('vouchers.create')] }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = bankVoucherFromLineSchema.extend({ expected: expectedLine.optional() }).parse(req.body);
    const { actor, audit } = ctx(req);
    return reply.status(201).send(await app.db.transaction((tx) => voucherFromLine(tx, id, body, actor, audit)));
  });

  app.get('/api/bank/reconciliation', { preHandler: readers }, async (req, reply) => {
    const q = recoQuery.parse(req.query);
    const s = await reconciliationStatement(app.db, q.accountId, q.asOf ?? todayIst());
    if (q.format !== 'csv') return s;
    // Pass 10, 1.11: the statement for the CA, section by section (amounts in rupees, positive).
    reply.header('cache-control', 'no-store');
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="bank-reconciliation-${s.account.code}-${s.asOf}.csv"`)
      .send(recoCsv(s));
  });
}

const rupees = (paise: number) => `${paise < 0 ? '-' : ''}${Math.floor(Math.abs(paise) / 100)}.${String(Math.abs(paise) % 100).padStart(2, '0')}`;

/**
 * Pass 10, 1.11: the reconciliation statement as CSV (`section,date,entry,particulars,amount`): the
 * balance as per books, each item not yet in the bank, each bank item not in the books, the balance
 * as per bank (worked out, and as the statement shows it) and the difference.
 */
export function recoCsv(s: Awaited<ReturnType<typeof reconciliationStatement>>): string {
  type Book = (typeof s.unpresentedPayments.items)[number];
  type Bank = (typeof s.bankDebitsNotInBooks.items)[number];
  const rows: Array<Array<string | number>> = [['Balance as per books', s.asOf, '', s.account.name, rupees(s.bookBalancePaise)]];
  const book = (section: string, items: Book[]) => items.forEach((b) => rows.push([section, b.date, b.entryNo ?? '', [b.narration, b.instrumentRef].filter(Boolean).join(' · '), rupees(Math.abs(b.amountPaise))]));
  const bank = (section: string, items: Bank[]) => items.forEach((l) => rows.push([section, l.date, l.ref ?? '', l.description, rupees(Math.abs(l.amountPaise))]));
  book('Payments not yet in the bank', s.unpresentedPayments.items);
  book('Receipts not yet in the bank', s.uncreditedReceipts.items);
  bank('Bank debits not in the books', s.bankDebitsNotInBooks.items);
  bank('Bank credits not in the books', s.bankCreditsNotInBooks.items);
  rows.push(['Balance as per bank (worked out)', s.asOf, '', '', rupees(s.computedBankBalancePaise)]);
  rows.push(['Balance as per bank statement', s.statementBalanceDate ?? '', '', s.statementBalancePaise === null ? 'No balance in the statement' : '', s.statementBalancePaise === null ? '' : rupees(s.statementBalancePaise)]);
  rows.push(['Difference', '', '', '', s.differencePaise === null ? '' : rupees(s.differencePaise)]);
  return [['section', 'date', 'entry', 'particulars', 'amount'], ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
