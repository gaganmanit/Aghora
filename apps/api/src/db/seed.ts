import { hashPassword } from '../auth/password.js';
import { settingValue } from '../masters/settings.js';
import { eq } from 'drizzle-orm';
import type { Db, DbOrTx } from './client.js';
import { accounts, type AccountKind } from './schema/accounting.js';
import { users } from './schema/identity.js';
import { settings } from './schema/masters.js';
import { seedQaTemplates } from '../quality/starter-templates.js';
import { quoteTiers } from './schema/sales.js';
import { DEFAULT_PAYMENT_STAGES, DEFAULT_TIER_RATES_PAISE, DEFAULT_TIER_SPECS, QUOTE_TIERS, SPEC_KEYS, SPEC_LABEL, TIER_LABEL } from '@aghora/shared';

interface SeedAccount {
  code: string;
  name: string;
  parent: string | null;
  group?: boolean;
  controlPartyType?: string;
  requiresProject?: boolean;
  cashBank?: boolean;
}

/** Chart of accounts. Order matters: a parent is listed before its children. */
export const CHART_OF_ACCOUNTS: readonly SeedAccount[] = [
  { code: '1000', name: 'Assets', parent: null, group: true },
  { code: '1100', name: 'Current Assets', parent: '1000', group: true },
  { code: '1110', name: 'Cash in Hand', parent: '1100', cashBank: true },
  { code: '1120', name: 'Bank Accounts', parent: '1100', group: true },
  { code: '1130', name: 'Sundry Debtors', parent: '1100', controlPartyType: 'client' },
  {
    code: '1140',
    name: 'Advances to Suppliers & Contractors',
    parent: '1100',
    controlPartyType: 'vendor,contractor',
  },
  { code: '1150', name: 'Labour Advances', parent: '1100', controlPartyType: 'labour' },
  { code: '1160', name: 'Site Imprest', parent: '1100', cashBank: true },
  { code: '1170', name: 'GST Input CGST', parent: '1100' },
  { code: '1171', name: 'GST Input SGST', parent: '1100' },
  { code: '1172', name: 'GST Input IGST', parent: '1100' },
  { code: '1180', name: 'TDS Receivable', parent: '1100' },
  { code: '1190', name: 'Retention Receivable', parent: '1100' },
  /** Materials received at site and not yet consumed; per project (charged to 5100 on issue). */
  { code: '1195', name: 'Site Stock (Materials)', parent: '1100', requiresProject: true },
  /** Pass 10, 2.5: work earned and not yet billed at 31 March (percentage of completion; CA to confirm); per project. */
  { code: '1196', name: 'Unbilled work (work in progress)', parent: '1100', requiresProject: true },
  /** Output GST paid on client advances (CGST Act s.13); set off when the tax invoice is raised. */
  { code: '1450', name: 'GST on Advances (Pending Set-off)', parent: '1100' },
  { code: '1200', name: 'Fixed Assets', parent: '1000', group: true },
  { code: '1210', name: 'Plant & Machinery', parent: '1200' },
  { code: '1220', name: 'Tools & Equipment', parent: '1200' },
  /** JV land: refundable security deposits and adjustable land advances paid to landowners. */
  { code: '1400', name: 'JV Land Refundable Deposits', parent: '1100' },
  { code: '1410', name: 'JV Land Advances', parent: '1100' },

  { code: '2000', name: 'Liabilities', parent: null, group: true },
  { code: '2100', name: 'Current Liabilities', parent: '2000', group: true },
  { code: '2110', name: 'Sundry Creditors', parent: '2100', controlPartyType: 'vendor,contractor' },
  { code: '2120', name: 'Wages Payable', parent: '2100', controlPartyType: 'labour' },
  { code: '2130', name: 'GST Output CGST', parent: '2100' },
  { code: '2131', name: 'GST Output SGST', parent: '2100' },
  { code: '2132', name: 'GST Output IGST', parent: '2100' },
  { code: '2140', name: 'TDS Payable', parent: '2100' },
  { code: '2150', name: 'Retention Payable', parent: '2100' },
  { code: '2160', name: 'Client Advances', parent: '2100', controlPartyType: 'client' },
  /** GRN value at PO rates until the supplier's bill arrives (the bill debits it); per project. */
  { code: '2170', name: 'Goods Received Not Billed', parent: '2100', requiresProject: true },
  /** Pass 10, 2.5: billed ahead of the work earned at 31 March; per project. */
  { code: '2180', name: 'Billed ahead of work', parent: '2100', requiresProject: true },
  /** Pass 13, 2.8: stamp duty, registry fees and the like received for a buyer and paid out for them (0174); per buyer and project, never revenue. */
  { code: '2190', name: "Buyers' money for registry and stamp duty", parent: '2100', controlPartyType: 'client', requiresProject: true },
  /** Approved channel partner commission (net of TDS) until paid. */
  { code: '2400', name: 'Channel Partner Commission Payable', parent: '2100' },
  /** Pass 13, 1.2: site spends a supervisor paid from his own UPI, until the office repays them (0161; the rows are the sub-ledger). */
  { code: '2175', name: 'Site spends to repay to staff', parent: '2100' },

  { code: '3000', name: "Partners' Funds", parent: null, group: true },
  { code: '3100', name: "Partners' Capital", parent: '3000', group: true },
  { code: '3200', name: "Partners' Current", parent: '3000', group: true },
  /** Pass 8, 1.4: the year's profit after interest and remuneration, as the year-end journal shares it out. */
  { code: '3300', name: 'Profit transferred to partners', parent: '3000' },

  { code: '4000', name: 'Income', parent: null, group: true },
  { code: '4100', name: 'Construction Contract Revenue', parent: '4000', requiresProject: true },
  { code: '4200', name: 'Other Income', parent: '4000' },

  { code: '5000', name: 'Expenses', parent: null, group: true },
  { code: '5100', name: 'Materials', parent: '5000', requiresProject: true },
  { code: '5200', name: 'Direct Labour Wages', parent: '5000', requiresProject: true },
  { code: '5300', name: 'Sub-contractor Charges', parent: '5000', requiresProject: true },
  /** Material wastage, excess material and penalties recovered from contractors on RA bills (credit balance). */
  { code: '5310', name: 'Recoveries from Contractors', parent: '5000', requiresProject: true },
  { code: '5400', name: 'Machinery & Tool Hire', parent: '5000', requiresProject: true },
  { code: '5500', name: 'Site Expenses', parent: '5000', requiresProject: true },
  { code: '5600', name: 'Transport & Freight', parent: '5000', requiresProject: true },
  /** Material lost to wastage, breakage or spoilage at site (approved wastage logs). */
  { code: '5610', name: 'Material Wastage', parent: '5000', requiresProject: true },
  /** Shortages (Dr) and excesses (Cr) found by approved physical stock audits. */
  { code: '5620', name: 'Stock Audit Variance', parent: '5000', requiresProject: true },
  /** Tools below the capitalisation threshold, charged when taken from site stock into use. */
  { code: '5630', name: 'Small Tools Consumed', parent: '5000', requiresProject: true },
  /** Book value of capitalised assets written off (lost, stolen, scrapped). */
  { code: '5640', name: 'Loss on Assets Written Off', parent: '5000', requiresProject: true },
  /** Channel partner brokerage on bookings (outside stream C's 4300-4399 band: the range table gives C no expense codes). */
  { code: '5710', name: 'Brokerage & Commission', parent: '5000', requiresProject: true },
  { code: '5800', name: 'Office & Admin', parent: '5000' },
  { code: '5850', name: 'Bank Charges', parent: '5000' },
  { code: '5900', name: 'Round Off', parent: '5000' },
  { code: '5950', name: "Interest on Partners' Capital", parent: '5000' },
  { code: '5960', name: "Partners' Remuneration", parent: '5000' },
  /** Pass 10, 1.7: the year's depreciation, credited straight to each asset ledger (written-down value). */
  { code: '5970', name: 'Depreciation', parent: '5000' },
];

