import type { DmsCategory, Role } from '@aghora/shared';

export interface DmsDoc {
  id: string;
  title: string;
  category: DmsCategory;
  projectId: string | null;
  projectCode: string | null;
  projectName: string | null;
  partyId: string | null;
  partyName: string | null;
  folder: string | null;
  description: string | null;
  tags: string[];
  expiryDate: string | null;
  allowedRoles: Role[];
  currentVersion: number;
  archivedAt: string | null;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  fileId: string | null;
  mime: string | null;
  size: number | null;
  filename: string | null;
  daysToExpiry: number | null;
  canEdit: boolean;
  /** Pass 8, 4.5: new versions are announced to the project's site supervisors and managers. */
  sendToSite?: boolean;
}

/** Pass 8, 4.5: who has pressed Seen on site for the current version. */
export interface DmsSiteStatus {
  sendToSite: boolean;
  seenBy: Array<{ name: string; at: string }>;
  /** Site supervisors who have not seen a version more than 24 hours old. */
  notSeenSince24h: string[];
  seenByMe: boolean;
}

export interface DmsVersion {
  id: string;
  version: number;
  filename: string;
  mime: string;
  size: number;
  note: string | null;
  uploadedBy: string;
  uploadedByName: string;
  at: string;
}

export interface DmsTree {
  total: number;
  expiringSoon: number;
  expired: number;
  tags: string[];
  categories: Array<{
    category: DmsCategory;
    label: string;
    count: number;
    entities: Array<{ id: string; name: string; code: string | null; count: number; folders: Array<{ name: string; count: number }> }>;
    folders: Array<{ name: string; count: number }>;
  }>;
}

export const DMS_KEY = ['dms'] as const;

/** Where the list is looking: a category, optionally one project or party, optionally a sub-folder. */
export interface Place {
  category?: DmsCategory;
  entityId?: string;
  folder?: string;
}

export const fileSize = (n: number | null) => (n === null ? '' : n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
