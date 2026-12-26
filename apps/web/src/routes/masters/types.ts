import type { GstScheme } from '@aghora/shared';
import type { PartyType } from '@aghora/shared';

export interface Party {
  id: string;
  type: PartyType;
  name: string;
  gstin: string | null;
  pan: string | null;
  stateCode: string | null;
  phone: string | null;
  address: string | null;
  bank: { accountName?: string; accountNo: string; ifsc: string; bankName?: string } | null;
  trade: string | null;
  dailyRatePaise: number | null;
  skill?: import('@aghora/shared').LabourSkill | null;
  profitShareBps: number | null;
  /** Shop or brand name (vendors, contractors). */
  tradeName?: string | null;
  creditDays?: number | null;
  msmeType?: 'micro' | 'small' | 'medium' | null;
  udyamNo?: string | null;
  /** Pass 13, 1.7: the language WhatsApp messages go out in. */
  language?: 'en' | 'hi';
  verificationStatus?: 'unverified' | 'verified' | 'rejected';
  /** Pass 9, 1.8: last confirmed active on the GST portal. */
  gstinCheckedOn?: string | null;
  gstinCheckedBy?: string | null;
  active: boolean;
}

export interface Project {
  id: string;
  code: string;
  name: string;
  type: 'turnkey' | 'development';
  clientPartyId: string | null;
  siteAddress: string;
  stateCode: string;
  geofenceLat: number | null;
  geofenceLng: number | null;
  geofenceRadiusM: number | null;
  status: 'active' | 'closed';
  /** Pass 13, 2.7: how GST works on the project's sales (CA to confirm); null keeps today's rules. */
  gstScheme?: GstScheme | null;
  /** The scheme as read: a turnkey project left empty is works with credit. */
  gstSchemeShown?: GstScheme | null;
}

export interface Account {
  id: string;
  code: string;
  /** The seed's canonical code for a system account (find system accounts by this, not by `code`); null for other ledgers. */
  systemKey: string | null;
  name: string;
  kind: string;
  parentId: string | null;
  isGroup: boolean;
  controlPartyType: string | null;
  requiresProject: boolean;
  isCashBank: boolean;
  partyId: string | null;
  active: boolean;
}