const KIND_BY_FIRST_DIGIT: Record<string, AccountKind> = {
  '1': 'asset',
  '2': 'liability',
  '3': 'equity',
  '4': 'income',
  '5': 'expense',
};

export const DEFAULT_SETTINGS: Readonly<Record<string, unknown>> = {
  'company.name': 'Aghora Buildcon',
  'company.address': '',
  'company.state_code': '23',
  'company.gstin': null,
  'gst.rates': [0, 100, 150, 500, 1200, 1800, 2800, 4000],
  'approval.owner_self_approve': true,
  'labour.hours_per_day': 8,
  'labour.ot_multiplier': 1,
  /** TDS rate (bps) per section, applied to a purchase bill's taxable value. 194J and 194I: CA to confirm. */
  'tds.sections': { '194C-IND': 100, '194C-OTH': 200, '194J-PROF': 1000, '194J-TECH': 200, '194I-PM': 200, '194I-LB': 1000 },
  /** POs above ₹1,00,000 need the owner's approval; a manager approves the rest. */
  'po.owner_approval_threshold_paise': 10_000_000,
  // Pass 12, 4.5: the 194C limits warn on RA bills; null until the CA confirms (CA to confirm: section 393 mapping).
  'tds.194c_single_limit_paise': null,
  'tds.194c_year_limit_paise': null,
  'grn.over_receipt_tolerance_pct': 5,
  'match.tolerance_pct': 1,
  'stock_audit.tolerance_pct': 2,
  /** Tools of ₹5,000 or more per piece are capitalised; machinery always is. */
  'assets.capitalisation_threshold_paise': 5_000_00,
  'assets.verification_interval_days': 90,
  'dlp.default_months': 12,
  'dlp.ticket_sla_days': 7,
  'warranty.alert_days': 60,
  /** Turnkey construction (works contract) at 18%; CA to confirm. */
  'sales.gst_bps': 1800,
  /** Residential units in our developments; CA to confirm the rate and the land abatement. */
  'sales.unit_gst_bps': 500,
  'sales.land_extra_gst_bps': 1800,
  'sales.quote_validity_days': 30,
  /** Managers approve quotations discounted up to 3% off the rate card; deeper discounts go to the owner. */
  'sales.manager_discount_limit_bps': 300,
  'sales.payment_stages': DEFAULT_PAYMENT_STAGES,
  /** Channel partner commission: 1% of the agreement value. */
  'sales.commission_bps': 100,
  /** TDS under section 194H on commission; CA to confirm the rate. */
  'sales.commission_tds_bps': 200,
  /** A partner's own commission rate above 3% needs the owner. */
  'sales.max_commission_bps': 300,
  'sales.hold_days': 15,
  'jv.expiry_alert_days': 60,
  'dashboard.default_design': 'classic',
  'escalation.interval_minutes': 15,
  /** Pass 8, 1.4: interest on partners' capital (bps a year) as the deed allows; null: the deed allows none. CA to confirm. */
  'partners.interest_bps': null,
  // Pass 8, Group 4: minimum daily wage per skill as notified by MP (owner enters; CA or labour office to confirm).
  'labour.min_daily_wage': { asFrom: null, unskilled: null, semi_skilled: null, skilled: null, highly_skilled: null },
  // Pass 8, 4.6: the first month whose returns are tracked (null: the month of the first posted entry).
  'compliance.start_period': null,
  'budget.split_bps': null,
  // Pass 9, 1.2: cash limits (sections 40A(3) and 269ST of the 1961 Act; CA to confirm the 2025 Act sections).
  'cash.payment_day_limit_paise': 1_000_000,
  'cash.receipt_limit_paise': 20_000_000,
  // Pass 9, 2.4: our bank account for clients' payments, printed on demands (null until the owner enters it).
  'company.client_bank': null,
  // Pass 9, 4.4: the office WhatsApp number on the client's handover pack (null until the owner enters it).
  'company.office_whatsapp': null,
  // Pass 9, 4.5: GST filing monthly or quarterly (QRMP), and the quarterly days from the CA (none built in).
  'gst.filing_frequency': 'monthly',
  'gst.qrmp_days': { gstr1: null, gstr3b: null },
  'dashboard.role_defaults': {},
  // Pass 10, 1.3: the portal's GST credit when the books start (null: the chain starts at zero with the first GST document).
  'gst.itc_opening': null,
  // Pass 10, 4.2: a development unit's defect repair months (RERA Act section 14(3)) and ticket target.
  'dlp.development_months': 60,
  'dlp.development_ticket_days': 30,
  // Pass 10, 4.7: the year's advance tax estimate from the CA ({ fy: '26-27', paise }), typed by the owner.
  'tax.advance_tax_estimate': null,
  // Pass 11, 1.3: the firm's PAN (checked against company.gstin) and TAN, quoted on TDS statements (null until the owner enters them).
  'company.pan': null,
  'company.tan': null,
  // Pass 11, 3.6: the headcount on a day that prompts "ask your labour consultant about registration".
  'labour.headcount_watch': 10,
  // Pass 11, 4.8: the day of the last restore drill, typed by the owner (null until one is done).
  'backup.restore_drill_on': null,
  // Pass 11, 4.10: tax dates are watched from the registration month when it is earlier than the upgrade.
  'company.gst_registered_on': null,
  'company.tan_allotted_on': null,
  // Pass 11, 4.13: Getting started steps the owner marked not needed, each with who, when and why.
  'setup.not_needed': {},
  // Pass 13, 1.2: a supervisor may record a site spend paid from his own UPI (the office repays it).
  'site.own_upi_allowed': true,
  // Pass 13, 1.5: empty until the engineer fills them (the app takes nothing from IS 456 itself).
  'quality.curing_days': { opc: null, ppc: null, psc: null, other: null },
  'quality.props_out_days': { slab: null, beam: null, column: null, other: null },
  // Pass 13, 2.6: the Google review link in the thank-you after a job (none until the owner enters it).
  'company.google_review_url': null,
};

