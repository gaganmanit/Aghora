import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import {
  can,
  csvCell,
  balanceConfirmationSchema,
  dateSchema,
  depreciationInputSchema,
  ERROR_MESSAGES,
  monthSchema,
  PARTNERS_MAX_INTEREST_BPS,
  partnersFySchema,
  partnersInterestSchema,
  partnersYearEndSchema,
  RETENTION_PAYABLE_ACCOUNT,
} from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { untaggedRetention } from '../accounting/retention.js';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import { waitingPayments } from '../vouchers/service.js';
import { partnerYearEnds, vouchers } from '../db/schema/vouchers.js';
import { DomainError } from '../errors.js';
import { getSetting, setSetting } from '../masters/settings.js';
import { actorAndAudit } from '../procurement/common.js';
import { makePartnersJournal, partnersYearEnd } from './partnersYearEnd.js';
import { partyStatement } from './partyStatement.js';
import { daybook, type DaybookEntry } from './daybook.js';
import { balanceSheet, profitAndLoss, statementRows } from './financialStatements.js';
import { tdsQuarter, tdsRegister } from './tdsRegister.js';
import { cashLimitsReport } from './cashLimits.js';
import { msmeDues } from './msmeDues.js';
import { msmeYearEnd } from './msmeYearEnd.js';
import { gstSummary, type GstSummary } from './gst-summary.js';
import { invoiceReversals } from './invoiceReversals.js';
import { inputReversals } from './inputReversals.js';
import { ledger, type LedgerReport } from './ledger.js';
import { projectCost, type ProjectCostReport } from './project-cost.js';
import { trialBalance, type TrialBalanceReport } from './trial-balance.js';
import { goodsNotBilled } from '../bills/goodsNotBilled.js';
import { balanceConfirmations, confirmationShareText, recordConfirmation } from './balanceConfirmations.js';
import { todayIst } from '../approvals/workflow.js';
import { depreciationJournalOf, depreciationSheet, makeDepreciationJournal } from './depreciation.js';

const MAX_DAYBOOK_DAYS = 366;
const DAY_MS = 86_400_000;

const uuid = z.string().uuid();
const format = z.enum(['json', 'csv']).default('json');

const ordered = (v: { from: string; to: string }, ctx: z.RefinementCtx) => {
  if (v.from > v.to) ctx.addIssue({ code: 'custom', path: ['from'], message: 'from must not be after to' });
};
const range = { from: dateSchema, to: dateSchema, format };

const daybookQuery = z
  .object(range)
  .strict()
  .superRefine(ordered)
  .superRefine((v, ctx) => {
    const days = (Date.parse(`${v.to}T00:00:00Z`) - Date.parse(`${v.from}T00:00:00Z`)) / DAY_MS + 1;
    if (days > MAX_DAYBOOK_DAYS) ctx.addIssue({ code: 'custom', path: ['to'], message: `A day book covers at most ${MAX_DAYBOOK_DAYS} days` });
  });
const ledgerQuery = z
  .object({ accountId: uuid, partyId: uuid.optional(), projectId: uuid.optional(), ...range })
  .strict()
  .superRefine(ordered);
const trialBalanceQuery = z
  .object({ from: dateSchema.optional(), to: dateSchema, format })
  .strict()
  .refine((v) => v.from === undefined || v.from <= v.to, { path: ['from'], message: 'from must not be after to' });
const projectCostQuery = z
  .object({ projectId: uuid.optional(), ...range })
  .strict()
  .superRefine(ordered);
const gstQuery = z.object({ month: monthSchema, format }).strict();
const profitLossQuery = z.object(range).strict().superRefine(ordered);
const balanceSheetQuery = z.object({ asOf: dateSchema, format }).strict();
const fySchema = z
  .string()
  .regex(/^\d{2}-\d{2}$/, 'Give the financial year as 26-27')
  .refine((fy) => (Number(fy.slice(0, 2)) + 1) % 100 === Number(fy.slice(3)), 'Give the financial year as 26-27');
