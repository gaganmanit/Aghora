import type { SessionUser } from './api';
import type { Account, Party, Project } from './routes/masters/types';

/** Test data shaped like the API's responses. */

let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;

function account(code: string, name: string, extra: Partial<Account> = {}): Account {
  return { id: uuid(), code, systemKey: code, name, kind: 'asset', parentId: null, isGroup: false, controlPartyType: null, requiresProject: false, isCashBank: false, partyId: null, active: true, ...extra };
}

const fixedAssets = account('1200', 'Fixed Assets', { isGroup: true });

export const ACCOUNTS = {
  assets: account('1000', 'Assets', { isGroup: true }),
  cash: account('1110', 'Cash in Hand', { isCashBank: true }),
  bank: account('1121', 'HDFC Bank', { isCashBank: true, systemKey: null }),
  debtors: account('1130', 'Sundry Debtors', { controlPartyType: 'client' }),
  labourAdv: account('1150', 'Labour Advances', { controlPartyType: 'labour' }),
  creditors: account('2110', 'Sundry Creditors', { controlPartyType: 'vendor,contractor', kind: 'liability' }),
  wages: account('2120', 'Wages Payable', { controlPartyType: 'labour', kind: 'liability' }),
  clientAdv: account('2160', 'Client Advances', { controlPartyType: 'client', kind: 'liability' }),
  otherIncome: account('4200', 'Other Income', { kind: 'income' }),
  materials: account('5100', 'Materials', { kind: 'expense', requiresProject: true }),
  office: account('5800', 'Office & Admin', { kind: 'expense' }),
  fixedAssets,
  machinery: account('1210', 'Plant & Machinery', { parentId: fixedAssets.id }),
};

function party(type: Party['type'], name: string, extra: Partial<Party> = {}): Party {
  return { id: uuid(), type, name, gstin: null, pan: null, stateCode: null, phone: null, address: null, bank: null, trade: null, dailyRatePaise: null, profitShareBps: null, active: true, ...extra };
}

export const PARTIES = {
  vendor: party('vendor', 'Shree Traders'),
  labour: party('labour', 'Ramesh'),
  client: party('client', 'Acme Homes'),
  /** GST-registered in Madhya Pradesh (23), the company's state. */
  contractor: party('contractor', 'Ram Civil Works', { gstin: '23ABCDE1234F1Z5', stateCode: '23' }),
  gstClient: party('client', 'Verma Developers', { gstin: '23AAACV1234K1Z2', stateCode: '23', address: '12 Arera Colony, Bhopal' }),
};

/** GET /api/settings as seeded, with the company's GSTIN and address filled in. */
export const SETTINGS = [
  { key: 'approval.owner_self_approve', value: true },
  { key: 'company.address', value: 'Plot 7, Shivaji Nagar\nBhopal 462016' },
  { key: 'company.gstin', value: '23AAAFA1234B1Z9' },
  { key: 'company.name', value: 'Aghora Buildcon' },
  { key: 'company.state_code', value: '23' },
  { key: 'gst.rates', value: [0, 100, 150, 500, 1200, 1800, 2800, 4000] },
  { key: 'tds.sections', value: { '194C-IND': 100, '194C-OTH': 200 } },
];

export const PROJECT: Project = {
  id: uuid(),
  code: 'P001',
  name: 'Shivaji Nagar Villa',
  type: 'turnkey',
  clientPartyId: null,
  siteAddress: 'Bhopal',
  stateCode: '23',
  geofenceLat: null,
  geofenceLng: null,
  geofenceRadiusM: null,
  status: 'active',
};

export function user(role: SessionUser['role'], id = uuid()): SessionUser {
  return { id, name: `${role} user`, phone: '9999999999', ssoUsername: null, email: null, role, active: true, totpEnabled: false, projectIds: [] };
}

export const newId = uuid;
