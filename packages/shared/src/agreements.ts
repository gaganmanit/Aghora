import { z } from "zod";
import { areaValuePaise, gstOn, QUOTE_TIERS, type QuoteTier } from "./sales";
import { roundDiv } from "./money";
import { dateSchema } from "./schemas/accounting";

const limit = 10_000_000_000_000; // Matches the booking value ceiling in schemas/sales.
const rupeeRate = z.number().int().min(0).max(limit);
const required = (n: number) => z.string().trim().min(1, "Enter a value").max(n);
const optionalDate = z.union([z.literal(""), dateSchema]);
export const AGREEMENT_ITEM_LABEL = {
  product: "Product",
  service: "Service",
  upgrade: "Upgrade",
  credit: "Credit",
} as const;
const itemSchema = z
  .object({
    kind: z.enum(["product", "service", "upgrade", "credit"]),
    description: required(500),
    qty: z
      .string()
      .trim()
      .regex(/^\d{1,9}(\.\d{1,3})?$/, "Use up to three decimal places")
      .refine((q) => Number(q) > 0, "Enter a positive quantity"),
    unit: required(30),
    ratePaise: rupeeRate.positive("Enter the unit price"),
    allowancePaise: rupeeRate,
  })
  .strict()
  .superRefine((line, ctx) => {
    if (line.kind !== "upgrade" && line.allowancePaise !== 0) {
      ctx.addIssue({ code: "custom", path: ["allowancePaise"], message: "Only upgrades have a package allowance" });
    } else if (line.kind === "upgrade" && line.ratePaise <= line.allowancePaise) {
      ctx.addIssue({ code: "custom", path: ["ratePaise"], message: "Enter a price above the allowance or add a credit for a downgrade" });
    } else {
      try {
        agreementLinePaise(line);
      } catch {
        ctx.addIssue({
          code: "custom",
          path: ["qty"],
          message: "Check the quantity and price. The line must be at least one paisa and within the booking limit.",
        });
      }
    }
  });
export type AgreementItem = z.infer<typeof itemSchema>;

const detailSchema = z
  .object({
    number: z.string().trim().max(80),
    date: optionalDate,
    place: required(150),
    clientAddress: z.string().trim().max(500),
    site: z.string().trim().max(500),
    partner: z.string().trim().max(120),
    office: z.string().trim().max(500),
    contact: z.string().trim().max(200),
    gstin: z.string().trim().max(30),
    drawings: z.string().trim().max(300),
    designer: z.string().trim().max(120),
    engineer: z.string().trim().max(120),
    months: z.string().regex(/^(?:[1-9]\d{0,2})?$/, "Enter whole months"),
    startDate: optionalDate,
    completionDate: optionalDate,
  })
  .strict()
  .refine((d) => !d.startDate || !d.completionDate || d.startDate <= d.completionDate, {
    path: ["completionDate"],
    message: "Completion cannot precede the start date",
  });
export type AgreementField = keyof z.infer<typeof detailSchema>;
export const agreementDraftSchema = z
  .object({
    tier: z.enum(QUOTE_TIERS),
    details: detailSchema,
    segments: z
      .array(z.object({ title: required(140), text: required(4000) }).strict())
      .min(1)
      .max(50),
    items: z.array(itemSchema).max(100),
  })
  .strict();
export type AgreementDraft = z.infer<typeof agreementDraftSchema>;
export const agreementSaveSchema = z
  .object({
    revision: z.number().int().min(0).max(2147483646),
    basis: z.string().min(1).max(128),
    draft: agreementDraftSchema,
    // Transport check for editors left open across a session change. Never part of the agreement.
    expectedOperatorId: z.string().uuid().optional(),
  })
  .strict();
export interface AgreementState {
  basis: string;
  editable: boolean;
  stale: boolean;
  revision: number;
  draft: AgreementDraft | null;
  savedAt: string | null;
  savedBy: string | null;
  history: { revision: number; savedAt: string; savedBy: string | null; taxablePaise: number; tier: QuoteTier }[];
  quoteSnapshot?: unknown;
  currentQuote?: unknown;
  signedCopyOnFile?: boolean;
}