export interface SeedOptions {
  ownerPhone?: string;
  ownerPassword?: string;
  /** Where to report a system account put on another code because its own was taken. */
  log?: { warn(msg: string): void };
}

/** A system account the seed could not put on its canonical code. */
export interface RelocatedAccount {
  systemKey: string;
  code: string;
  takenBy: { code: string; name: string };
}

type AccountValues = {
  name: string;
  kind: AccountKind;
  parentId: string | null;
  isGroup: boolean;
  controlPartyType: string | null;
  requiresProject: boolean;
  isCashBank: boolean;
};

/** Same ledger in all but letter case and spacing of its name. */
function sameDefinition(row: typeof accounts.$inferSelect, v: AccountValues): boolean {
  const norm = (x: string) => x.trim().replace(/\s+/g, ' ').toLowerCase();
  return (
    norm(row.name) === norm(v.name) &&
    row.kind === v.kind &&
    row.parentId === v.parentId &&
    row.isGroup === v.isGroup &&
    (row.controlPartyType ?? null) === v.controlPartyType &&
    row.requiresProject === v.requiresProject &&
    row.isCashBank === v.isCashBank &&
    row.partyId === null
  );
}

/**
 * The first free code after `code` with the same first digit (so the kind and any code-range
 * report still place it), searching up to x999 and then from x001.
 */
