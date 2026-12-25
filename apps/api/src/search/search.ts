import { can, type Role } from '@aghora/shared';
import { and, desc, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { projectIdsOf } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { purchaseBills, salesInvoices } from '../db/schema/bills.js';
import { parties, projects } from '../db/schema/masters.js';
import { bookings, leads, quotations } from '../db/schema/sales.js';
import { vouchers } from '../db/schema/vouchers.js';

/**
 * Pass 11, 4.11 (research AN2, U2): one search box. Up to five records of each kind, newest first,
 * with no amounts. A phone matches on its last ten digits; a name or document number by ILIKE.
 * Each kind is searched only when the role may open it.
 */
export type SearchKind = 'lead' | 'quotation' | 'booking' | 'party' | 'purchase_bill' | 'sales_invoice' | 'voucher' | 'project';
export interface SearchResult {
  kind: SearchKind;
  id: string;
  title: string;
  subtitle: string | null;
  link: string;
}

export const SEARCH_LIMIT = 5;
const MIN_LENGTH = 2;

/** The typed words as an ILIKE pattern, with the wildcards in them taken literally. */
const pattern = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
/** A phone column's digits, so "+91 98765-43210" and "9876543210" match. */
const digitsOf = (col: PgColumn | SQL) => sql`regexp_replace(coalesce(${col}, ''), '[^0-9]', '', 'g')`;

const PARTY_WORD: Record<string, string> = { client: 'Client', vendor: 'Vendor', contractor: 'Contractor', labour: 'Labour', partner: 'Partner' };
const VOUCHER_WORD: Record<string, string> = { payment: 'Payment', receipt: 'Receipt', contra: 'Contra', journal: 'Journal' };
const partyLink = (type: string, id: string) => (type === 'vendor' ? `/vendors/${id}` : type === 'contractor' ? `/contractors/${id}` : '/masters');

/** Review M-13: a narration with every number (an amount, with ₹ or Rs.) cut to "…". */
export const withoutNumbers = (text: string): string => text.replace(/(?:₹|\bRs\.?|\bINR)?\s*\d[\d,]*(?:\.\d+)?/gi, ' …').replace(/\s+/g, ' ').replace(/^ /, '');

export async function search(db: DbOrTx, user: { id: string; role: Role }, raw: string): Promise<SearchResult[]> {
  const q = raw.trim().slice(0, 100);
  if (q.length < MIN_LENGTH) return [];
  const like = pattern(q);
  const digits = q.replace(/\D/g, '');
  // A phone: six digits or more, matched on the last ten (so +91 and a leading 0 do not matter).
  const phone = digits.length >= 6 ? `%${digits.slice(-10)}` : null;
  const phoneMatch = (col: PgColumn) => (phone ? sql`${digitsOf(col)} like ${phone}` : undefined);
  const r = user.role;
  const office = r === 'owner' || r === 'manager' || r === 'accountant';
  const out: SearchResult[] = [];

  if (can(r, 'crm.manage')) {
    const rows = await db
      .select({ id: leads.id, leadNo: leads.leadNo, name: leads.name, stage: leads.stage })
      .from(leads)
      .where(or(ilike(leads.name, like), ilike(leads.leadNo, like), phoneMatch(leads.phone)))
      .orderBy(desc(leads.createdAt))
      .limit(SEARCH_LIMIT);
    out.push(...rows.map((l) => ({ kind: 'lead' as const, id: l.id, title: l.name, subtitle: `Lead ${l.leadNo} · ${l.stage.replace(/_/g, ' ')}`, link: `/leads/${l.id}` })));
  }
  if (can(r, 'quotes.create')) {
    const rows = await db
      .select({ id: quotations.id, docNo: quotations.docNo, version: quotations.version, status: quotations.status, client: leads.name })
      .from(quotations)
      .innerJoin(leads, eq(leads.id, quotations.leadId))
      .where(or(ilike(quotations.docNo, like), ilike(leads.name, like), phoneMatch(leads.phone)))
      .orderBy(desc(quotations.createdAt))
      .limit(SEARCH_LIMIT);
    out.push(...rows.map((x) => ({ kind: 'quotation' as const, id: x.id, title: x.docNo ? `${x.docNo}${x.version > 1 ? ` (version ${x.version})` : ''}` : 'Draft quotation', subtitle: `Quotation for ${x.client}`, link: `/quotations/${x.id}` })));
  }
  if (can(r, 'bookings.manage')) {
    const rows = await db
      .select({ id: bookings.id, bookingNo: bookings.bookingNo, client: parties.name, project: projects.code })
      .from(bookings)
      .innerJoin(parties, eq(parties.id, bookings.clientPartyId))
      .innerJoin(projects, eq(projects.id, bookings.projectId))
      .where(or(ilike(bookings.bookingNo, like), ilike(parties.name, like), phoneMatch(parties.phone)))
      .orderBy(desc(bookings.createdAt))
      .limit(SEARCH_LIMIT);
    out.push(...rows.map((b) => ({ kind: 'booking' as const, id: b.id, title: b.bookingNo, subtitle: `Booking · ${b.client} · ${b.project}`, link: `/bookings/${b.id}` })));
  }
  if (can(r, 'masters.write')) {
    const rows = await db
      .select({ id: parties.id, name: parties.name, type: parties.type, tradeName: parties.tradeName })
      .from(parties)
      .where(or(ilike(parties.name, like), ilike(parties.tradeName, like), ilike(parties.gstin, like), phoneMatch(parties.phone)))
      .orderBy(desc(parties.createdAt))
      .limit(SEARCH_LIMIT);
    out.push(...rows.map((p) => ({ kind: 'party' as const, id: p.id, title: p.name, subtitle: [PARTY_WORD[p.type] ?? p.type, p.tradeName].filter(Boolean).join(' · '), link: partyLink(p.type, p.id) })));
  }
  if (can(r, 'bills.create') || can(r, 'reports.view')) {
    const bills = await db
      .select({ id: purchaseBills.id, billNo: purchaseBills.billNo, docNo: purchaseBills.docNo, vendor: parties.name, billDate: purchaseBills.billDate })
      .from(purchaseBills)
      .innerJoin(parties, eq(parties.id, purchaseBills.partyId))
      .where(or(ilike(purchaseBills.billNo, like), ilike(purchaseBills.docNo, like), ilike(parties.name, like)))
      .orderBy(desc(purchaseBills.createdAt))
      .limit(SEARCH_LIMIT);
    out.push(...bills.map((b) => ({ kind: 'purchase_bill' as const, id: b.id, title: `Bill ${b.billNo}`, subtitle: [b.vendor, b.docNo, b.billDate].filter(Boolean).join(' · '), link: `/bills/${b.id}` })));
    const invoices = await db
      .select({ id: salesInvoices.id, docNo: salesInvoices.docNo, client: parties.name, invoiceDate: salesInvoices.invoiceDate })
      .from(salesInvoices)
      .innerJoin(parties, eq(parties.id, salesInvoices.partyId))
      .where(or(ilike(salesInvoices.docNo, like), ilike(parties.name, like), ilike(salesInvoices.recipientName, like)))
      .orderBy(desc(salesInvoices.createdAt))
      .limit(SEARCH_LIMIT);
    out.push(...invoices.map((i) => ({ kind: 'sales_invoice' as const, id: i.id, title: i.docNo ?? 'Draft invoice', subtitle: `Invoice · ${i.client} · ${i.invoiceDate}`, link: `/invoices/${i.id}` })));
  }
  if (can(r, 'vouchers.create') || can(r, 'reports.view')) {
    const rows = await db
      .select({ id: vouchers.id, docNo: vouchers.docNo, type: vouchers.type, narration: vouchers.narration, date: vouchers.date })
      .from(vouchers)
      .where(or(ilike(vouchers.docNo, like), ilike(vouchers.narration, like), ilike(vouchers.instrumentRef, like)))
      .orderBy(desc(vouchers.createdAt))
      .limit(SEARCH_LIMIT);
    // Review M-13: narrations are free text and often carry amounts. Numbers are cut out, and a role
    // that cannot open vouchers (the manager reads reports) sees no narration at all.
    const narrate = can(r, 'vouchers.create');
    out.push(...rows.map((v) => ({
      kind: 'voucher' as const,
      id: v.id,
      title: v.docNo ?? `Draft ${VOUCHER_WORD[v.type]?.toLowerCase() ?? 'voucher'}`,
      subtitle: [VOUCHER_WORD[v.type] ?? v.type, v.date, narrate ? withoutNumbers(v.narration).slice(0, 60) : ''].filter(Boolean).join(' · '),
      link: `/vouchers/${v.id}`,
    })));
  }
  // Projects: every project for the office, and a supervisor's own.
  const own = office ? null : await projectIdsOf(db, user.id);
  if (office || (own && own.length > 0)) {
    const rows = await db
      .select({ id: projects.id, code: projects.code, name: projects.name, status: projects.status })
      .from(projects)
      .where(and(or(ilike(projects.code, like), ilike(projects.name, like)), own ? inArray(projects.id, own) : undefined))
      .orderBy(desc(projects.createdAt))
      .limit(SEARCH_LIMIT);
    out.push(...rows.map((p) => ({ kind: 'project' as const, id: p.id, title: `${p.code} ${p.name}`, subtitle: `Project · ${p.status}`, link: `/projects/${p.id}/setup` })));
  }
  return out;
}