/** Quantity × negotiated difference. Round once, then apply the credit sign. */
export function agreementLinePaise(item: AgreementItem): number {
  const { ratePaise, allowancePaise, kind, qty } = item;
  if (
    ![ratePaise, allowancePaise].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= limit) ||
    (kind !== "upgrade" && allowancePaise !== 0) ||
    ratePaise <= allowancePaise
  )
    throw new RangeError("Invalid unit price or allowance");
  const amount = areaValuePaise(qty, ratePaise - allowancePaise);
  if (amount < 1 || amount > limit) throw new RangeError("Invalid line amount");
  return kind === "credit" ? -amount : amount;
}

export function agreementAmounts(basePaise: number, gstBps: number, items: readonly AgreementItem[]) {
  const adjustmentPaise = items.reduce((sum, item) => sum + agreementLinePaise(item), 0);
  const taxablePaise = basePaise + adjustmentPaise;
  if (!Number.isSafeInteger(taxablePaise) || taxablePaise <= 0 || taxablePaise > limit)
    throw new RangeError("Check the agreement value and credits");
  const tax = gstOn(taxablePaise, gstBps);
  const raw = taxablePaise + tax.gstPaise;
  const totalPaise = roundDiv(BigInt(raw), 100n) * 100;
  return { taxablePaise, adjustmentPaise, ...tax, totalPaise, roundOffPaise: totalPaise - raw };
}

