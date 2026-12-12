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
  profitShareBps: number | null;
  /** Shop or brand name (vendors, contractors). */
  tradeName?: string | null;
  creditDays?: number | null;
  verificationStatus?: 'unverified' | 'verified' | 'rejected';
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
}

export interface Account {
  id: string;
  code: string;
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
