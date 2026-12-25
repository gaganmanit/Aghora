import type { DocStatus, OpeningSection, Role } from '@aghora/shared';

/** One row of a section as the API keeps it (GET /api/opening-balances/current). */
export interface OpeningRow {
  id: string;
  lineNo: number;
  accountId: string | null;
  partyId: string | null;
  projectId: string | null;
  debitPaise: number;
  creditPaise: number;
  docNo: string | null;
  docDate: string | null;
  ref: Record<string, unknown>;
  note: string | null;
}

/** One row as a section's editor holds it before saving (the PUT body's row). */
export interface RowDraft {
  accountId?: string | null;
  partyId?: string | null;
  projectId?: string | null;
  debitPaise?: number;
  creditPaise?: number;
  docNo?: string | null;
  docDate?: string | null;
  ref?: Record<string, unknown>;
  note?: string | null;
}

export interface SectionTotals {
  rows: OpeningRow[];
  debitPaise: number;
  creditPaise: number;
}

export interface Opening {
  id: string;
  docNo: string | null;
  asOf: string;
  status: DocStatus;
  note: string | null;
  journalEntryId: string | null;
  createdBy: string;
  createdByRole: Role | null;
  createdByName: string | null;
  updatedAt: string;
  postedAt: string | null;
  bySection: Partial<Record<OpeningSection, SectionTotals>>;
  debitPaise: number;
  creditPaise: number;
  differencePaise: number;
}

export interface OpeningCurrent {
  opening: Opening | null;
  sections: OpeningSection[];
}

export const OPENING_KEY = ['opening-balances', 'current'] as const;

/** What every section's screen is given. */
export interface SectionProps {
  opening: Opening;
  rows: OpeningRow[];
  /** The maker may edit while the opening is a draft. */
  editable: boolean;
}

/** A saved row as the editor's draft. */
export const draftOf = (r: OpeningRow): RowDraft => ({
  accountId: r.accountId,
  partyId: r.partyId,
  projectId: r.projectId,
  debitPaise: r.debitPaise,
  creditPaise: r.creditPaise,
  docNo: r.docNo,
  docDate: r.docDate,
  ref: r.ref,
  note: r.note,
});