function nextFreeCode(code: string, taken: ReadonlySet<string>): string {
  const n = Number(code);
  const base = Math.floor(n / 1000) * 1000;
  for (let c = n + 1; c <= base + 999; c++) if (!taken.has(String(c))) return String(c);
  for (let c = base + 1; c < n; c++) if (!taken.has(String(c))) return String(c);
  throw new Error(`No free account code left in ${base}-${base + 999} for system account ${code}`);
}

/**
 * The chart of accounts. A system account is found by its `system_key` (the canonical code
 * from CHART_OF_ACCOUNTS) and only that row is ever updated. A ledger that someone else
 * created is never renamed or retyped: if a system account's canonical code is free it is
 * inserted there; if the ledger on that code is identical to the seed's definition it is
 * adopted as the system account; otherwise the system account goes on the next free code
 * and a warning names both.
 */
export async function seedChartOfAccounts(tx: DbOrTx, log?: { warn(msg: string): void }): Promise<RelocatedAccount[]> {
  const relocated: RelocatedAccount[] = [];
  const existing = await tx.select().from(accounts);
  const bySystemKey = new Map(existing.filter((r) => r.systemKey).map((r) => [r.systemKey!, r]));
  const byCode = new Map(existing.map((r) => [r.code, r]));
  const takenCodes = new Set(existing.map((r) => r.code));
  const idByKey = new Map<string, string>();

  for (const a of CHART_OF_ACCOUNTS) {
    const kind = KIND_BY_FIRST_DIGIT[a.code[0]!];
    if (!kind) throw new Error(`No account kind for code ${a.code}`);
    const parentId = a.parent ? idByKey.get(a.parent) : null;
    if (parentId === undefined) throw new Error(`Parent ${a.parent} of ${a.code} not seeded yet`);
    const values: AccountValues = {
      name: a.name,
      kind,
      parentId,
      isGroup: a.group ?? false,
      controlPartyType: a.controlPartyType ?? null,
      requiresProject: a.requiresProject ?? false,
      isCashBank: a.cashBank ?? false,
    };

    const own = bySystemKey.get(a.code);
    if (own) {
      // The seed's own account: keep its definition current, never its code.
      await tx.update(accounts).set(values).where(eq(accounts.id, own.id));
      idByKey.set(a.code, own.id);
      continue;
    }

    const onCode = byCode.get(a.code);
    if (onCode && onCode.systemKey === null && sameDefinition(onCode, values)) {
      await tx.update(accounts).set({ systemKey: a.code }).where(eq(accounts.id, onCode.id));
      idByKey.set(a.code, onCode.id);
      continue;
    }

    const code = onCode ? nextFreeCode(a.code, takenCodes) : a.code;
    const [row] = await tx
      .insert(accounts)
      .values({ code, systemKey: a.code, ...values })
      .returning({ id: accounts.id });
    takenCodes.add(code);
    idByKey.set(a.code, row!.id);
    if (onCode) {
      relocated.push({ systemKey: a.code, code, takenBy: { code: onCode.code, name: onCode.name } });
      log?.warn(
        `Chart of accounts: code ${a.code} is already used by the ledger "${onCode.name}", which is left as it is. ` +
          `The system account "${a.name}" was created on code ${code} instead.`,
      );
    }
  }
  return relocated;
}

