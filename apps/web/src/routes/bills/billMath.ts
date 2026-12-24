import { purchaseBillAmounts, type DocAmounts, type TdsSection } from '@aghora/shared';
import type { Account, Party } from '../masters/types';

/** One line of the bill form, as typed. */
export interface BillLineValues {
  description: string;
  hsnSac: string;
  accountId: string;
  projectId: string;
  qty: string;
  unit: string;
  ratePaise: number | null;
  /** Select value: basis points as a string. */
  gstBps: string;
  itcEligible: boolean;
  /** Set on lines filled from a purchase order (they post to Goods Received Not Billed). */
  poLineId?: string | null;
}

export interface BillFormValues {
  purchaseOrderId: string;
  partyId: string;
  billNo: string;
  billDate: string;
  /** Pass 10, 1.1: the day the books take the bill; empty means the bill date. */
  postingDate: string;
  projectId: string;
  placeOfSupply: string;
  tdsSection: TdsSection | '';
  notes: string;
  /** Why cost lines skip the purchase order while the vendor has goods received and not billed. */
  openGrnNote: string;
  lines: BillLineValues[];
}

/** Quantity: up to 11 digits and 3 decimals, above zero (the API's rule). */
export const QTY_RE = /^\d{1,11}(\.\d{1,3})?$/;
export const validQty = (q: string) => QTY_RE.test(q.trim()) && Number(q) > 0;

/**
 * Inter-state when the supplier's state differs from the company's (the API's rule for bills;
 * the place of supply is recorded only). A supplier without a state counts as intra-state.
 */
export const billInterState = (party: Pick<Party, 'stateCode'> | undefined, companyState: string) =>
  !!party?.stateCode && party.stateCode !== companyState;

/**
 * Live amounts of the form with the same shared maths the server posts
 * (`purchaseBillAmounts`). A line whose quantity, rate or GST rate is not valid yet counts as zero.
 */
export function billFormAmounts(
  values: Pick<BillFormValues, 'lines' | 'tdsSection'>,
  opts: { interState: boolean; tdsSections: Partial<Record<TdsSection, number>> },
): DocAmounts {
  const lines = values.lines.map((l) => {
    const rate = l.ratePaise;
    const gst = Number(l.gstBps);
    const ok = validQty(l.qty) && rate != null && Number.isSafeInteger(rate) && rate > 0 && l.gstBps !== '' && Number.isInteger(gst);
    return ok ? { qty: l.qty.trim(), ratePaise: rate, gstBps: gst } : { qty: '0', ratePaise: 0, gstBps: 0 };
  });
  const tdsBps = values.tdsSection ? (opts.tdsSections[values.tdsSection] ?? 0) : 0;
  return purchaseBillAmounts(lines, { interState: opts.interState, tdsBps });
}

/** Ledgers a bill line may post to: active expense ledgers and the fixed-asset ledgers under 1200 (the API's rule). */
export function billLineAccounts(accounts: Account[]): Account[] {
  const fixedAssets = accounts.find((a) => a.systemKey === '1200');
  return accounts.filter((a) => !a.isGroup && a.active && (a.kind === 'expense' || (fixedAssets !== undefined && a.parentId === fixedAssets.id)));
}
