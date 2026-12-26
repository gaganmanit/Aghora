import { ERROR_MESSAGES } from "../messages";
import { readCsvList } from "../imports";
import { normalisePartyName, partyCreateSchema, PARTY_IMPORT_HEADER, PARTY_IMPORT_MAX_ROWS, type PartyCreate } from "./masters";

/** One row of a party list as read: the party to create, or what is wrong with it. */
export interface PartyImportRow {
  row: number;
  type: string;
  name: string;
  party?: Omit<PartyCreate, "confirmDuplicate">;
  error?: string;
  /** An earlier row of this list with the same type and name. */
  sameAsRow?: number;
}

const LABEL: Record<string, string> = { type: "Type", name: "Name", gstin: "GSTIN", pan: "PAN", phone: "Phone", stateCode: "State code", address: "Address", creditDays: "Credit days", msmeType: "MSME type" };

/**
 * Pass 11, 1.7: reads a party list (PARTY_IMPORT_HEADER). Each row is checked with the party
 * form's own rules (the state from the GSTIN, the PAN inside the GSTIN). Labourers come in
 * through the labour list and partners one at a time, so both are mistakes here. Bank columns
 * after the header are ignored. What is already in the books is checked by the API.
 */
export function readPartyList(csv: string): { error?: string; rows: PartyImportRow[] } {
  const read = readCsvList(csv, PARTY_IMPORT_HEADER, PARTY_IMPORT_MAX_ROWS);
  if (read.error) return { error: read.error, rows: [] };
  const seen = new Map<string, number>();
  return {
    rows: read.rows.map(({ row, cells, error }) => {
      const type = cells.type.toLowerCase();
      const out = { row, type, name: cells.name };
      if (error) return { ...out, error };
      if (type === "labour") return { ...out, error: ERROR_MESSAGES.PARTY_IMPORT_LABOUR };
      if (type === "partner") return { ...out, error: ERROR_MESSAGES.PARTY_IMPORT_PARTNER };
      if (cells.credit_days && !/^\d{1,3}$/.test(cells.credit_days)) return { ...out, error: ERROR_MESSAGES.PARTY_IMPORT_CREDIT_DAYS };
      const parsed = partyCreateSchema.safeParse({
        type,
        name: cells.name,
        gstin: cells.gstin || null,
        pan: cells.pan || null,
        phone: cells.phone.replace(/[\s-]/g, "") || null,
        stateCode: cells.state_code || null,
        address: cells.address || null,
        creditDays: cells.credit_days ? Number(cells.credit_days) : null,
        msmeType: cells.msme_type.toLowerCase() || null,
      });
      if (!parsed.success) {
        const issue = parsed.error.issues[0]!;
        const field = String(issue.path[0] ?? "");
        if (field === "type") return { ...out, error: ERROR_MESSAGES.PARTY_IMPORT_TYPE };
        if (field === "gstin") return { ...out, error: ERROR_MESSAGES.PARTY_IMPORT_GSTIN(cells.gstin.toUpperCase(), issue.message) };
        return { ...out, error: `${LABEL[field] ?? field}: ${issue.message}` };
      }
      const { confirmDuplicate: _c, ...party } = parsed.data;
      const key = `${party.type}:${normalisePartyName(party.name)}`;
      const earlier = seen.get(key);
      if (earlier === undefined) seen.set(key, row);
      return { ...out, party, ...(earlier !== undefined && { sameAsRow: earlier }) };
    }),
  };
}
