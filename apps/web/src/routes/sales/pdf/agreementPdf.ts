import {
  AGREEMENT_ITEM_LABEL,
  agreementAmounts,
  agreementLinePaise,
  bpsPct,
  formatINR,
  splitByStages,
  stagesTotalBps,
  TIER_LABEL,
  type AgreementDraft,
} from '@aghora/shared';
import { jsPDF } from 'jspdf';
import { autoTable, type UserOptions } from 'jspdf-autotable';
import { ApiError } from '../../../api';
import { bold, regular } from '../../../assets/pdf-fonts/fonts';
import { sqft, type QuoteDetail } from '../types';

const INK = '#172330';
const MUTED = '#526271';
const ACCENT = '#a66b20';
const RULE = '#d9e0e5';
const LEFT = 17;
const RIGHT = 193;
const WIDTH = RIGHT - LEFT;
const TOP = 35;
const BOTTOM = 264;
const BLANK = '____________________________';
const clean = (value: string) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[\u2010-\u2015]/g, '-');
const date = (value: string) => value ? new Date(`${value}T12:00:00+05:30`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : BLANK;
const filled = (value: string) => value.trim() || BLANK;

/** A printable copy of one saved negotiation revision. No signatures are created by this export. */
export async function buildAgreementPdf(quote: QuoteDetail, draft: AgreementDraft, revision: number, forSigning: boolean): Promise<jsPDF> {
  const client = quote.documentContacts?.client ?? quote.lead;
  const tier = quote.tiers.find(t => t.tier === draft.tier);
  if (!tier) throw new ApiError(422, 'AGREEMENT_TIER', 'The selected package is missing from this quotation. Refresh the agreement and try again.');
  if (forSigning && (quote.status !== 'posted' || quote.outcome !== 'accepted' || quote.acceptedTier !== draft.tier || quote.superseded)) {
    throw new ApiError(422, 'AGREEMENT_NOT_ACCEPTED', 'A signing copy requires the approved quotation and the client’s accepted package.');
  }
  if (stagesTotalBps(quote.stages) !== 10000) throw new ApiError(422, 'AGREEMENT_STAGES', 'The payment stages must total 100% before the agreement can be exported.');
  const amounts = agreementAmounts(tier.taxablePaise, quote.gstBps, draft.items);
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true, putOnlyUsedFonts: true });
  pdf.addFileToVFS('NotoSans-Regular.ttf', regular);
  pdf.addFont('NotoSans-Regular.ttf', 'NotoSans', 'normal');
  pdf.addFileToVFS('NotoSans-Bold.ttf', bold);
  pdf.addFont('NotoSans-Bold.ttf', 'NotoSans', 'bold');
  pdf.setFont('NotoSans', 'normal');
  const printed = [
    quote.docNo, client.name, client.phone, client.email,
    quote.siteLocation ?? client.location, ...Object.values(draft.details),
    ...draft.segments.flatMap(s => [s.title, s.text]),
    ...draft.items.flatMap(i => [i.description, i.unit]),
    ...tier.specs.flatMap(s => [s.label, s.value]),
    ...quote.extras.flatMap(e => [e.description, e.unit]),
    ...quote.floors.map(f => f.name), ...quote.stages.map(s => s.name),
  ];
  const font = pdf.getFont().metadata;
  for (const value of printed) {
    for (const character of clean(value ?? '')) {
      if (!/\s/u.test(character) && !font.characterToGlyph(character.codePointAt(0))) {
        throw new ApiError(422, 'PDF_FONT', `The PDF font cannot render “${character}”. Review the agreement text before downloading.`);
      }
    }
  }
  pdf.setProperties({
    title: `Home Construction Agreement - ${quote.docNo ?? 'Draft quotation'} - Revision ${revision}`,
    subject: `Prepared for ${client.name}`,
    author: 'Aghora Buildcon', creator: 'Aghora Buildcon',
  });
  let y = TOP;
  const text = (value: string, x: number, yy: number, size = 9, color = INK, weight: 'normal' | 'bold' = 'normal', options: Parameters<jsPDF['text']>[3] = {}) => {
    pdf.setFont('NotoSans', weight).setFontSize(size).setTextColor(color);
    pdf.text(clean(value), x, yy, options);
  };
  const newPage = () => { pdf.addPage(); y = TOP; };
  const ensure = (height: number) => { if (y + height > BOTTOM) newPage(); };
  const paragraph = (value: string, size = 9, color = INK) => {
    pdf.setFont('NotoSans', 'normal').setFontSize(size);
    const lines: string[] = pdf.splitTextToSize(clean(value), WIDTH);
    const step = size * 0.3528 * 1.45;
    for (const line of lines) {
      ensure(step);
      text(line, LEFT, y, size, color);
      y += step;
    }
    y += 3;
  };
  const heading = (value: string, size = 12) => {
    pdf.setFont('NotoSans', 'bold').setFontSize(size);
    const lines: string[] = pdf.splitTextToSize(clean(value), WIDTH);
    const step = size * 0.3528 * 1.25;
    ensure(lines.length * step + 10);
    for (const line of lines) {
      text(line, LEFT, y, size, INK, 'bold');
      y += step;
    }
    y += 3;
  };
  const table = (options: UserOptions) => {
    ensure(15);
    autoTable(pdf, {
      startY: y,
      margin: { top: TOP - 3, left: LEFT, right: 210 - RIGHT, bottom: 297 - BOTTOM },
      tableWidth: WIDTH, theme: 'plain',
      styles: { font: 'NotoSans', fontStyle: 'normal', fontSize: 8.5, cellPadding: 2.7, textColor: INK, lineColor: RULE, lineWidth: { bottom: 0.15 }, overflow: 'linebreak' },
      headStyles: { fillColor: INK, textColor: '#ffffff', fontStyle: 'bold', fontSize: 8, cellPadding: 3 },
      alternateRowStyles: { fillColor: '#f6f8fa' },
      rowPageBreak: 'avoid',
      ...options,
    });
    y = (pdf as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 7;
  };

  heading('Home Construction Agreement', 22);
  paragraph(`Made at ${filled(draft.details.place)} on ${date(draft.details.date)} between the parties below.`, 9, MUTED);
  table({
    body: [
      ['Agreement', filled(draft.details.number)],
      ['Client', `${client.name}\n${filled(draft.details.clientAddress)}\n${[client.phone, client.email].filter(Boolean).join(' | ')}`],
      ['Contractor', `Aghora Buildcon, a partnership firm\nAuthorised partner - ${filled(draft.details.partner)}\n${filled(draft.details.office)}\n${filled(draft.details.contact)}${draft.details.gstin ? `\nGSTIN ${draft.details.gstin}` : ''}`],
      ['Site and plot', filled(draft.details.site || quote.siteLocation || client.location || '')],
      ['Quotation', `${quote.docNo ?? 'Draft quotation'} | Version ${quote.version} | ${date(quote.quoteDate)}`],
      ['Selected package', TIER_LABEL[draft.tier]],
      ['Built-up area', `${sqft(quote.builtUpSqft)}\n${quote.floors.map(f => `${f.name} - ${sqft(f.areaSqft)}`).join('\n')}`],
      ['Signed drawings', filled(draft.details.drawings)],
    ],
    columnStyles: { 0: { cellWidth: 38, textColor: MUTED, fontStyle: 'bold' } },
  });
  heading('Contract price');
  table({
    body: [
      ['Construction rate per sq ft, before GST', formatINR(tier.ratePaise)],
      ['Construction value', formatINR(tier.constructionPaise)],
      ['Extras included in the quotation', formatINR(tier.extrasPaise)],
      ['Selected quotation value, before GST', formatINR(tier.taxablePaise)],
      ['Negotiated additions and credits', formatINR(amounts.adjustmentPaise)],
      ['Agreed value, before GST', formatINR(amounts.taxablePaise)],
      [`CGST ${bpsPct(quote.gstBps / 2)}`, formatINR(amounts.cgstPaise)],
      [`SGST ${bpsPct(quote.gstBps / 2)}`, formatINR(amounts.sgstPaise)],
      ...(amounts.roundOffPaise ? [['Round off', formatINR(amounts.roundOffPaise)]] : []),
      ['Total including GST', formatINR(amounts.totalPaise)],
    ],
    columnStyles: { 1: { cellWidth: 48, halign: 'right' } },
    didParseCell(data) {
      if (data.row.index === 5 || data.row.index === data.table.body.length - 1) {
        data.cell.styles.fontStyle = 'bold';
        data.cell.styles.fillColor = '#f5f1e8';
      }
    },
  });
  if (draft.items.length) {
    heading('Negotiated products and services');
    table({
      head: [['Item', 'Quantity', 'Agreed rate', 'Included allowance', 'Net change']],
      body: draft.items.map(item => [
        `${AGREEMENT_ITEM_LABEL[item.kind]}\n${item.description}`,
        `${Number(item.qty).toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${item.unit}`,
        formatINR(item.ratePaise),
        item.kind === 'upgrade' ? formatINR(item.allowancePaise) : '-',
        formatINR(agreementLinePaise(item)),
      ]),
      columnStyles: { 0: { cellWidth: 65 }, 1: { cellWidth: 22 }, 2: { cellWidth: 29, halign: 'right' }, 3: { cellWidth: 29, halign: 'right' }, 4: { cellWidth: 31, halign: 'right' } },
    });
    paragraph('Upgrade charges equal the agreed rate less the included allowance, multiplied by quantity. Credits reduce the contract value. All rates and changes above exclude GST.', 8, MUTED);
  }
  if (quote.extras.length) {
    heading('Extras already included');
    table({
      head: [['Description', 'Quantity', 'Amount before GST']],
      body: quote.extras.map(extra => [extra.description, `${Number(extra.qty).toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${extra.unit}`, formatINR(extra.amountPaise)]),
      columnStyles: { 0: { cellWidth: 102 }, 1: { cellWidth: 29 }, 2: { cellWidth: 45, halign: 'right' } },
    });
  }
  heading('Project particulars');
  table({
    body: [
      ['Designer', filled(draft.details.designer)],
      ['Structural engineer', filled(draft.details.engineer)],
      ['Construction period', draft.details.months ? `${draft.details.months} months` : BLANK],
      ['Recorded start date', date(draft.details.startDate)],
      ['Completion date', date(draft.details.completionDate)],
    ],
    columnStyles: { 0: { cellWidth: 48, textColor: MUTED, fontStyle: 'bold' } },
  });
  heading('Selected package specifications');
  table({
    head: [['Work', `${TIER_LABEL[draft.tier]} specification`]],
    body: tier.specs.map(spec => [spec.label, spec.value]),
    columnStyles: { 0: { cellWidth: 42, fontStyle: 'bold' } },
  });
  heading('Payment schedule');
  const parts = splitByStages(amounts.taxablePaise, quote.stages);
  table({
    head: [['Stage', 'Share', 'Amount before GST']],
    body: [
      ...quote.stages.map((stage, i) => [stage.name, bpsPct(stage.bps), formatINR(parts[i]!)]),
      ['Agreed value before GST', '100%', formatINR(amounts.taxablePaise)],
    ],
    columnStyles: { 0: { cellWidth: 105 }, 1: { cellWidth: 21, halign: 'right' }, 2: { cellWidth: 50, halign: 'right' } },
  });
  paragraph('Stage amounts include the negotiated additions and credits. Applicable GST is added to each invoice.', 8, MUTED);
  for (const [index, segment] of draft.segments.entries()) {
    heading(`${index + 1}. ${segment.title}`);
    paragraph(segment.text);
  }
  ensure(59);
  heading('Signatures');
  text('Client signature', LEFT, y, 9, INK, 'bold');
  text('For Aghora Buildcon', 112, y, 9, INK, 'bold');
  y += 19;
  pdf.setDrawColor(RULE).setLineWidth(0.3).line(LEFT, y, 96, y).line(112, y, RIGHT, y);
  y += 6;
  const signatureNames = [client.name, filled(draft.details.partner)];
  let nameHeight = 0;
  for (const [index, name] of signatureNames.entries()) {
    pdf.setFont('NotoSans', 'normal').setFontSize(8);
    const lines: string[] = pdf.splitTextToSize(clean(name), 79);
    text(lines.join('\n'), index === 0 ? LEFT : 112, y, 8);
    nameHeight = Math.max(nameHeight, lines.length * 8 * 0.3528 * 1.2);
  }
  y += nameHeight + 6;
  text('Date __________________', LEFT, y, 8, MUTED);
  text('Date __________________', 112, y, 8, MUTED);

  const pages = pdf.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    pdf.setPage(page);
    pdf.setFillColor(ACCENT).rect(0, 0, 210, 1.5, 'F');
    text('AGHORA BUILDCON', LEFT, 15, 11, INK, 'bold');
    text('Home construction', LEFT, 21, 8, MUTED);
    text(`Agreement revision ${revision}`, RIGHT, 15, 8, INK, 'bold', { align: 'right' });
    text(forSigning ? 'Home Construction Agreement' : 'Draft', RIGHT, 21, 8, MUTED, 'normal', { align: 'right' });
    pdf.setDrawColor(RULE).setLineWidth(0.25).line(LEFT, 27, RIGHT, 27).line(LEFT, 273, RIGHT, 273);
    text('Client initials __________', LEFT, 280, 7.5, MUTED);
    text('Aghora initials __________', 91, 280, 7.5, MUTED);
    text(`Page ${page} of ${pages}`, RIGHT, 280, 7.5, MUTED, 'normal', { align: 'right' });
    if (draft.details.gstin) {
      const gstin = `GSTIN ${draft.details.gstin}`;
      pdf.setFont('NotoSans', 'normal').setFontSize(7);
      if (pdf.getTextWidth(clean(gstin)) <= WIDTH) text(gstin, LEFT, 287, 7, MUTED);
    }
  }
  return pdf;
}

export function agreementPdfFilename(quote: Pick<QuoteDetail, 'docNo' | 'id' | 'version'>, revision: number): string {
  const reference = (quote.docNo ?? `Draft-${quote.id.slice(0, 8)}`).replace(/[^a-zA-Z0-9-]/g, '-');
  return `Aghora-Buildcon-Agreement-${reference}-v${quote.version}-r${revision}.pdf`;
}
