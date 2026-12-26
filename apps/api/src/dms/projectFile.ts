import { and, asc, desc, eq, isNull, ne } from 'drizzle-orm';
import { can, HANDOVER_PAPER_KINDS, HANDOVER_PAPER_LABEL } from '@aghora/shared';
import type { AuthUser } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { handovers, warranties } from '../db/schema/quality.js';
import { bookingFinalAccounts, bookings, signedAgreementWithdrawals, signedConstructionAgreements } from '../db/schema/sales.js';
import { papersOf } from '../quality/handovers.js';
import { canView } from './routes.js';

/**
 * Pass 10, 4.8 (research D2): every record of a finished house in one list, each Filed (with a link)
 * or Missing. Built only from what the user may already open: an entry they may not open is left
 * out. A list with links, no zip file (the research's limitation).
 */
export interface ProjectFileEntry {
  key: string;
  label: string;
  state: 'filed' | 'missing';
  link: string | null;
  count?: number;
}

const docLink = (id: string) => `/documents?doc=${id}`;

export async function projectFile(db: DbOrTx, projectId: string, user: AuthUser): Promise<ProjectFileEntry[]> {
  const out: ProjectFileEntry[] = [];

  // Bookings: the signed agreement and the client's final account (sales: the office only).
  if (can(user.role, 'bookings.manage')) {
    const live = await db
      .select({ id: bookings.id, bookingNo: bookings.bookingNo })
      .from(bookings)
      .where(and(eq(bookings.projectId, projectId), ne(bookings.stage, 'cancelled')))
      .orderBy(asc(bookings.bookingNo));
    for (const b of live) {
      const [copy] = await db
        .select({ id: signedConstructionAgreements.id })
        .from(signedConstructionAgreements)
        .leftJoin(signedAgreementWithdrawals, eq(signedAgreementWithdrawals.signedAgreementId, signedConstructionAgreements.id))
        .where(and(eq(signedConstructionAgreements.bookingId, b.id), isNull(signedAgreementWithdrawals.signedAgreementId)));
      out.push({ key: `booking:${b.id}:agreement`, label: `Signed agreement ${b.bookingNo}`, state: copy ? 'filed' : 'missing', link: `/bookings/${b.id}` });
      const [fa] = await db
        .select({ status: bookingFinalAccounts.status, signedDocumentId: bookingFinalAccounts.signedDocumentId, allowedRoles: dmsDocuments.allowedRoles, projectId: dmsDocuments.projectId })
        .from(bookingFinalAccounts)
        .leftJoin(dmsDocuments, eq(dmsDocuments.id, bookingFinalAccounts.signedDocumentId))
        .where(eq(bookingFinalAccounts.bookingId, b.id));
      const signed = fa?.status === 'signed' && fa.signedDocumentId && fa.allowedRoles;
      if (signed && !canView(user, { allowedRoles: fa.allowedRoles!, projectId: fa.projectId })) continue;
      out.push({
        key: `booking:${b.id}:final_account`,
        label: `Final account signed ${b.bookingNo}`,
        state: signed ? 'filed' : 'missing',
        link: signed ? docLink(fa.signedDocumentId!) : `/bookings/${b.id}`,
      });
    }
  }

  // Handovers: the signed certificate and the test records (4.3).
  const hs = await db
    .select({ id: handovers.id, unit: handovers.unit, signedCertificateDocumentId: handovers.signedCertificateDocumentId, testRecordsDocumentId: handovers.testRecordsDocumentId })
    .from(handovers)
    .where(and(eq(handovers.projectId, projectId), ne(handovers.status, 'cancelled')))
    .orderBy(asc(handovers.unit), desc(handovers.createdAt));
  for (const h of hs) {
    const papers = await papersOf(db, h, user);
    for (const kind of HANDOVER_PAPER_KINDS) {
      const paper = kind === 'signed_certificate' ? papers.signedCertificate : papers.testRecords;
      if (paper && !paper.documentId) continue; // filed, but not for this user
      out.push({
        key: `handover:${h.id}:${kind}`,
        label: `${HANDOVER_PAPER_LABEL[kind]} ${h.unit}`,
        state: paper ? 'filed' : 'missing',
        link: paper ? docLink(paper.documentId!) : `/handover/${h.id}`,
      });
    }
  }

  // Warranties on the project.
  const ws = await db.select({ id: warranties.id }).from(warranties).where(and(eq(warranties.projectId, projectId), eq(warranties.active, true)));
  out.push({ key: 'warranties', label: 'Warranties', state: ws.length > 0 ? 'filed' : 'missing', link: '/handover/warranties', count: ws.length });

  // Live documents on the project, by folder, only those the user may open.
  const docs = (
    await db
      .select({ id: dmsDocuments.id, folder: dmsDocuments.folder, tags: dmsDocuments.tags, allowedRoles: dmsDocuments.allowedRoles, projectId: dmsDocuments.projectId })
      .from(dmsDocuments)
      .where(and(eq(dmsDocuments.projectId, projectId), isNull(dmsDocuments.archivedAt)))
      .orderBy(desc(dmsDocuments.createdAt))
  ).filter((d) => canView(user, d));
  const folderEntry = (key: string, label: string, match: (d: (typeof docs)[number]) => boolean) => {
    const found = docs.filter(match);
    out.push({ key, label, state: found.length > 0 ? 'filed' : 'missing', link: found[0] ? docLink(found[0].id) : null, count: found.length });
  };
  folderEntry('drawings', 'Drawings', (d) => d.folder === 'Drawings');
  folderEntry('approvals', 'Approvals & NOC', (d) => d.folder === 'Approvals & NOC');
  folderEntry('completion', 'Completion or occupancy papers', (d) => d.folder === 'Handover' && d.tags.includes('completion'));
  return out;
}
