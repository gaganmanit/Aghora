import { eq } from 'drizzle-orm';
import { ERROR_MESSAGES } from '@aghora/shared';
import type { DbOrTx } from '../db/client.js';
import { projects } from '../db/schema/masters.js';
import { bookings, quotations } from '../db/schema/sales.js';
import { DomainError } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { getAgreement } from '../sales/agreements.js';
import { signedAgreementDetails } from '../sales/signedAgreement.js';
import { bookingOfHandover } from './handovers.js';

export type DlpSource = 'agreement' | 'development' | 'setting' | 'quotation';

export interface DlpDefault {
  months: number;
  source: DlpSource;
  /** The agreement's number (or the booking's, when the agreement has none); for a works job, the quotation's. */
  agreementNo: string | null;
  /** The fewest months allowed with no override (a development unit), else null. */
  minimum: number | null;
}

const MONTHS_IN_AGREEMENT = /For (\d+) months after handover/i;

async function settingMonths(db: DbOrTx, key: string, fallback: number): Promise<number> {
  const v = await getSetting<number | null>(db, key).catch(() => null);
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : fallback;
}

/** The months the signed agreement of a booking promises, or null without a signed revision. */
async function agreementMonths(db: DbOrTx, bookingId: string): Promise<{ months: number; agreementNo: string } | null> {
  const [b] = await db.select({ bookingNo: bookings.bookingNo, quotationId: bookings.quotationId }).from(bookings).where(eq(bookings.id, bookingId));
  if (!b?.quotationId) return null;
  const { signedAgreement, agreementRevision } = await signedAgreementDetails(db, bookingId, b.quotationId);
  if (!signedAgreement || !agreementRevision) return null;
  const { draft } = await getAgreement(db, b.quotationId, agreementRevision);
  const segment = draft?.segments.find((s) => /defects and warranties/i.test(s.title));
  const match = segment ? MONTHS_IN_AGREEMENT.exec(segment.text) : null;
  if (!match) return null;
  return { months: Number(match[1]), agreementNo: draft?.details.number?.trim() || b.bookingNo };
}

/**
 * Pass 10, 4.1 (research Q2) and 4.2 (research J2): the defect repair months a handover starts
 * with. A development unit gets the setting `dlp.development_months` (60) as a floor (RERA Act
 * section 14(3); CA or lawyer to confirm which units it covers). A booking with a signed agreement
 * gets the months in its "Defects and warranties" clause. Otherwise the setting `dlp.default_months`.
 */
/**
 * Pass 12, 3.11: the defect repair months a works booking's quotation offers (null: not a works
 * booking). A works quotation made before Pass 12 has none recorded and reads as 0.
 */
export async function worksQuotationMonths(db: DbOrTx, bookingId: string): Promise<{ months: number; quoteNo: string | null } | null> {
  const [q] = await db
    .select({ kind: quotations.kind, defectMonths: quotations.defectMonths, docNo: quotations.docNo, version: quotations.version })
    .from(bookings)
    .innerJoin(quotations, eq(quotations.id, bookings.quotationId))
    .where(eq(bookings.id, bookingId));
  if (q?.kind !== 'works') return null;
  return { months: q.defectMonths ?? 0, quoteNo: q.docNo ? `${q.docNo} v${q.version}` : null };
}

export async function handoverDlpDefault(
  db: DbOrTx,
  h: { projectId: string; unit: string; bookingId?: string | null; noBookingReason?: string | null },
): Promise<DlpDefault> {
  // Pass 12, 3.11: a works job's note takes the months its quotation offers.
  if (h.bookingId) {
    const quoted = await worksQuotationMonths(db, h.bookingId);
    if (quoted) return { months: quoted.months, source: 'quotation', agreementNo: quoted.quoteNo, minimum: null };
  }
  const [project] = await db.select({ type: projects.type }).from(projects).where(eq(projects.id, h.projectId));
  if (project?.type === 'development') {
    const months = await settingMonths(db, 'dlp.development_months', 60);
    return { months, source: 'development', agreementNo: null, minimum: months };
  }
  const { id } = await bookingOfHandover(db, { projectId: h.projectId, unit: h.unit, bookingId: h.bookingId ?? null, noBookingReason: h.noBookingReason ?? null });
  const agreed = id ? await agreementMonths(db, id) : null;
  if (agreed) return { ...agreed, source: 'agreement', minimum: null };
  return { months: await settingMonths(db, 'dlp.default_months', 12), source: 'setting', agreementNo: null, minimum: null };
}

/**
 * The defect repair months a handover saves, checked against its default: fewer than the signed
 * agreement needs a reason of 5 to 300 characters (422 DLP_SHORTER_REASON); fewer than a
 * development unit's minimum is refused (422 DLP_DEVELOPMENT_MIN). A longer period is free.
 */
export function checkDlpMonths(d: DlpDefault, months: number, reason: string | null | undefined): { dlpSource: DlpSource; dlpReason: string | null; dlpAgreementNo: string | null } {
  if (d.minimum !== null && months < d.minimum) throw new DomainError('DLP_DEVELOPMENT_MIN', 422, ERROR_MESSAGES.DLP_DEVELOPMENT_MIN(d.minimum));
  // Pass 12, 3.11: fewer months than the works quotation offered need a reason too.
  const shorter = (d.source === 'agreement' || d.source === 'quotation') && months < d.months;
  const why = reason?.trim() ?? '';
  if (shorter && (why.length < 5 || why.length > 300)) {
    throw new DomainError('DLP_SHORTER_REASON', 422, d.source === 'quotation' ? ERROR_MESSAGES.DLP_SHORTER_THAN_QUOTED(d.months, d.agreementNo ?? '') : ERROR_MESSAGES.DLP_SHORTER_REASON(d.months, d.agreementNo ?? ''));
  }
  return { dlpSource: d.source, dlpReason: shorter ? why : null, dlpAgreementNo: d.agreementNo };
}