const tdsRegisterQuery = z.object({ fy: fySchema, format }).strict();
/** Pass 9, 1.4: "2026-27" is read as "26-27". */
const tdsQuarterQuery = z
  .object({
    fy: z.preprocess((v) => (typeof v === 'string' && /^\d{4}-\d{2}$/.test(v) ? v.slice(2) : v), fySchema),
    quarter: z.coerce.number().int().min(1).max(4).transform((q) => q as 1 | 2 | 3 | 4),
    format,
  })
  .strict();
const msmeQuery = z.object({ format, asOf: z.literal('year-end').optional() }).strict();
const goodsNotBilledQuery = z.object({ asOf: dateSchema, projectId: uuid.optional(), format }).strict();
const cashLimitsQuery = z.object({ month: monthSchema, format }).strict();
const confirmationsQuery = z.object({ asOf: dateSchema, format }).strict();

/** First day of the Indian financial year (1 April) containing `date`. */
function fyStart(date: string): string {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  return `${m >= 4 ? y : y - 1}-04-01`;
}

/** Paise as rupees with two decimals, e.g. 406000 -> "4060.00", -5 -> "-0.05". */
export function rupees(paise: number): string {
  const abs = Math.abs(paise);
  return `${paise < 0 ? '-' : ''}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/**
 * RFC 4180: fields with comma, quote or line break are quoted, quotes doubled; CRLF line ends.
 * Text that a spreadsheet would run as a formula (=, +, -, @, tab or line break first) gets a
 * leading apostrophe. Plain numbers, including signed amounts such as -2500.00, are left as they are.
 */
export function toCsv(header: string[], rows: Array<Array<string | number>>): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export const CSV_HEADERS = {
  daybook: ['Date', 'Entry No', 'Narration', 'Account Code', 'Account Name', 'Party', 'Project', 'Debit', 'Credit'],
  ledger: ['Date', 'Entry No', 'Narration', 'Debit', 'Credit', 'Balance'],
  trialBalance: ['Code', 'Name', 'Debit', 'Credit'],
  projectCost: ['Project Code', 'Project Name', 'Type', 'Account Code', 'Account Name', 'Amount', 'Margin %'],
  gstSummary: ['Section', 'Rate %', 'Head', 'Taxable', 'Tax'],
  invoiceReversals: ['Month', 'Invoice', 'Invoice date', 'Reversal date', 'CGST', 'SGST', 'IGST'],
  inputReversals: ['Month', 'Source', 'Bill', 'Bill ID', 'Project', 'Project ID', 'Posting date', 'Reversal date', 'Posting entry ID', 'Reversal entry ID', 'CGST', 'SGST', 'IGST'],
  statement: ['Section', 'Group', 'Code', 'Name', 'Amount'],
  tdsRegister: ['tan', 'Month', 'Section', 'Deducted', 'Deposited', 'Short', 'Due on', 'Status'],
  cashLimits: ['Date', 'Party', 'Kind', 'Total', 'Vouchers'],
  tdsQuarter: ['tan', 'section', 'deductee', 'pan', 'date', 'amount_credited', 'tds', 'rate_pct', 'document'],
  tdsQuarterChallans: ['tan', 'month', 'deposited', 'challan_date', 'challan'],
  msmeDues: ['Supplier', 'MSME', 'Udyam number', 'Bill', 'Bill date', 'Unpaid', 'Pay by', 'Days left', 'Status'],
  goodsNotBilled: ['supplier', 'delivery', 'date', 'age_days', 'site', 'order', 'value'],
  balanceConfirmations: ['party', 'type', 'balance', 'retention_held', 'state', 'confirmed_balance', 'recorded_on', 'note'],
};

/** Statement rows with the amount in rupees. */
const money = (rows: Array<[string, string, string, string, number]>) => rows.map(([a, b, c, d, paise]) => [a, b, c, d, rupees(paise)]);

const daybookRows = (entries: DaybookEntry[]) =>
  entries.flatMap((e) =>
    e.lines.map((l) => [
      e.date,
      e.entryNo,
      e.narration,
      l.accountCode,
      l.accountName,
      l.partyName ?? '',
      l.projectCode ?? '',
      rupees(l.debitPaise),
      rupees(l.creditPaise),
    ]),
  );

const ledgerRows = (r: LedgerReport) => [
  [r.from, '', 'Opening balance', '', '', rupees(r.openingPaise)],
  ...r.rows.map((x) => [x.date, x.entryNo, x.narration, rupees(x.debitPaise), rupees(x.creditPaise), rupees(x.balancePaise)]),
  [r.to, '', 'Closing balance', '', '', rupees(r.closingPaise)],
];

const trialBalanceRows = (r: TrialBalanceReport) => [
  ...r.rows.map((x) => [x.code, x.name, rupees(x.debitPaise), rupees(x.creditPaise)]),
  ['', 'Total', rupees(r.totals.debitPaise), rupees(r.totals.creditPaise)],
];

/** Type is cost | revenue | total_cost | margin; Margin % (two decimals) only on the margin row. */
const projectCostRows = (r: ProjectCostReport) =>
  r.projects.flatMap((p) => {
    const head = [p.projectCode, p.projectName];
    return [
      ...p.costs.map((c) => [...head, 'cost', c.code, c.name, rupees(c.paise), '']),
      [...head, 'total_cost', '', '', rupees(p.totalCostPaise), ''],
      [...head, 'revenue', '4100', 'Construction Contract Revenue', rupees(p.revenuePaise), ''],
      [...head, 'margin', '', '', rupees(p.marginPaise), p.marginBps === null ? '' : rupees(p.marginBps)],
    ];
  });

/**
 * Sections: output, input (per rate and head, net of debit notes), debit_notes (the input given
 * back, already taken off input), utilisation (Head = "igst>cgst"), net_payable, carry_forward.
 */
const gstRows = (r: GstSummary) => [
  ...(['output', 'input'] as const).flatMap((s) =>
    r[s].rows.map((x) => [s, rupees(x.gstBps).replace(/\.00$/, ''), x.head, rupees(x.taxablePaise), rupees(x.taxPaise)]),
  ),
  ...r.debitNotes.rows.map((x) => ['debit_notes', rupees(x.gstBps).replace(/\.00$/, ''), x.head, rupees(x.taxablePaise), rupees(x.taxPaise)]),
  ...r.utilisation.map((u) => ['utilisation', '', `${u.from}>${u.to}`, '', rupees(u.paise)]),
  ...(['netPayable', 'carryForward'] as const).flatMap((s) =>
    (['cgst', 'sgst', 'igst'] as const).map((h) => [s === 'netPayable' ? 'net_payable' : 'carry_forward', '', h, '', rupees(r[s][h])]),
  ),
  // Pass 8, 1.5: Rule 37 and debit-note credit lines, only when there is an amount.
  ...r.itcLines.filter((l) => l.paise !== 0).map((l) => [l.key, '', '', '', rupees(l.paise)]),
];

function sendCsv(reply: FastifyReply, filename: string, body: string) {
  return reply
    .header('content-type', 'text/csv; charset=utf-8')
    .header('content-disposition', `attachment; filename="${filename}"`)
    .send(body);
}

/** Core reports (permission reports.view): all amounts integer paise in JSON, rupees in CSV. */
export async function reportRoutes(app: FastifyInstance): Promise<void> {
  const guard = { preHandler: [app.authenticate, requirePermission('reports.view')] };

  app.get('/api/reports/daybook', guard, async (req, reply) => {
    const q = daybookQuery.parse(req.query);
    const entries = await daybook(app.db, q.from, q.to);
    if (q.format === 'csv') return sendCsv(reply, `daybook-${q.from}-${q.to}.csv`, toCsv(CSV_HEADERS.daybook, daybookRows(entries)));
    return { from: q.from, to: q.to, entries };
  });

  app.get('/api/reports/ledger', guard, async (req, reply) => {
    const q = ledgerQuery.parse(req.query);
    const report = await ledger(app.db, q);
    if (q.format === 'csv') return sendCsv(reply, `ledger-${report.accountCode}-${q.from}-${q.to}.csv`, toCsv(CSV_HEADERS.ledger, ledgerRows(report)));
    return report;
  });

  app.get('/api/reports/trial-balance', guard, async (req, reply) => {
    const q = trialBalanceQuery.parse(req.query);
    const from = q.from ?? fyStart(q.to);
    const report = await trialBalance(app.db, from, q.to);
    if (q.format === 'csv') return sendCsv(reply, `trial-balance-${from}-${q.to}.csv`, toCsv(CSV_HEADERS.trialBalance, trialBalanceRows(report)));
    return report;
  });

  app.get('/api/reports/project-cost', guard, async (req, reply) => {
    const q = projectCostQuery.parse(req.query);
    const report = await projectCost(app.db, q);
    if (q.format === 'csv') return sendCsv(reply, `project-cost-${q.from}-${q.to}.csv`, toCsv(CSV_HEADERS.projectCost, projectCostRows(report)));
    return report;
  });

  app.get('/api/reports/gst-summary', guard, async (req, reply) => {
    const q = gstQuery.parse(req.query);
    reply.header('cache-control', 'no-store');
    // Read invoice status and its journal from the same snapshot if a cancellation
    // is committed while the report is open. Keep the established summary CSV intact.
    const report = await app.db.transaction(async (tx) => {
      const summary = await gstSummary(tx, q.month);
      const movements = q.format === 'json' ? await invoiceReversals(tx, q.month) : [];
      const inputMovements = q.format === 'json' ? await inputReversals(tx, q.month) : [];
      return { ...summary, invoiceReversals: movements, inputReversals: inputMovements };
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
    if (q.format === 'csv') return sendCsv(reply, `gst-summary-${q.month}.csv`, toCsv(CSV_HEADERS.gstSummary, gstRows(report)));
    return report;
  });

  app.get('/api/reports/invoice-reversals', guard, async (req, reply) => {
    const { month, format } = gstQuery.parse(req.query);
    const rows = await invoiceReversals(app.db, month);
    if (format === 'csv') {
      const movements = rows.map((r) => [
        month, r.docNo, r.invoiceDate, r.reversalDate,
        rupees(r.cgstPaise), rupees(r.sgstPaise), rupees(r.igstPaise),
      ]);
      return sendCsv(reply, `invoice-reversals-${month}.csv`, toCsv(CSV_HEADERS.invoiceReversals, movements));
    }
    return { month, invoiceReversals: rows };
  });

  /** Retention payable held without a project or contractor (code check 14 Dec, M-5). */
  app.get('/api/reports/retention-untagged', guard, async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    const account = await systemAccount(app.db, RETENTION_PAYABLE_ACCOUNT);
    return { accountId: account.id, rows: await untaggedRetention(app.db, account.id) };
  });

  app.get('/api/reports/input-reversals', guard, async (req, reply) => {
    const { month, format } = gstQuery.parse(req.query);
    reply.header('cache-control', 'no-store');
    const rows = await app.db.transaction((tx) => inputReversals(tx, month), {
      isolationLevel: 'repeatable read', accessMode: 'read only',
    });
    if (format === 'csv') {
      // toCsv guards user-entered text such as project names against spreadsheet formulas.
      const movements = rows.map((r) => [
        month, r.sourceType, r.docNo, r.billId, r.projectName ?? '', r.projectId ?? '',
        r.postingDate, r.reversalDate, r.postingEntryId, r.reversalEntryId,
        rupees(r.cgstPaise), rupees(r.sgstPaise), rupees(r.igstPaise),
      ]);
      return sendCsv(reply, `input-reversals-${month}.csv`, toCsv(CSV_HEADERS.inputReversals, movements));
    }
    return { month, inputReversals: rows };
  });

  /** Profit and loss for a period (Pass 7, 3.1). */
  app.get('/api/reports/profit-loss', guard, async (req, reply) => {
    const q = profitLossQuery.parse(req.query);
    const report = await profitAndLoss(app.db, q.from, q.to);
    if (q.format === 'csv') {
      const rows = money([
        ...statementRows('Income', report.income),
        ['Total', '', '', 'Total income', report.totalIncomePaise],
        ...statementRows('Expenses', report.expenses),
        ['Total', '', '', 'Total expenses', report.totalExpensePaise],
        ['Total', '', '', 'Profit', report.profitPaise],
      ]);
      return sendCsv(reply, `profit-loss-${q.from}-${q.to}.csv`, toCsv(CSV_HEADERS.statement, rows));
    }
    return report;
  });

  /** Balance sheet as at a date (Pass 7, 3.1). */
  app.get('/api/reports/balance-sheet', guard, async (req, reply) => {
    const q = balanceSheetQuery.parse(req.query);
    const report = await balanceSheet(app.db, q.asOf);
    if (q.format === 'csv') {
      const rows = money([
        ...statementRows('Assets', report.assets),
        ['Total', '', '', 'Total assets', report.totalAssetsPaise],
        ...statementRows('Liabilities', report.liabilities),
        ...statementRows("Partners' funds", report.funds),
        ['Total', '', '', 'Total liabilities and funds', report.totalLiabilitiesAndFundsPaise],
      ]);
      return sendCsv(reply, `balance-sheet-${q.asOf}.csv`, toCsv(CSV_HEADERS.statement, rows));
    }
    return report;
  });

  /** TDS deducted against deposited, by month and section (Pass 7, 3.2). */
  app.get('/api/reports/tds-register', guard, async (req, reply) => {
    const q = tdsRegisterQuery.parse(req.query);
    reply.header('cache-control', 'no-store');
    const report = await tdsRegister(app.db, q.fy);
    if (q.format === 'csv') {
      const rows = report.months.map((m) => [report.tan ?? '', m.month, m.section, rupees(m.deductedPaise), rupees(m.depositedPaise), rupees(m.shortPaise), m.dueOn, m.status]);
      return sendCsv(reply, `tds-register-${q.fy}.csv`, toCsv(CSV_HEADERS.tdsRegister, rows));
    }
    return report;
  });

  /** Pass 9, 1.4: the quarter's TDS statement working: deductions, then the challans of its months. */
  app.get('/api/reports/tds-quarter', guard, async (req, reply) => {
    const q = tdsQuarterQuery.parse(req.query);
    reply.header('cache-control', 'no-store');
    const report = await tdsQuarter(app.db, q.fy, q.quarter);
    if (q.format === 'csv') {
      const deductions = report.deductions.map((d) => [
        report.tan ?? '',
        d.section,
        d.deductee,
        d.pan ?? '',
        d.date,
        d.amountCreditedPaise === null ? '' : rupees(d.amountCreditedPaise),
        rupees(d.tdsPaise),
        d.rateBps === null ? '' : rupees(d.rateBps),
        d.correction ? `${d.document} (${d.correction})` : d.document,
      ]);
      const challans = report.challans.map((c) => [report.tan ?? '', c.month, rupees(c.depositedPaise), c.challan?.date ?? '', c.challan?.reference ?? 'Challan not recorded']);
      const body = toCsv(CSV_HEADERS.tdsQuarter, deductions) + '\r\n' + toCsv(CSV_HEADERS.tdsQuarterChallans, challans);
      return sendCsv(reply, `tds-quarter-${q.fy}-Q${q.quarter}.csv`, body);
    }
    return report;
  });

  /** Pass 9, 1.2: cash payments over ₹10,000 a day to one person and cash receipts of ₹2 lakh, for a month. */
  app.get('/api/reports/cash-limits', guard, async (req, reply) => {
    const q = cashLimitsQuery.parse(req.query);
    reply.header('cache-control', 'no-store');
    const report = await cashLimitsReport(app.db, q.month);
    if (q.format === 'csv') {
      const rows = report.rows.map((r) => [r.date, r.partyName, r.label, rupees(r.totalPaise), r.docNos.join(' ')]);
      return sendCsv(reply, `cash-limits-${q.month}.csv`, toCsv(CSV_HEADERS.cashLimits, rows));
    }
    return report;
  });

  /** Pass 8, 1.4: the year's partners' entries: the rate, and the journal already made if any. */
  app.get('/api/reports/partners-year-end', guard, async (req, reply) => {
    const { fy } = z.object({ fy: partnersFySchema }).strict().parse(req.query);
    reply.header('cache-control', 'no-store');
    const interestBps = await getSetting<number | null>(app.db, 'partners.interest_bps').catch(() => null);
    const [made] = await app.db
      .select({ voucherId: vouchers.id, status: vouchers.status, docNo: vouchers.docNo, computed: partnerYearEnds.computed, createdAt: partnerYearEnds.createdAt })
      .from(partnerYearEnds)
      .innerJoin(vouchers, eq(vouchers.id, partnerYearEnds.voucherId))
      .where(eq(partnerYearEnds.fy, fy));
    return { fy, interestBps, journal: made && made.status !== 'cancelled' ? made : null };
  });

  app.post('/api/reports/partners-year-end/preview', guard, async (req) => {
    const body = partnersYearEndSchema.parse(req.body);
    return partnersYearEnd(app.db, body.fy, body.remuneration);
  });

  app.post('/api/reports/partners-year-end/journal', { preHandler: [app.authenticate, requireRole('owner')] }, async (req, reply) => {
    const body = partnersYearEndSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const voucher = await app.db.transaction((tx) => makePartnersJournal(tx, body.fy, body.remuneration, actor, audit));
    return reply.code(201).send(voucher);
  });

  /** The deed's interest rate on capital (bps a year; null: none). Owner only; above 12% is refused. */
  app.put('/api/reports/partners-year-end/interest', { preHandler: [app.authenticate, requireRole('owner')] }, async (req) => {
    const { interestBps } = partnersInterestSchema.parse(req.body);
    if (interestBps !== null && interestBps > PARTNERS_MAX_INTEREST_BPS) throw new DomainError('INTEREST_ABOVE_12', 422, ERROR_MESSAGES.INTEREST_ABOVE_12);
    await app.db.transaction(async (tx) => {
      const before = await getSetting<number | null>(tx, 'partners.interest_bps').catch(() => null);
      await setSetting(tx, 'partners.interest_bps', interestBps);
      await writeAudit(tx, { ...auditContext(req), action: 'update', entity: 'settings', entityId: 'partners.interest_bps', before: { value: before }, after: { value: interestBps } });
    });
    return { interestBps };
  });

  /**
   * Pass 10, 1.7: the year-end depreciation sheet, with the CA's rates in the query
   * (`rates=accountId:bps,...`, `half=lineId,...` for additions at half rate), and the journal if made.
   */
  app.get('/api/reports/depreciation', guard, async (req, reply) => {
    const pair = z.string().regex(/^[0-9a-f-]{36}:\d{1,5}$/i);
    const q = z
      .object({ fy: partnersFySchema, rates: z.string().max(10_000).optional(), half: z.string().max(80_000).optional() })
      .strict()
      .parse(req.query);
    const rates = (q.rates ? q.rates.split(',').filter(Boolean) : []).map((p) => {
      const [accountId, bps] = pair.parse(p).split(':');
      return { accountId: accountId!, rateBps: Number(bps) };
    });
    const input = depreciationInputSchema.parse({ rates, halfRate: q.half ? q.half.split(',').filter(Boolean) : [] });
    reply.header('cache-control', 'no-store');
    const sheet = await depreciationSheet(app.db, q.fy, input);
    return { ...sheet, journal: await depreciationJournalOf(app.db, q.fy) };
  });

  app.post('/api/reports/depreciation/:fy/journal', { preHandler: [app.authenticate, requirePermission('vouchers.create')] }, async (req, reply) => {
    const { fy } = z.object({ fy: partnersFySchema }).parse(req.params);
    const body = depreciationInputSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const voucher = await app.db.transaction((tx) => makeDepreciationJournal(tx, fy, body, actor, audit));
    return reply.code(201).send(voucher);
  });

  /**
   * Pass 8, 1.8: a supplier's, contractor's or client's statement with the running balance and
   * what is still open. Office roles that see reports or make vouchers; never a supervisor.
   */
  app.get('/api/parties/:id/statement', {
    preHandler: [app.authenticate, async (req) => {
      if (!can(req.user.role, 'reports.view') && !can(req.user.role, 'vouchers.create')) throw new DomainError('FORBIDDEN', 403, 'You do not have permission to do this');
    }],
  }, async (req, reply) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const q = z.object({ from: dateSchema, to: dateSchema, projectId: uuid.optional() }).strict().superRefine(ordered).parse(req.query);
    reply.header('cache-control', 'no-store');
    return partyStatement(app.db, id, q);
  });

  /**
   * Review M-1: what payment vouchers not yet approved already pay a supplier or contractor
   * (Dr 2110), for the voucher form; `exclude` leaves out the voucher being edited.
   */
  app.get('/api/parties/:id/payments-waiting', { preHandler: [app.authenticate, requirePermission('vouchers.create')] }, async (req, reply) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const q = z.object({ exclude: uuid.optional() }).strict().parse(req.query);
    reply.header('cache-control', 'no-store');
    return { waitingPaise: await waitingPayments(app.db, id, q.exclude) };
  });

  /** Unpaid bills of micro and small suppliers against the 45-day limit (Pass 7, 3.6). */
  app.get('/api/reports/msme-dues', guard, async (req, reply) => {
    const q = msmeQuery.parse(req.query);
    reply.header('cache-control', 'no-store');
    // Pass 10, 1.9: as on 31 March, the bills whose limit falls by the year end.
    if (q.asOf === 'year-end') {
      const r = await msmeYearEnd(app.db);
      if (q.format === 'csv') {
        const rows = r.bills.map((b) => [b.partyName, b.msmeType, b.udyamNo ?? '', b.billNo ?? '', b.billDate, rupees(b.outstandingPaise), b.dueDate, b.daysLeft, b.label]);
        return sendCsv(reply, `msme-dues-${r.yearEnd}.csv`, toCsv(CSV_HEADERS.msmeDues, rows));
      }
      return r;
    }
    const report = await msmeDues(app.db);
    if (q.format === 'csv') {
      const rows = report.bills.map((b) => [b.partyName, b.msmeType, b.udyamNo ?? '', b.billNo ?? '', b.billDate, rupees(b.outstandingPaise), b.dueDate, b.daysLeft, b.status]);
      return sendCsv(reply, `msme-dues-${report.today}.csv`, toCsv(CSV_HEADERS.msmeDues, rows));
    }
    return report;
  });

  /** Pass 10, 1.2: deliveries not yet billed, delivery by delivery, against the 2170 ledger. */
  app.get('/api/reports/goods-not-billed', guard, async (req, reply) => {
    const q = goodsNotBilledQuery.parse(req.query);
    reply.header('cache-control', 'no-store');
    const report = await app.db.transaction((tx) => goodsNotBilled(tx, q), { isolationLevel: 'repeatable read', accessMode: 'read only' });
    if (q.format === 'csv') {
      const rows = report.rows.map((r) => [r.vendorName, r.grnNo ?? '', r.grnDate, r.ageDays, r.projectCode, r.poNo ?? '', rupees(r.valuePaise)]);
      return sendCsv(reply, `goods-not-billed-${q.asOf}.csv`, toCsv(CSV_HEADERS.goodsNotBilled, rows));
    }
    return report;
  });

  /** Pass 10, 1.8: balance confirmations as on a date, with the control ledgers to tie them to. */
  app.get('/api/reports/balance-confirmations', guard, async (req, reply) => {
    const q = confirmationsQuery.parse(req.query);
    reply.header('cache-control', 'no-store');
    const report = await app.db.transaction((tx) => balanceConfirmations(tx, q.asOf), { isolationLevel: 'repeatable read', accessMode: 'read only' });
    if (q.format === 'csv') {
      const rows = report.rows.map((r) => [
        r.name,
        r.type,
        rupees(r.balancePaise),
        rupees(r.retentionPaise),
        r.state,
        r.confirmation ? rupees(r.confirmation.balancePaise) : '',
        r.confirmation ? todayIst(r.confirmation.recordedAt) : '',
        r.confirmation?.note ?? '',
      ]);
      return sendCsv(reply, `balance-confirmations-${q.asOf}.csv`, toCsv(CSV_HEADERS.balanceConfirmations, rows));
    }
    return report;
  });

  /** The text to send on WhatsApp; the screen opens it, nothing is sent by itself. */
  app.get('/api/reports/balance-confirmations/share-text', guard, async (req, reply) => {
    const q = z.object({ partyId: uuid, asOf: dateSchema }).strict().parse(req.query);
    reply.header('cache-control', 'no-store');
    return confirmationShareText(app.db, q.partyId, q.asOf);
  });

  app.post('/api/balance-confirmations', { preHandler: [app.authenticate, requirePermission('vouchers.create')] }, async (req, reply) => {
    const body = balanceConfirmationSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const row = await app.db.transaction((tx) => recordConfirmation(tx, body, actor, audit));
    return reply.code(201).send(row);
  });
}