/**
 * Idempotent; safe on every API start. Seeds the chart of accounts (see seedChartOfAccounts:
 * only the seed's own accounts are updated, other ledgers are never touched), inserts
 * settings that are missing (existing values are kept), adds the starter QA checklists whose
 * codes are missing (edited ones are kept), and creates the first owner
 * only if there are no users and a phone + password were given (options, else env
 * SEED_OWNER_PHONE / SEED_OWNER_PASSWORD).
 */
export async function seed(db: Db, opts: SeedOptions = {}): Promise<{ ownerCreated: boolean }> {
  const ownerPhone = opts.ownerPhone ?? process.env.SEED_OWNER_PHONE;
  const ownerPassword = opts.ownerPassword ?? process.env.SEED_OWNER_PASSWORD;
  if (Boolean(ownerPhone) !== Boolean(ownerPassword)) {
    throw new Error('Seed owner needs both SEED_OWNER_PHONE and SEED_OWNER_PASSWORD');
  }
  // Hash outside the transaction (argon2 is deliberately slow), and only when an owner
  // will actually be created; the no-users check is repeated inside the transaction.
  const noUsersYet = (await db.select({ id: users.id }).from(users).limit(1)).length === 0;
  const passwordHash = ownerPassword && noUsersYet ? await hashPassword(ownerPassword) : null;

  return db.transaction(async (tx) => {
    await seedChartOfAccounts(tx, opts.log);

    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
      await tx
        .insert(settings)
        .values({ key, value: settingValue(value) })
        .onConflictDoNothing({ target: settings.key });
    }

    await seedQaTemplates(tx);
    // The tier rate card starts from the printed client rates; edits on the rate card are kept.
    for (const tier of QUOTE_TIERS) {
      await tx
        .insert(quoteTiers)
        .values({
          tier,
          label: TIER_LABEL[tier],
          ratePaise: DEFAULT_TIER_RATES_PAISE[tier],
          specs: SPEC_KEYS.map((k) => ({ label: SPEC_LABEL[k], value: DEFAULT_TIER_SPECS[tier][k] })),
        })
        .onConflictDoNothing({ target: quoteTiers.tier });
    }

    if (!ownerPhone || !passwordHash) return { ownerCreated: false };
    const [anyUser] = await tx.select({ id: users.id }).from(users).limit(1);
    if (anyUser) return { ownerCreated: false };
    await tx.insert(users).values({ name: 'Owner', phone: ownerPhone, passwordHash, role: 'owner' });
    return { ownerCreated: true };
  });
}
