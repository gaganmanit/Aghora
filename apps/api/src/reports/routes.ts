import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { dateSchema } from '@aghora/shared';
import { requirePermission } from '../auth/guard.js';
import { daybook, type DaybookEntry } from './daybook.js';
import { gstSummary, type GstSummary } from './gst-summary.js';
import { invoiceReversals } from './invoiceReversals.js';
import { inputReversals } from './inputReversals.js';
import { ledger, type LedgerReport } from './ledger.js';
import { projectCost, type ProjectCostReport } from './project-cost.js';
import { trialBalance, type TrialBalanceReport } from './trial-balance.js';

const MAX_DAYBOOK_DAYS = 366;
const DAY_MS = 86_400_000;

const uuid = z.string().uuid();
const format = z.enum(['json', 'csv']).default('json');
const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Month must be YYYY-MM')
  .refine((month) => dateSchema.safeParse(`${month}-01`).success, 'Month must be a valid calendar month');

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

/** RFC 4180: fields with comma, quote or line break are quoted, quotes doubled; CRLF line ends. */
export function toCsv(header: string[], rows: Array<Array<string | number>>): string {
  const cell = (v: string | number) => {
    const s = String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

export const CSV_HEADERS = {
  daybook: ['Date', 'Entry No', 'Narration', 'Account Code', 'Account Name', 'Party', 'Project', 'Debit', 'Credit'],
  ledger: ['Date', 'Entry No', 'Narration', 'Debit', 'Credit', 'Balance'],
  trialBalance: ['Code', 'Name', 'Debit', 'Credit'],
  projectCost: ['Project Code', 'Project Name', 'Type', 'Account Code', 'Account Name', 'Amount', 'Margin %'],
  gstSummary: ['Section', 'Rate %', 'Head', 'Taxable', 'Tax'],
  invoiceReversals: ['Month', 'Invoice', 'Invoice date', 'Reversal date', 'CGST', 'SGST', 'IGST'],
  inputReversals: ['Month', 'Source', 'Bill', 'Bill ID', 'Project', 'Project ID', 'Posting date', 'Reversal date', 'Posting entry ID', 'Reversal entry ID', 'CGST', 'SGST', 'IGST'],
};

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

/** Sections: output, input (per rate and head), utilisation (Head = "igst>cgst"), net_payable, carry_forward. */
const gstRows = (r: GstSummary) => [
  ...(['output', 'input'] as const).flatMap((s) =>
    r[s].rows.map((x) => [s, rupees(x.gstBps).replace(/\.00$/, ''), x.head, rupees(x.taxablePaise), rupees(x.taxPaise)]),
  ),
  ...r.utilisation.map((u) => ['utilisation', '', `${u.from}>${u.to}`, '', rupees(u.paise)]),
  ...(['netPayable', 'carryForward'] as const).flatMap((s) =>
    (['cgst', 'sgst', 'igst'] as const).map((h) => [s === 'netPayable' ? 'net_payable' : 'carry_forward', '', h, '', rupees(r[s][h])]),
  ),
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

  app.get('/api/reports/input-reversals', guard, async (req, reply) => {
    const { month, format } = gstQuery.parse(req.query);
    reply.header('cache-control', 'no-store');
    const rows = await app.db.transaction((tx) => inputReversals(tx, month), {
      isolationLevel: 'repeatable read', accessMode: 'read only',
    });
    if (format === 'csv') {
      // Project labels are user-entered text. Keep this protection local to the new
      // export so existing report CSV formatting and signed money stay unchanged.
      const projectCell = (name: string | null) => {
        const value = name ?? '';
        return /^[\t\r\n]|^\s*[=+\-@]/.test(value) ? "'" + value : value;
      };
      const movements = rows.map((r) => [
        month, r.sourceType, r.docNo, r.billId, projectCell(r.projectName), r.projectId ?? '',
        r.postingDate, r.reversalDate, r.postingEntryId, r.reversalEntryId,
        rupees(r.cgstPaise), rupees(r.sgstPaise), rupees(r.igstPaise),
      ]);
      return sendCsv(reply, `input-reversals-${month}.csv`, toCsv(CSV_HEADERS.inputReversals, movements));
    }
    return { month, inputReversals: rows };
  });
}
