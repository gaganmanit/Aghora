import { eq, inArray } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { parties, projects, type PartyType } from '../db/schema/masters.js';
import { DomainError } from '../errors.js';
import { getSetting } from '../masters/settings.js';

/** Helpers shared by purchase bills and sales invoices. */

export const unknownRef = (message: string) => new DomainError('UNKNOWN_REFERENCE', 422, message);

export interface BillParty {
  id: string;
  name: string;
  type: PartyType;
  stateCode: string | null;
}

/** The document's party; 422 UNKNOWN_REFERENCE if missing, BAD_PARTY if inactive or of another type. */
export async function loadParty(db: DbOrTx, partyId: string, allowed: readonly PartyType[]): Promise<BillParty> {
  const [party] = await db
    .select({ id: parties.id, name: parties.name, type: parties.type, stateCode: parties.stateCode, active: parties.active })
    .from(parties)
    .where(eq(parties.id, partyId));
  if (!party) throw unknownRef('Unknown party');
  if (!allowed.includes(party.type)) {
    throw new DomainError('BAD_PARTY', 422, `The party must be a ${allowed.join(' or ')}, not a ${party.type}`);
  }
  if (!party.active) throw new DomainError('BAD_PARTY', 422, `${party.name} is inactive`);
  return { id: party.id, name: party.name, type: party.type, stateCode: party.stateCode };
}

/** 422 GST_RATE_NOT_ALLOWED unless every rate is in setting `gst.rates`. */
export async function assertGstRates(db: DbOrTx, rates: readonly number[]): Promise<void> {
  const allowed = await getSetting<number[]>(db, 'gst.rates');
  const bad = rates.find((r) => !allowed.includes(r));
  if (bad !== undefined) {
    throw new DomainError('GST_RATE_NOT_ALLOWED', 422, `GST rate ${bad / 100}% is not one of the allowed rates`);
  }
}

/** 422 UNKNOWN_REFERENCE unless every project exists. */
export async function assertProjectsExist(db: DbOrTx, ids: ReadonlyArray<string | null | undefined>): Promise<void> {
  const wanted = [...new Set(ids.filter((p): p is string => !!p))];
  if (wanted.length === 0) return;
  const found = await db.select({ id: projects.id }).from(projects).where(inArray(projects.id, wanted));
  if (found.length !== wanted.length) throw unknownRef('Unknown project');
}

/** The company's GST state code (setting `company.state_code`). */
export function companyStateCode(db: DbOrTx): Promise<string> {
  return getSetting<string>(db, 'company.state_code');
}

/** A copy of `obj` with only `keys` (allow-list for views without money). */
export function pick<T extends object, K extends keyof T>(obj: T, keys: readonly K[]): Pick<T, K> {
  const out = {} as Pick<T, K>;
  for (const k of keys) out[k] = obj[k];
  return out;
}