/** A fresh copy per negotiation. Pricing, package specs and instalments come from the quotation. */
export function defaultAgreement(tier: QuoteTier): AgreementDraft {
  return {
    tier,
    items: [],
    details: {
      number: "",
      date: "",
      place: "Bhopal, Madhya Pradesh",
      clientAddress: "",
      site: "",
      partner: "",
      office: "",
      contact: "",
      gstin: "",
      drawings: "",
      designer: "",
      engineer: "",
      months: "",
      startDate: "",
      completionDate: "",
    },
    segments: [
      {
        title: "Project and appointment",
        text: "The Client appoints Aghora Buildcon (“Aghora”) to build a home on the Client’s land. This Agreement takes effect when both parties sign it after approval of the quotation and the Client’s selection of one package.",
      },
      {
        title: "Contract documents",
        text: "Both parties sign this Agreement and initial the approved quotation, selected package specifications, payment schedule and drawings. Only the selected package and listed extras apply. A later signed change order prevails for the work it changes. Otherwise, this Agreement takes priority, followed by the accepted quotation and then the drawings. Both parties must resolve discrepancies in writing before the affected work begins. Mandatory building and safety requirements always apply.",
      },
      {
        title: "Responsibilities",
        text: "Aghora supplies labour, materials, tools, supervision and testing. It is responsible for its subcontractors, site safety, protection of adjoining property, legally required insurance and removal of construction debris. Aghora must report unsafe or unexpected ground conditions before proceeding.\nThe Client provides lawful access, marked boundaries, approved plans, timely selections, water and electricity at site. The Client obtains and pays for permits and permanent utility connections unless the quotation assigns them to Aghora. Each party remains responsible for its statutory duties.",
      },
      {
        title: "Work included",
        text: "The signed package governs brands, models, quantities, finish limits and workmanship. Substitutions require the Client’s prior written consent. Foundations, RCC frame, reinforcement, masonry, plaster, parapets and waterproofing follow approved engineering drawings, specifications and applicable standards.\nSigned schedules govern wiring, earthing, plumbing, drainage and fixture counts. AC, VRF, CCTV, solar and EV works include only listed connections and equipment. The selected package sets the allowances for doors, windows, glass, tiles, stone, sanitaryware, paint, stairs and railings.",
      },
      {
        title: "Project-specific scope",
        text: "Boundary walls, paving, pools, false ceilings, decorative work, façade features and custom fabrication are included only to the extent expressly priced. An included underground tank covers its base, walls, cover slab, waterproofing, internal plaster and connections. Tiles and pumps are included only if listed.",
      },
      {
        title: "Measurement and final price",
        text: "The parties measure each floor jointly to the outer faces of its walls. Each covered area is counted once. Open terraces, voids, projections and the underground tank slab are excluded unless separately identified and priced. No area may be billed twice.\nFinal value equals measured area at the agreed rate, plus priced extras and approved additions, less agreed credits, plus applicable GST. Aghora provides a floor-by-floor measurement sheet and credits all payments received. Both parties sign the final account. Any undisputed balance or refund is due within seven days.",
      },
      {
        title: "Stage payments",
        text: "The signed payment schedule totals 100% of the agreed pre-tax price. The advance is part of that price and falls due only after both parties sign. Aghora invoices each later stage on completion, with measurements or photographs and applicable GST. The Client may inspect each stage. Within seven calendar days of receiving an invoice, the Client must pay the undisputed amount and identify any disputed item in writing with reasons. The parties inspect that item jointly and record the correction or amount due.",
      },
      {
        title: "Selections and changes",
        text: "A package allowance is a ceiling for the specified item. Aghora retains ordinary purchasing savings on compliant materials. A Client-selected upgrade costs only the agreed excess for the actual quantity. A signed omission or downgrade earns the agreed credit.\nBefore any change, both parties sign a change order stating the revised work, quantities, price or credit, GST and effect on completion. Rates remain fixed unless a signed price-adjustment schedule specifies base rates, evidence, quantities and adjustments for increases and decreases.",
      },
      {
        title: "Start and completion",
        text: "The construction period starts when the Client hands over the site and Aghora has the permissions, approved construction drawings and advance. Both parties record the start and completion dates in writing. Aghora must notify the Client within seven days of learning of a delay, state its impact and minimise it. Only time actually lost to a Client default, approved change, authority delay beyond Aghora’s control or force majeure extends the period. Both parties record the new date in writing.",
      },
      {
        title: "Inspection and handover",
        text: "Before handover, both parties inspect the work and sign a list of outstanding items with correction dates. Aghora completes essential repairs, tests installed services and delivers keys, test records, warranties and the final account. Both parties sign a dated handover record.",
      },
      {
        title: "Defects and warranties",
        text: "For 12 months after handover, Aghora will remedy reported defects in its work and materials at its own cost. It will inspect within seven days of notice, address urgent hazards immediately and agree a repair date in writing with the Client. Manufacturer warranties follow their certificates. Aghora’s warranty excludes damage caused by misuse, normal wear or third-party alterations. Statutory rights remain unaffected.",
      },
      {
        title: "Suspension and termination",
        text: "Aghora may suspend work on seven days’ written notice if an undisputed payment remains overdue. Either party may terminate by written notice if a material breach continues for 14 days after a written demand to remedy it. Aghora must secure the site. The parties jointly value compliant work and materials transferred to the Client, deduct prior payments and settle any balance or refund within 14 days.",
      },
      {
        title: "Notices and disputes",
        text: "Notices must be delivered by hand against receipt, registered post or acknowledged email to the contacts above. Indian law applies. The parties will first seek a resolution within 15 days. Either may then approach a competent court in Bhopal, subject to any statutory forum or remedy.",
      },
    ],
  };
}

/** An authorised staff member checked both signatures on the retained copy. */
export interface SignedAgreementEvidence {
  id: string;
  clientSigner: string;
  aghoraSigner: string;
  clientSignedOn: string;
  aghoraSignedOn: string;
  recordedAt: string;
  recordedBy: string;
  recorderName: string;
  sha256: string;
  bytes: number;
  /** Zero denotes an externally prepared agreement with no editor revision. */
  agreementRevision: number;
  quotationId: string;
  quotationVersion: number;
  /** Null on a works booking, which has no tier (Pass 11, 2b.6). */
  tier: QuoteTier | null;
  taxablePaise: number;
}

/** A signed copy an owner withdrew as a wrong upload. It stays on file but no longer counts. */
export interface WithdrawnSignedAgreement extends SignedAgreementEvidence {
  reason: string;
  withdrawnBy: string;
  withdrawnByName: string;
  withdrawnAt: string;
}
