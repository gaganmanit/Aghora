import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { amountInWords, bpsPct, DEFAULT_QUOTE_TERMS, formatINR, splitByStages, TIER_LABEL, type QuoteTier } from '@aghora/shared';
import type { QuotationDetail } from './quotations.js';

/**
 * The client proposal as a designed A4 PDF, drawn on the server with pdfkit (no browser) in
 * Inter, in the look of the firm's package brochure: charcoal type, a bronze rule, the amber
 * brand mark, tier colours slate / blue / bronze. Only the tiers the quotation offers appear;
 * the recommended (or accepted) tier is highlighted and drives the payment schedule.
 */

export interface ProposalCompany {
  name: string;
  address: string | null;
  gstin: string | null;
  phone: string | null;
  email: string | null;
}

export interface ProposalOptions {
  /** Today (IST, ISO date): an approved quotation past its validity is marked expired. */
  today: string;
  /** Called with every piece of text drawn, in order (tests read the document through it). */
  onText?: (text: string) => void;
}

// --- look --------------------------------------------------------------------------------------

const C = {
  ink: '#1d232b',
  body: '#2b323b',
  muted: '#5f6670',
  faint: '#8a8f96',
  bronze: '#9a5b13',
  bronzeSoft: '#fbf6ee',
  sand: '#f3eee5',
  rule: '#e6e1d8',
  border: '#d9d2c5',
  amber: '#f59e0b',
  green: '#047857',
  greenSoft: '#ecfdf5',
  watermark: '#c62828',
};
const TIER_COLOUR: Record<QuoteTier, string> = { essential: '#8a8f96', smart: '#2f5d8a', premium: '#9a5b13' };

const PAGE = { w: 595.28, h: 841.89 };
const M = { left: 42, right: 42, top: 40 };
const CONTENT_W = PAGE.w - M.left - M.right;
/** Content stops here; the footer sits below. */
const CONTENT_BOTTOM = PAGE.h - 56;

type Weight = 'regular' | 'medium' | 'semibold' | 'bold';
const FONT_FILE: Record<Weight, string> = { regular: 'Inter-Regular.otf', medium: 'Inter-Medium.otf', semibold: 'Inter-SemiBold.otf', bold: 'Inter-Bold.otf' };

/** The Inter files: beside the source in development (assets/fonts), beside the bundle in dist. */
function fontDir(): string {
  const candidates = ['../../assets/fonts/', './assets/fonts/', '../assets/fonts/'].map((rel) => fileURLToPath(new URL(rel, import.meta.url)));
  const found = candidates.find((d) => existsSync(`${d}${FONT_FILE.regular}`));
  if (!found) throw new Error(`Proposal fonts not found; looked in ${candidates.join(', ')}`);
  return found;
}

// --- formatting --------------------------------------------------------------------------------

/** ₹ with Indian grouping; paise only when there are any. */
export const rupees = (paise: number) => formatINR(paise).replace(/\.00$/, '');
const area = (sqft: string) => `${Number(sqft).toLocaleString('en-IN', { maximumFractionDigits: 3 })} sq ft`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const longDate = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

/** The document's reference: QT number (and version) once approved, else "Draft". */
export const proposalRef = (q: Pick<QuotationDetail, 'docNo' | 'version'>) => (q.docNo ? `${q.docNo}${q.version > 1 ? ` v${q.version}` : ''}` : 'Draft');

/** A safe download name, e.g. "Aghora-Buildcon-Proposal-QT-26-27-00001-Rakesh-Sharma.pdf". */
export function proposalFilename(q: Pick<QuotationDetail, 'docNo' | 'version'> & { lead: { name: string } }, company: string): string {
  const slug = (s: string) =>
    s
      .normalize('NFKD')
      .replace(/[^A-Za-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  return `${slug(company)}-Proposal-${slug(proposalRef(q))}-${slug(q.lead.name)}.pdf`;
}

/** Why the document is not a live offer, printed across every page; null for a live one. */
export function proposalWatermark(q: Pick<QuotationDetail, 'status' | 'outcome' | 'superseded' | 'validUntil'>, today: string): string | null {
  if (q.status === 'cancelled') return 'WITHDRAWN';
  if (q.status !== 'posted') return 'DRAFT · NOT APPROVED';
  if (q.superseded || q.outcome === 'superseded') return 'SUPERSEDED';
  if (q.outcome === 'declined') return 'DECLINED';
  if (!q.outcome && q.validUntil < today) return 'EXPIRED';
  return null;
}

// --- drawing -----------------------------------------------------------------------------------

interface TextOpts {
  x: number;
  y: number;
  width?: number;
  size?: number;
  weight?: Weight;
  color?: string;
  align?: 'left' | 'right' | 'center';
  spacing?: number;
  lineGap?: number;
  /** Cross the text out (a list rate under a discounted one). */
  strike?: boolean;
}

class Pen {
  readonly doc: PDFKit.PDFDocument;
  y = M.top;
  /** Draws the slim header on every page after the cover. */
  runningHeader: (() => void) | null = null;

  constructor(
    doc: PDFKit.PDFDocument,
    private readonly onText?: (t: string) => void,
  ) {
    this.doc = doc;
  }

  font(weight: Weight, size: number) {
    this.doc.font(weight).fontSize(size);
    return this;
  }

  /** Height `str` takes at a width, in a weight and size. */
  measure(str: string, width: number, size: number, weight: Weight = 'regular', lineGap = 1.5): number {
    this.font(weight, size);
    return this.doc.heightOfString(str, { width, lineGap });
  }

  widthOf(str: string, size: number, weight: Weight = 'regular', spacing = 0): number {
    this.font(weight, size);
    return this.doc.widthOfString(str, { characterSpacing: spacing });
  }

  text(str: string, o: TextOpts): number {
    const size = o.size ?? 9.5;
    const weight = o.weight ?? 'regular';
    const lineGap = o.lineGap ?? 1.5;
    this.onText?.(str);
    this.font(weight, size);
    this.doc.fillColor(o.color ?? C.body);
    const opts: PDFKit.Mixins.TextOptions = { lineGap, characterSpacing: o.spacing ?? 0, align: o.align ?? 'left', lineBreak: o.width !== undefined };
    if (o.width !== undefined) opts.width = o.width;
    if (o.strike) opts.strike = true;
    this.doc.text(str, o.x, o.y, opts);
    return o.width !== undefined ? this.doc.heightOfString(str, { width: o.width, lineGap, characterSpacing: o.spacing ?? 0 }) : size * 1.2;
  }

  rect(x: number, y: number, w: number, h: number, fill: string, radius = 0) {
    (radius ? this.doc.roundedRect(x, y, w, h, radius) : this.doc.rect(x, y, w, h)).fillColor(fill).fill();
  }

  frame(x: number, y: number, w: number, h: number, stroke: string, width = 0.75, radius = 0) {
    this.doc.lineWidth(width).strokeColor(stroke);
    (radius ? this.doc.roundedRect(x, y, w, h, radius) : this.doc.rect(x, y, w, h)).stroke();
  }

  line(x1: number, y1: number, x2: number, y2: number, color: string, width = 0.75) {
    this.doc.moveTo(x1, y1).lineTo(x2, y2).lineWidth(width).strokeColor(color).stroke();
  }

  /** Room for `h` more points on this page, or a new page. */
  ensure(h: number) {
    if (this.y + h > CONTENT_BOTTOM) this.newPage();
  }

  newPage() {
    this.doc.addPage();
    this.y = M.top;
    this.runningHeader?.();
  }

  /** A section heading that never sits alone at the foot of a page: `keep` is the content that must follow it. */
  heading(title: string, keep: number, sub?: string) {
    const subH = sub ? this.measure(sub, CONTENT_W, 9) + 3 : 0;
    this.ensure(22 + subH + keep);
    this.text(title, { x: M.left, y: this.y, size: 13.5, weight: 'bold', color: C.ink });
    this.y += 20;
    if (sub) {
      this.text(sub, { x: M.left, y: this.y, width: CONTENT_W, size: 9, color: C.muted });
      this.y += subH;
    }
    this.y += 5;
  }
}

/** The app's amber brand mark: a rounded square with the house outline. */
function brandMark(pen: Pen, x: number, y: number, size: number) {
  const d = pen.doc;
  pen.rect(x, y, size, size, C.amber, size * 0.22);
  d.save();
  const s = (size * 0.58) / 24;
  d.translate(x + size * 0.21, y + size * 0.2).scale(s);
  d.lineWidth(2.2).lineCap('round').lineJoin('round').strokeColor('#0f172a');
  for (const p of ['M3 21h18', 'M5 21V8l7-5 7 5v13', 'M9.5 21v-5h5v5', 'M9 11h.01M15 11h.01']) d.path(p).stroke();
  d.restore();
}

interface Col {
  w: number;
  align?: 'left' | 'right' | 'center';
}

/**
 * A table that breaks across pages: rows are measured first, a row never splits, and the header
 * row repeats on each new page. `cells[i]` per column; `strong` rows are bold on sand.
 */
function table(
  pen: Pen,
  cols: Col[],
  header: { cells: string[]; fills?: Array<string | null> },
  rows: Array<{ cells: string[]; strong?: boolean; section?: boolean; tint?: Array<string | null>; weights?: Weight[] }>,
  o: { size?: number; pad?: number; headSize?: number } = {},
) {
  const size = o.size ?? 8.8;
  const pad = o.pad ?? 5;
  const headSize = o.headSize ?? 8.6;
  const headH = Math.max(...header.cells.map((c, i) => pen.measure(c, cols[i]!.w - pad * 2, headSize, 'semibold'))) + pad * 2;
  const drawHeader = () => {
    let x = M.left;
    pen.rect(M.left, pen.y, CONTENT_W, headH, C.ink);
    header.cells.forEach((c, i) => {
      const fill = header.fills?.[i];
      if (fill) pen.rect(x, pen.y, cols[i]!.w, headH, fill);
      pen.text(c, { x: x + pad, y: pen.y + pad, width: cols[i]!.w - pad * 2, size: headSize, weight: 'semibold', color: '#ffffff', align: cols[i]!.align });
      x += cols[i]!.w;
    });
    pen.y += headH;
  };
  const rowH = (r: (typeof rows)[number]) =>
    Math.max(...r.cells.map((c, i) => pen.measure(c || ' ', cols[i]!.w - pad * 2, size, r.strong || r.section ? 'semibold' : (r.weights?.[i] ?? 'regular')))) + pad * 2;
  // Keep the header with at least the first row (and a section row with the row after it).
  pen.ensure(headH + rowH(rows[0] ?? { cells: [' '] }) + (rows[0]?.section && rows[1] ? rowH(rows[1]) : 0));
  drawHeader();
  rows.forEach((r, idx) => {
    const h = rowH(r);
    const next = rows[idx + 1];
    const keepWithNext = r.section && next ? rowH(next) : 0;
    if (pen.y + h + keepWithNext > CONTENT_BOTTOM) {
      pen.newPage();
      drawHeader();
    }
    if (r.section) pen.rect(M.left, pen.y, CONTENT_W, h, C.sand);
    else if (r.strong) pen.rect(M.left, pen.y, CONTENT_W, h, C.sand);
    let x = M.left;
    r.cells.forEach((c, i) => {
      const tint = r.tint?.[i];
      if (tint && !r.section && !r.strong) pen.rect(x, pen.y, cols[i]!.w, h, tint);
      const weight: Weight = r.strong ? 'bold' : r.section ? 'bold' : (r.weights?.[i] ?? 'regular');
      pen.text(c, { x: x + pad, y: pen.y + pad, width: cols[i]!.w - pad * 2, size, weight, color: r.section ? C.bronze : C.body, align: cols[i]!.align });
      x += cols[i]!.w;
    });
    pen.y += h;
    pen.line(M.left, pen.y, M.left + CONTENT_W, pen.y, C.rule, 0.6);
  });
}

// --- the document ------------------------------------------------------------------------------

/** Renders the proposal; resolves with the PDF bytes. */
export function renderProposalPdf(q: QuotationDetail, company: ProposalCompany, opts: ProposalOptions): Promise<Buffer> {
  const ref = proposalRef(q);
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: M.top, bottom: 0, left: M.left, right: M.right },
    bufferPages: true,
    autoFirstPage: true,
    info: {
      Title: `Construction proposal ${ref} for ${q.lead.name}`,
      Author: company.name,
      Subject: 'Construction proposal',
      Creator: `${company.name} ERP`,
    },
  });
  const dir = fontDir();
  for (const [w, f] of Object.entries(FONT_FILE)) doc.registerFont(w, `${dir}${f}`);
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const pen = new Pen(doc, opts.onText);
  const tiers = q.tiers;
  const accepted = q.acceptedTier;
  /** The tier the document leads with: the client's choice once made, else the recommendation. */
  const lead: QuoteTier = accepted ?? q.recommendedTier;
  const leadTier = tiers.find((t) => t.tier === lead) ?? tiers[0]!;
  const many = tiers.length > 1;
  const halfGst = bpsPct(q.gstBps / 2);

  // ---- cover --------------------------------------------------------------------------------
  brandMark(pen, M.left, pen.y, 38);
  pen.text(company.name.toUpperCase(), { x: M.left + 50, y: pen.y + 2, size: 19, weight: 'bold', color: C.ink, spacing: 2.4 });
  pen.text('DESIGN AND BUILD · TURNKEY HOMES', { x: M.left + 51, y: pen.y + 26, size: 7.5, weight: 'semibold', color: C.bronze, spacing: 1.5 });
  pen.text('CONSTRUCTION PROPOSAL', { x: M.left, y: pen.y + 6, width: CONTENT_W, size: 7.5, weight: 'semibold', color: C.muted, spacing: 1.5, align: 'right' });
  pen.text(ref, { x: M.left, y: pen.y + 19, width: CONTENT_W, size: 11, weight: 'bold', color: C.ink, align: 'right' });
  pen.y += 48;
  pen.line(M.left, pen.y, M.left + CONTENT_W, pen.y, C.bronze, 2.5);
  pen.y += 30;

  pen.text('PREPARED FOR', { x: M.left, y: pen.y, size: 8, weight: 'semibold', color: C.bronze, spacing: 1.5 });
  pen.y += 14;
  pen.y += pen.text(q.lead.name, { x: M.left, y: pen.y, width: CONTENT_W, size: 26, weight: 'bold', color: C.ink, lineGap: 0 }) + 4;
  const site = q.siteLocation ?? q.lead.location;
  const siteBits = [site, q.plotAreaSqft && `${area(q.plotAreaSqft)} plot`, q.plotDimensions, q.facing && `${q.facing} facing`].filter(Boolean) as string[];
  if (siteBits.length) pen.y += pen.text(siteBits.join('  ·  '), { x: M.left, y: pen.y, width: CONTENT_W, size: 10.5, color: C.muted }) + 2;
  pen.y += 14;

  const tierWords = tiers.map((t) => t.label);
  const offerText = many ? `in our ${tierWords.slice(0, -1).join(', ')} and ${tierWords[tierWords.length - 1]} tiers, side by side` : `in our ${tierWords[0]} tier`;
  const intro =
    `Thank you for asking us to build your home. This proposal prices your house on its built-up area of ${area(q.builtUpSqft)} ${offerText}. ` +
    (many ? 'Every tier stands on the same strong RCC frame; what changes is the brands, finishes and fittings. ' : '') +
    'The price covers construction from foundation to the final coat of paint, to the specification in this proposal.' +
    (many && !accepted ? ` For your house we recommend ${TIER_LABEL[q.recommendedTier]}.` : '') +
    (accepted ? ` You chose ${TIER_LABEL[accepted]}.` : '');
  pen.y += pen.text(intro, { x: M.left, y: pen.y, width: CONTENT_W * 0.86, size: 10, color: C.body, lineGap: 3 }) + 20;

  // Facts: the house (floors) on the left, the quotation on the right.
  {
    const gap = 16;
    const leftW = CONTENT_W * 0.56;
    const rightW = CONTENT_W - leftW - gap;
    const top = pen.y;
    const rowH = 17;
    const floorsH = 24 + rowH * (q.floors.length + 1) + 8;
    const metaRows: Array<[string, string]> = [
      ['Quotation no.', ref],
      ['Date', longDate(q.quoteDate)],
      ['Valid until', longDate(q.validUntil)],
      ['Client phone', q.lead.phone],
    ];
    const metaH = 24 + rowH * metaRows.length + 8;
    const boxH = Math.max(floorsH, metaH);
    pen.ensure(boxH);
    pen.rect(M.left, top, leftW, boxH, C.bronzeSoft, 4);
    pen.rect(M.left + leftW + gap, top, rightW, boxH, C.bronzeSoft, 4);
    pen.text('YOUR HOUSE', { x: M.left + 12, y: top + 10, size: 7.5, weight: 'semibold', color: C.bronze, spacing: 1.4 });
    let y = top + 26;
    for (const f of q.floors) {
      pen.text(f.name, { x: M.left + 12, y, size: 9.5, color: C.body });
      pen.text(area(f.areaSqft), { x: M.left + 12, y, width: leftW - 24, size: 9.5, color: C.body, align: 'right' });
      y += rowH;
    }
    pen.line(M.left + 12, y - 3, M.left + leftW - 12, y - 3, C.border, 0.6);
    pen.text('Built-up area', { x: M.left + 12, y: y + 1, size: 9.5, weight: 'semibold', color: C.ink });
    pen.text(area(q.builtUpSqft), { x: M.left + 12, y: y + 1, width: leftW - 24, size: 9.5, weight: 'bold', color: C.ink, align: 'right' });

    const rx = M.left + leftW + gap;
    pen.text('THIS QUOTATION', { x: rx + 12, y: top + 10, size: 7.5, weight: 'semibold', color: C.bronze, spacing: 1.4 });
    y = top + 26;
    for (const [k, v] of metaRows) {
      pen.text(k, { x: rx + 12, y, size: 9.5, color: C.muted });
      pen.text(v, { x: rx + 12, y, width: rightW - 24, size: 9.5, weight: 'semibold', color: C.ink, align: 'right' });
      y += rowH;
    }
    pen.y = top + boxH + 26;
  }

  // Tier cards: a coloured band with the tier's name (and RECOMMENDED / CHOSEN on the lead
  // tier), the rate, the tagline, the price build-up and the total.
  {
    const gap = 12;
    const w = many ? (CONTENT_W - gap * (tiers.length - 1)) / tiers.length : CONTENT_W;
    const pad = 14;
    const lines = (t: (typeof tiers)[number]) =>
      [
        ['Construction', rupees(t.constructionPaise)],
        t.extrasPaise > 0 ? ['Extras', rupees(t.extrasPaise)] : null,
        [`CGST ${halfGst}`, rupees(t.cgstPaise)],
        [`SGST ${halfGst}`, rupees(t.sgstPaise)],
        t.roundOffPaise !== 0 ? ['Round off', rupees(t.roundOffPaise)] : null,
      ].filter(Boolean) as Array<[string, string]>;
    // One tier: the rate on the left half, the build-up on the right half.
    const leftW = many ? w - pad * 2 : (CONTENT_W - pad * 2) / 2 - 12;
    const bodyW = many ? w - pad * 2 : (CONTENT_W - pad * 2) / 2 - 12;
    const discountLine = (t: (typeof tiers)[number]) => (t.ratePaise < t.listRatePaise ? `List ${rupees(t.listRatePaise)}/sq ft, ${bpsPct(Math.round(((t.listRatePaise - t.ratePaise) * 10000) / t.listRatePaise))} off` : null);
    const taglineH = Math.max(0, ...tiers.map((t) => (t.tagline ? pen.measure(t.tagline, leftW, 8.5) + 6 : 0)));
    const discH = tiers.some((t) => discountLine(t)) ? 14 : 0;
    const maxLines = Math.max(...tiers.map((t) => lines(t).length));
    const totalStacked = many && tiers.length > 2;
    const BAND = 24;
    const rateBlock = 12 + 26 + discH + taglineH;
    const bodyBlock = maxLines * 15 + 10 + (totalStacked ? 34 : 24);
    const cardH = many ? BAND + rateBlock + 6 + bodyBlock + 12 : BAND + Math.max(rateBlock + 10, 12 + bodyBlock) + 12;
    pen.heading(accepted || !many ? 'Your price' : 'Your price, tier by tier', cardH + 34);
    const top = pen.y;
    tiers.forEach((t, i) => {
      const x = M.left + i * (w + gap);
      const isLead = (accepted ? accepted === t.tier : q.recommendedTier === t.tier) && (many || !!accepted);
      const band = t.tier === 'essential' ? '#5b636d' : TIER_COLOUR[t.tier];
      pen.rect(x, top, w, cardH, '#ffffff', 5);
      pen.doc.save();
      pen.doc.roundedRect(x, top, w, cardH, 5).clip();
      pen.rect(x, top, w, BAND, band);
      pen.doc.restore();
      pen.frame(x, top, w, cardH, isLead ? (accepted ? C.green : C.bronze) : C.border, isLead ? 1.8 : 0.8, 5);
      pen.text(t.label.toUpperCase(), { x: x + pad, y: top + 8, size: 9, weight: 'bold', color: '#ffffff', spacing: 1.6 });
      if (isLead) {
        const label = accepted ? 'CHOSEN' : 'RECOMMENDED';
        const lw = pen.widthOf(label, 6.8, 'bold', 1) + 12;
        pen.rect(x + w - lw - 8, top + 5, lw, 14, '#ffffff', 7);
        pen.text(label, { x: x + w - lw - 8, y: top + 8.6, width: lw, size: 6.8, weight: 'bold', color: accepted ? C.green : C.bronze, spacing: 1, align: 'center' });
      }
      let y = top + BAND + 12;
      const rateStr = rupees(t.ratePaise);
      pen.text(rateStr, { x: x + pad, y, size: 20, weight: 'bold', color: C.ink });
      pen.text('/sq ft', { x: x + pad + pen.widthOf(rateStr, 20, 'bold') + 3, y: y + 9, size: 8.5, color: C.muted });
      y += 26;
      const disc = discountLine(t);
      if (disc) {
        pen.text(disc, { x: x + pad, y, size: 8, color: C.bronze, weight: 'medium' });
      }
      y += discH;
      if (t.tagline) pen.text(t.tagline, { x: x + pad, y, width: leftW, size: 8.5, color: C.muted });
      const bodyX = many ? x + pad : x + pad + leftW + 24;
      let by = many ? top + BAND + rateBlock + 6 : top + BAND + 12;
      for (const [k, v] of lines(t)) {
        pen.text(k, { x: bodyX, y: by, size: 8.8, color: C.muted });
        pen.text(v, { x: bodyX, y: by, width: bodyW, size: 8.8, color: C.body, align: 'right' });
        by += 15;
      }
      if (many) by += (maxLines - lines(t).length) * 15;
      pen.line(bodyX, by + 2, bodyX + bodyW, by + 2, C.border, 0.6);
      by += 9;
      const totalColour = isLead || !many ? colourFor(t.tier) : C.ink;
      if (totalStacked) {
        pen.text('TOTAL INCL. GST', { x: bodyX, y: by + 1, size: 7, weight: 'semibold', color: C.muted, spacing: 1 });
        pen.text(rupees(t.totalPaise), { x: bodyX, y: by + 11, width: bodyW, size: 15, weight: 'bold', color: totalColour, align: 'right' });
      } else {
        pen.text('Total incl. GST', { x: bodyX, y: by + 4, size: 8.8, weight: 'semibold', color: C.ink });
        pen.text(rupees(t.totalPaise), { x: bodyX, y: by, width: bodyW, size: 15, weight: 'bold', color: totalColour, align: 'right' });
      }
    });
    pen.y = top + cardH + 10;
    const words = `${TIER_LABEL[leadTier.tier]}${many ? (accepted ? ' (chosen)' : ' (recommended)') : ''}: ${amountInWords(leadTier.totalPaise)} including GST.`;
    pen.y += pen.text(words, { x: M.left, y: pen.y, width: CONTENT_W, size: 8.8, weight: 'medium', color: C.ink }) + 4;
    pen.y +=
      pen.text(
        `Rates are per sq ft of built-up area measured on the approved drawings. GST at ${bpsPct(q.gstBps)} (CGST ${halfGst} + SGST ${halfGst}) is shown separately and is billed with each stage.`,
        { x: M.left, y: pen.y, width: CONTENT_W, size: 8.3, color: C.muted },
      ) + 8;
  }

  // ---- pages after the cover: a slim running header ------------------------------------------
  pen.runningHeader = () => {
    brandMark(pen, M.left, M.top, 18);
    pen.text(company.name.toUpperCase(), { x: M.left + 25, y: M.top + 4.5, size: 9, weight: 'bold', color: C.ink, spacing: 1.4 });
    pen.text(`Proposal ${ref}  ·  ${q.lead.name}`, { x: M.left, y: M.top + 5, width: CONTENT_W, size: 8, color: C.muted, align: 'right' });
    pen.line(M.left, M.top + 26, M.left + CONTENT_W, M.top + 26, C.bronze, 1.2);
    pen.y = M.top + 44;
  };
  pen.newPage();

  // ---- specifications ---------------------------------------------------------------------------
  {
    const labels = [...new Set(tiers.flatMap((t) => t.specs.map((s) => s.label)))];
    const itemW = many ? CONTENT_W * 0.22 : CONTENT_W * 0.28;
    const colW = (CONTENT_W - itemW) / tiers.length;
    const cols: Col[] = [{ w: itemW }, ...tiers.map(() => ({ w: colW }))];
    const leadIdx = tiers.findIndex((t) => t.tier === lead);
    const tint = many ? [null, ...tiers.map((_, i) => (i === leadIdx ? C.bronzeSoft : null))] : undefined;
    pen.heading(
      many ? 'What you get in each tier' : `What you get in ${TIER_LABEL[tiers[0]!.tier]}`,
      80,
      'Materials and brands as quoted. Allowances are the material budget per unit at MRP; choose something dearer and you pay only the difference.',
    );
    if (labels.length === 0) {
      pen.y += pen.text('The specification follows the rate card shared with you.', { x: M.left, y: pen.y, width: CONTENT_W, size: 9, color: C.muted }) + 8;
    } else {
      table(
        pen,
        cols,
        {
          cells: ['Item', ...tiers.map((t) => `${t.label}  ·  ${rupees(t.ratePaise)}/sq ft${many && t.tier === lead ? (accepted ? '  (chosen)' : '  (recommended)') : ''}`)],
          fills: [null, ...tiers.map((t) => (many && t.tier === lead ? C.bronze : null))],
        },
        labels.map((label) => ({ cells: [label, ...tiers.map((t) => t.specs.find((s) => s.label === label)?.value ?? '—')], tint: tint ?? undefined, weights: ['semibold'] })),
      );
    }
    pen.y += 22;
  }

  // ---- extras -----------------------------------------------------------------------------------
  if (q.extras.length > 0) {
    const extrasH = (q.extras.length + 2) * 21;
    pen.heading(many ? 'Extras, the same in every tier' : 'Extras', extrasH < 300 ? extrasH : 60, 'Included in the prices above.');
    const total = q.extras.reduce((s, e) => s + e.amountPaise, 0);
    table(
      pen,
      [{ w: CONTENT_W * 0.5 }, { w: CONTENT_W * 0.16, align: 'right' }, { w: CONTENT_W * 0.16, align: 'right' }, { w: CONTENT_W * 0.18, align: 'right' }],
      { cells: ['Item', 'Quantity', 'Rate', 'Amount'] },
      [
        ...q.extras.map((e) => ({ cells: [e.description, `${Number(e.qty).toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${e.unit}`, rupees(e.ratePaise), rupees(e.amountPaise)] })),
        { cells: ['Total extras, before GST', '', '', rupees(total)], strong: true },
      ],
    );
    pen.y += 22;
  }

  // ---- payment schedule -------------------------------------------------------------------------
  {
    const taxable = leadTier.taxablePaise;
    const parts = splitByStages(taxable, q.stages);
    // GST stage by stage, the last stage taking the remainder so the column adds up to the quoted GST.
    const gstTotal = leadTier.cgstPaise + leadTier.sgstPaise;
    const gstParts = parts.map((p) => Math.round((p * q.gstBps) / 10000));
    gstParts[gstParts.length - 1] = gstTotal - gstParts.slice(0, -1).reduce((a, b) => a + b, 0);
    const sub =
      `You pay as the work reaches each stage, never ahead of it. Amounts are for the ${leadTier.label} tier` +
      (many ? (accepted ? ' you chose' : ' we recommend') : '') +
      `; GST at ${bpsPct(q.gstBps)} is added to each stage bill.` +
      (many && !accepted ? ' The other tiers follow the same shares.' : '');
    // The schedule is short: keep it on one page with its heading when it fits on a page at all.
    const scheduleH = (q.stages.length + 2) * 21;
    pen.heading('Payment schedule', scheduleH < CONTENT_BOTTOM - M.top - 120 ? scheduleH : 90, sub);
    table(
      pen,
      [{ w: 26, align: 'center' }, { w: CONTENT_W - 26 - 50 - 3 * 88 }, { w: 50, align: 'right' }, { w: 88, align: 'right' }, { w: 88, align: 'right' }, { w: 88, align: 'right' }],
      { cells: ['#', 'Stage', 'Share', 'Amount', `GST ${bpsPct(q.gstBps)}`, 'Stage total'] },
      [
        ...q.stages.map((s, i) => ({ cells: [String(i + 1), s.name, bpsPct(s.bps), rupees(parts[i]!), rupees(gstParts[i]!), rupees(parts[i]! + gstParts[i]!)] })),
        {
          cells: ['', 'Contract value', '100%', rupees(taxable), rupees(gstTotal), rupees(taxable + gstTotal)],
          strong: true,
        },
      ],
      { pad: 4.2 },
    );
    pen.y += 6;
    pen.y +=
      pen.text(`GST is billed as CGST and SGST at the rate in force on each bill date.${leadTier.roundOffPaise !== 0 ? ' The quoted total is rounded to the rupee.' : ''}`, {
        x: M.left,
        y: pen.y,
        width: CONTENT_W,
        size: 7.8,
        color: C.faint,
      }) + 20;
  }

  // ---- terms ------------------------------------------------------------------------------------
  {
    const terms = (q.terms?.trim() ? q.terms : DEFAULT_QUOTE_TERMS)
      .split('\n')
      .map((l) => l.replace(/^\s*(\d+[.)]|[-•])\s*/, '').trim())
      .filter(Boolean);
    const tw = CONTENT_W - 20;
    const first = terms[0] ? pen.measure(terms[0], tw, 9, 'regular', 2) : 0;
    pen.heading('Terms', first + 6);
    terms.forEach((t, i) => {
      const h = pen.measure(t, tw, 9, 'regular', 2);
      pen.ensure(h + 5);
      pen.text(`${i + 1}.`, { x: M.left, y: pen.y, size: 9, weight: 'semibold', color: C.bronze });
      pen.text(t, { x: M.left + 20, y: pen.y, width: tw, size: 9, color: C.body, lineGap: 2 });
      pen.y += h + 4;
    });
    pen.y += 14;
  }

  // ---- acceptance and signatures ----------------------------------------------------------------
  {
    const boxH = 100 + (many ? tiers.length * 16 + 4 : 0);
    pen.heading('Acceptance', boxH);
    const gap = 16;
    const w = (CONTENT_W - gap) / 2;
    const top = pen.y;
    pen.frame(M.left, top, w, boxH, C.border, 0.8, 4);
    pen.frame(M.left + w + gap, top, w, boxH, C.border, 0.8, 4);
    pen.text(`FOR ${company.name.toUpperCase()}`, { x: M.left + 14, y: top + 12, size: 7.5, weight: 'semibold', color: C.bronze, spacing: 1.3 });
    pen.line(M.left + 14, top + boxH - 46, M.left + w - 14, top + boxH - 46, C.ink, 0.8);
    pen.text('Authorised signatory', { x: M.left + 14, y: top + boxH - 40, size: 9, weight: 'semibold', color: C.ink });
    pen.text('Date', { x: M.left + 14, y: top + boxH - 24, size: 8.5, color: C.muted });

    const rx = M.left + w + gap;
    pen.text("CLIENT'S ACCEPTANCE", { x: rx + 14, y: top + 12, size: 7.5, weight: 'semibold', color: C.bronze, spacing: 1.3 });
    let y = top + 30;
    if (many) {
      pen.text(accepted ? 'Tier chosen' : 'Tick the tier you choose', { x: rx + 14, y, size: 8.5, color: C.muted });
      y += 16;
      for (const t of tiers) {
        pen.frame(rx + 14, y, 9, 9, C.ink, 0.8, 1.5);
        if (accepted === t.tier) pen.text('✓', { x: rx + 14.5, y: y - 1.5, size: 9, weight: 'bold', color: C.green });
        pen.text(`${t.label}  ·  ${rupees(t.totalPaise)} incl. GST`, { x: rx + 30, y: y - 0.5, size: 9, color: C.body });
        y += 16;
      }
    } else {
      pen.text(`${tiers[0]!.label}  ·  ${rupees(tiers[0]!.totalPaise)} incl. GST`, { x: rx + 14, y, size: 9, color: C.body });
    }
    pen.line(rx + 14, top + boxH - 46, rx + w - 14, top + boxH - 46, C.ink, 0.8);
    pen.text(q.lead.name, { x: rx + 14, y: top + boxH - 40, width: w - 28, size: 9, weight: 'semibold', color: C.ink });
    pen.text('Date', { x: rx + 14, y: top + boxH - 24, size: 8.5, color: C.muted });
    pen.y = top + boxH + 10;
  }

  // ---- every page: footer, page numbers, watermark ------------------------------------------------
  const mark = proposalWatermark(q, opts.today);
  const range = doc.bufferedPageRange();
  const total = range.count;
  const contact = [company.gstin && `GSTIN ${company.gstin}`, company.phone, company.email].filter(Boolean).join('   ·   ');
  const address = company.address?.trim() ? company.address.trim().replace(/\s*\n\s*/g, ', ') : '';
  for (let i = range.start; i < range.start + total; i++) {
    doc.switchToPage(i);
    const fy = PAGE.h - 46;
    pen.line(M.left, fy, M.left + CONTENT_W, fy, C.border, 0.6);
    const leftW = CONTENT_W - 80;
    pen.text(company.name + (address ? `  ·  ${address}` : ''), { x: M.left, y: fy + 8, width: leftW, size: 7.5, weight: 'medium', color: C.muted, lineGap: 0 });
    if (contact) pen.text(contact, { x: M.left, y: fy + 19, width: leftW, size: 7.5, color: C.faint, lineGap: 0 });
    pen.text(`Page ${i - range.start + 1} of ${total}`, { x: M.left, y: fy + 8, width: CONTENT_W, size: 7.5, weight: 'medium', color: C.muted, align: 'right' });
    if (mark) {
      doc.save();
      doc.rotate(-32, { origin: [PAGE.w / 2, PAGE.h / 2] });
      doc.fillOpacity(0.1);
      const size = 40;
      const mw = pen.widthOf(mark, size, 'bold', 2);
      pen.text(mark, { x: PAGE.w / 2 - mw / 2, y: PAGE.h / 2 - size * 0.6, size, weight: 'bold', color: C.watermark, spacing: 2 });
      doc.restore();
    }
  }
  doc.end();
  return done;
}

function colourFor(t: QuoteTier): string {
  return t === 'essential' ? C.ink : TIER_COLOUR[t];
}
