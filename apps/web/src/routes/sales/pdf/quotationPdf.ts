import { proposalTerms, specification } from '../proposal';
import { quotationDocumentContacts, quotationDocumentStatus } from '../quotationDocument';
import { ApiError } from '../../../api';
import { amountInWords, bpsPct, defectTermsLine, formatINR, QUOTE_TIERS, splitByStages, TIER_LABEL, TRADE_LABEL, TRADE_UNIT_LABEL, tradesOf, worksByTrade } from '@aghora/shared';
import { jsPDF } from 'jspdf';
import { autoTable, type UserOptions } from 'jspdf-autotable';
import { bold, regular } from '../../../assets/pdf-fonts/fonts';
import type { DocSettings } from '../../../masterData';
import { isWorksQuote, sqft, type QuoteDetail } from '../types';

const INK = '#0f172a';
const MUTED = '#64748b';
const BLUE = '#1d4ed8';
const AMBER = '#f59e0b';
const RULE = '#e2e8f0';
const LEFT = 16;
const RIGHT = 194;
const WIDTH = RIGHT - LEFT;
const BOTTOM = 274;

const date = (value: string) => new Date(`${value}T12:00:00+05:30`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
const clean = (value: string) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[\u2010-\u2015]/g, '-');

/** Draws from the saved quotation amounts and snapshots; never re-prices a customer document. */
export function buildQuotationPdf(quote: QuoteDetail, settings: DocSettings, today: string): jsPDF {
  const { client, company } = quotationDocumentContacts(quote, settings);
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true, putOnlyUsedFonts: true });
  pdf.addFileToVFS('NotoSans-Regular.ttf', regular);
  pdf.addFont('NotoSans-Regular.ttf', 'NotoSans', 'normal');
  pdf.addFileToVFS('NotoSans-Bold.ttf', bold);
  pdf.addFont('NotoSans-Bold.ttf', 'NotoSans', 'bold');
  pdf.setFont('NotoSans', 'normal');
  // jsPDF otherwise drops characters missing from the embedded font without warning.
  // Check only customer-facing strings. Internal notes must never block or enter the PDF.
  const font = pdf.getFont().metadata;
  const printed = [
    company.companyName, company.companyAddress, company.companyGstin, quote.docNo,
    client.name, client.phone, client.email, quote.siteLocation ?? client.location,
    quote.plotDimensions, quote.facing, quote.terms, ...quote.floors.map(f => f.name),
    ...quote.stages.map(s => s.name), ...quote.extras.flatMap(e => [e.description, e.unit]),
    ...quote.tiers.flatMap(t => t.specs.flatMap(s => [s.label, s.value])),
    // Pass 11, 2b.7: a works quotation prints each line's description.
    ...(quote.lines ?? []).map(l => l.description),
  ];
  for (const value of printed) {
    for (const character of clean(value ?? '')) {
      if (!/\s/u.test(character) && !font.characterToGlyph(character.codePointAt(0))) {
        throw new ApiError(422, 'PDF_FONT', `The PDF font cannot render “${character}”. No file was saved. Review the text in the quotation preview.`);
      }
    }
  }
  const works = isWorksQuote(quote) ? quote.works : null;
  pdf.setProperties({ title: `${works ? 'Quotation for works' : 'Construction proposal'} - ${quote.docNo ?? 'Draft'} - Version ${quote.version}`, subject: `Prepared for ${client.name}`, author: company.companyName, creator: 'Aghora Buildcon' });
  const ref = quote.docNo ?? 'Draft quotation';
  const tiers = QUOTE_TIERS.flatMap((tier) => quote.tiers.filter((t) => t.tier === tier));
  const selected = tiers.find((t) => t.tier === quote.acceptedTier);
  const status = quotationDocumentStatus(quote, today);
  let y = 40;
  const text = (value: string, x: number, yy: number, size = 9, color = INK, weight: 'normal' | 'bold' = 'normal', opts: Parameters<jsPDF['text']>[3] = {}) => {
    pdf.setFont('NotoSans', weight).setFontSize(size).setTextColor(color);
    pdf.text(clean(value), x, yy, opts);
  };
  const paragraph = (value: string, x: number, yy: number, width: number, size = 9, color = INK, weight: 'normal' | 'bold' = 'normal') => {
    pdf.setFont('NotoSans', weight).setFontSize(size).setTextColor(color);
    const lines: string[] = pdf.splitTextToSize(clean(value), width);
    pdf.text(lines, x, yy, { lineHeightFactor: 1.45 });
    return yy + lines.length * size * 0.3528 * 1.45;
  };
  const newPage = () => { pdf.addPage(); y = 40; };
  const heading = (title: string, note?: string) => {
    if (y > BOTTOM - 25) newPage();
    text(title, LEFT, y, 15, INK, 'bold');
    y += 7;
    if (note) y = paragraph(note, LEFT, y, WIDTH, 9, MUTED) + 3;
  };
  const table = (options: UserOptions) => {
    autoTable(pdf, {
      startY: y,
      margin: { top: 38, right: 16, bottom: 23, left: 16 },
      tableWidth: WIDTH,
      theme: 'plain',
      styles: { font: 'NotoSans', fontStyle: 'normal', fontSize: 8, cellPadding: 2.5, textColor: INK, lineColor: RULE, lineWidth: { bottom: 0.2 }, overflow: 'linebreak' },
      headStyles: { fillColor: INK, textColor: '#ffffff', fontStyle: 'bold', fontSize: 8, cellPadding: 3 },
      alternateRowStyles: { fillColor: '#f8fafc' },
      rowPageBreak: 'avoid',
      ...options,
    });
    y = (pdf as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 7;
  };
  const tierHeads = tiers.map((t) => TIER_LABEL[t.tier]);
  const numericColumns = Object.fromEntries(tiers.map((_, i) => [i + 1, { halign: 'right' as const, cellWidth: 43 }]));

  if (works) {
    // Pass 11, 2b.7: a priced bill of quantities, grouped by trade. Never our cost, the list rate or the margin.
    // Pass 13, 2.1: optional lines print after the total, under their own heading, never in it.
    const all = quote.lines ?? [];
    const lines = all.filter((l) => !l.optional);
    const options = all.filter((l) => l.optional);
    const trades = tradesOf(lines).map((t) => TRADE_LABEL[t]);
    text('QUOTATION FOR WORKS', LEFT, y + 8, 10, BLUE, 'bold');
    y += 22;
    y = paragraph(`Prepared for ${client.name}`, LEFT, y, WIDTH, 20, INK, 'bold') + 3;
    y = paragraph(`${trades.join(', ')} at ${quote.siteLocation ?? client.location ?? 'your site'}.`, LEFT, y, WIDTH, 10, MUTED) + 6;
    table({
      body: [
        ['Client', `${client.name}\n${[client.phone, client.email].filter(Boolean).join(' | ')}`],
        ['Site', quote.siteLocation ?? client.location ?? 'Not specified'],
        ['Work', `${trades.length} ${trades.length === 1 ? 'trade' : 'trades'}, ${lines.length} ${lines.length === 1 ? 'line' : 'lines'}`],
        ['Quotation date', date(quote.quoteDate)],
        ['Valid until', date(quote.validUntil)],
        [{ content: 'Total, incl. GST', styles: { fontStyle: 'bold' } }, { content: formatINR(works.totalPaise), styles: { fontStyle: 'bold', textColor: BLUE, fontSize: 11 } }],
      ],
      columnStyles: { 0: { cellWidth: 39, textColor: MUTED, fontStyle: 'bold' } },
    });
    heading('Bill of quantities', 'Rates exclude GST. Quantities are as estimated; work is measured on site and billed at these rates.');
    let n = 0;
    const subtotal = (label: string, amount: number, fill = '#f1f5f9') => [
      { content: label, colSpan: 5, styles: { fontStyle: 'bold' as const, halign: 'right' as const, fillColor: fill } },
      { content: formatINR(amount), styles: { fontStyle: 'bold' as const, halign: 'right' as const, fillColor: fill } },
    ];
    table({
      head: [['No.', 'Work', 'Quantity', 'Unit', 'Rate', 'Amount']],
      body: [
        ...worksByTrade(lines).flatMap((g) => [
          [{ content: TRADE_LABEL[g.trade], colSpan: 6, styles: { fontStyle: 'bold' as const, textColor: BLUE, fillColor: '#ffffff' } }],
          ...g.lines.map((l) => [String(++n), clean(l.description), Number(l.qty).toLocaleString('en-IN'), TRADE_UNIT_LABEL[l.unit], formatINR(l.ratePaise), formatINR(l.amountPaise)]),
          subtotal(`Subtotal, ${TRADE_LABEL[g.trade]}`, g.subtotalPaise),
        ]),
        subtotal('Total, excl. GST', works.taxablePaise, '#e2e8f0'),
        subtotal(`CGST ${bpsPct(quote.gstBps / 2)}`, works.cgstPaise, '#ffffff'),
        subtotal(`SGST ${bpsPct(quote.gstBps / 2)}`, works.sgstPaise, '#ffffff'),
        ...(works.roundOffPaise !== 0 ? [subtotal('Round off', works.roundOffPaise, '#ffffff')] : []),
        subtotal('Total, incl. GST', works.totalPaise, '#eff6ff'),
      ],
      alternateRowStyles: {},
      columnStyles: { 0: { cellWidth: 10, textColor: MUTED }, 1: { cellWidth: 70 }, 2: { halign: 'right', cellWidth: 22 }, 3: { cellWidth: 16 }, 4: { halign: 'right', cellWidth: 28 }, 5: { halign: 'right', cellWidth: 32 } },
    });
    y = paragraph(`${amountInWords(works.totalPaise)} including GST.`, LEFT, y - 3, WIDTH, 9, MUTED) + 6;
    if (options.length) {
      heading('Optional, not included unless you ask', 'These are not in the total above. Tell us which you want; GST is added on what you take.');
      table({
        head: [['No.', 'Work', 'Quantity', 'Unit', 'Rate', 'Amount']],
        body: [
          ...options.map((l, i) => [`O${i + 1}`, clean(`${TRADE_LABEL[l.trade]}: ${l.description}`), Number(l.qty).toLocaleString('en-IN'), TRADE_UNIT_LABEL[l.unit], formatINR(l.ratePaise), formatINR(l.amountPaise)]),
          [{ content: 'Optional, excl. GST', colSpan: 5, styles: { fontStyle: 'bold' as const, halign: 'right' as const, fillColor: '#fffbeb' } }, { content: formatINR(options.reduce((s, l) => s + l.amountPaise, 0)), styles: { fontStyle: 'bold' as const, halign: 'right' as const, fillColor: '#fffbeb' } }],
        ],
        alternateRowStyles: {},
        columnStyles: { 0: { cellWidth: 10, textColor: MUTED }, 1: { cellWidth: 70 }, 2: { halign: 'right', cellWidth: 22 }, 3: { cellWidth: 16 }, 4: { halign: 'right', cellWidth: 28 }, 5: { halign: 'right', cellWidth: 32 } },
      });
    }
    heading('Payment stages', 'Stage amounts are the total before GST. GST is added to each stage bill.');
    const split = splitByStages(works.taxablePaise, quote.stages);
    table({
      head: [['Stage', 'Share', 'Amount']],
      body: [
        ...quote.stages.map((s, i) => [clean(`${i + 1}. ${s.name}`), bpsPct(s.bps), formatINR(split[i]!)]),
        [{ content: 'Total, excl. GST', styles: { fontStyle: 'bold' } }, '100%', { content: formatINR(works.taxablePaise), styles: { fontStyle: 'bold' } }],
      ],
      columnStyles: { 1: { halign: 'right', cellWidth: 30 }, 2: { halign: 'right', cellWidth: 45 } },
    });
  } else {
  // Cover. Cards and details flow from the actual client name and site length.
  text('CONSTRUCTION PROPOSAL', LEFT, y + 8, 10, BLUE, 'bold');
  y += 26;
  y = paragraph('Your home,\nbuilt with care.', LEFT, y, WIDTH, 32, INK, 'bold') + 7;
  y = paragraph(`Prepared for ${client.name}`, LEFT, y, WIDTH, 13, INK, 'bold') + 2;
  y = paragraph(`Compare construction packages for ${sqft(quote.builtUpSqft)} at ${quote.siteLocation ?? client.location ?? 'your proposed site'}.`, LEFT, y, WIDTH, 10, MUTED) + 8;
  table({
    head: [['Package', 'Rate / sq ft, excl. GST', 'Total, incl. GST']],
    body: tiers.map((t) => [
      `${TIER_LABEL[t.tier]}${selected?.tier === t.tier ? '\nSelected by client' : ''}`,
      formatINR(t.ratePaise),
      { content: formatINR(t.totalPaise), styles: { fontStyle: 'bold', textColor: BLUE } },
    ]),
    columnStyles: { 0: { cellWidth: 62, fontStyle: 'bold' }, 1: { halign: 'right' }, 2: { halign: 'right' } },
    styles: { font: 'NotoSans', fontSize: 11, cellPadding: 5, textColor: INK, lineColor: RULE, lineWidth: { bottom: 0.2 } },
  });
  table({
    body: [
      ['Client', `${client.name}\n${[client.phone, client.email].filter(Boolean).join(' | ')}`],
      ['Site', [quote.siteLocation ?? client.location, quote.plotDimensions, quote.facing ? `${quote.facing} facing` : null].filter(Boolean).join(' | ') || 'Not specified'],
      ['Built-up area', `${sqft(quote.builtUpSqft)}\n${quote.floors.map((f) => `${f.name} - ${sqft(f.areaSqft)}`).join('\n')}`],
      ...(quote.plotAreaSqft ? [['Plot area', sqft(quote.plotAreaSqft)]] : []),
      ['Quotation date', date(quote.quoteDate)],
      ['Valid until', date(quote.validUntil)],
    ],
    columnStyles: { 0: { cellWidth: 39, textColor: MUTED, fontStyle: 'bold' } },
  });
  y = paragraph('This proposal includes the package comparison, construction specifications, payment stages and agreed terms.', LEFT, y, WIDTH, 9, MUTED);

  newPage();
  heading('Your investment', 'All amounts are in Indian rupees. Package rates exclude GST. The totals below include GST and the listed extras.');
  table({
    head: [['Price comparison', ...tierHeads]],
    body: [
      ['Rate per sq ft', ...tiers.map((t) => formatINR(t.ratePaise))],
      [`Construction (${sqft(quote.builtUpSqft)})`, ...tiers.map((t) => formatINR(t.constructionPaise))],
      ...(quote.extras.length ? [['Extras', ...tiers.map((t) => formatINR(t.extrasPaise))]] : []),
      ['Contract value, excl. GST', ...tiers.map((t) => formatINR(t.taxablePaise))],
      [`CGST ${bpsPct(quote.gstBps / 2)}`, ...tiers.map((t) => formatINR(t.cgstPaise))],
      [`SGST ${bpsPct(quote.gstBps / 2)}`, ...tiers.map((t) => formatINR(t.sgstPaise))],
      ...(tiers.some((t) => t.roundOffPaise !== 0) ? [['Round off', ...tiers.map((t) => formatINR(t.roundOffPaise))]] : []),
      ['Total, incl. GST', ...tiers.map((t) => formatINR(t.totalPaise))],
    ],
    columnStyles: numericColumns,
    didParseCell: (data) => {
      if (data.section === 'body' && (data.row.index === data.table.body.length - 1 || data.row.cells[0]?.text.join(' ') === 'Contract value, excl. GST')) {
        data.cell.styles.fontStyle = 'bold';
        if (data.row.index === data.table.body.length - 1) { data.cell.styles.fillColor = '#eff6ff'; data.cell.styles.textColor = BLUE; }
      }
    },
  });
  if (quote.extras.length) {
    heading('Extras included in every package');
    table({
      head: [['Description', 'Quantity', 'Rate', 'Amount']],
      body: quote.extras.map((e) => [clean(e.description), `${Number(e.qty).toLocaleString('en-IN')} ${e.unit}`, formatINR(e.ratePaise), formatINR(e.amountPaise)]),
      columnStyles: { 0: { cellWidth: 77 }, 1: { halign: 'right', cellWidth: 29 }, 2: { halign: 'right', cellWidth: 36 }, 3: { halign: 'right', cellWidth: 36 } },
    });
  }
  heading('Construction specifications', 'Materials, finishes and installation included in each package.');
  const labels = [...new Set(tiers.flatMap((t) => t.specs.map((s) => s.label)))];
  table({
    head: [['Specification', ...tierHeads]],
    body: labels.map((label) => [clean(label), ...tiers.map((t) => clean(specification(t.specs, label)))]),
    columnStyles: { 0: { cellWidth: 34, fontStyle: 'bold' }, ...Object.fromEntries(tiers.map((_, i) => [i + 1, { cellWidth: (WIDTH - 34) / tiers.length }])) },
    styles: { font: 'NotoSans', fontSize: 8, cellPadding: 2.5, textColor: INK, lineColor: RULE, lineWidth: { bottom: 0.2 }, overflow: 'linebreak' },
  });

  newPage();
  heading('Payment stages', 'Stage amounts are the contract value before GST. GST is added to each stage bill.');
  const splits = tiers.map((t) => splitByStages(t.taxablePaise, quote.stages));
  table({
    head: [['Stage / share', ...tierHeads]],
    body: [
      ...quote.stages.map((s, i) => [clean(`${i + 1}. ${s.name}\n${bpsPct(s.bps)}`), ...tiers.map((_, ti) => formatINR(splits[ti]![i]!))]),
      ['Contract value - 100%', ...tiers.map((t) => formatINR(t.taxablePaise))],
    ],
    columnStyles: numericColumns,
  });
  if (selected) {
    if (y > BOTTOM - 30) newPage();
    text(`Selected by client - ${TIER_LABEL[selected.tier]}`, LEFT, y, 10, BLUE, 'bold');
    y = paragraph(`${amountInWords(selected.totalPaise)} including GST.`, LEFT, y + 6, WIDTH, 9, MUTED) + 7;
  }
  }
  newPage();
  heading('Terms', works ? 'Please read these terms with the bill of quantities and payment schedule.' : 'Please read these terms with the package specifications and payment schedule.');
  // Pass 12, 3.11: a works quotation prints its defect repair period (one made before Pass 12 prints none).
  const defect = works ? defectTermsLine((quote as { defectMonths?: number | null }).defectMonths) : null;
  const terms = [...proposalTerms(quote.terms, !!works), ...(defect ? [defect] : [])].map(clean);
  table({
    body: terms.map((line, i) => [`${i + 1}.`, line]),
    columnStyles: { 0: { cellWidth: 9, textColor: MUTED }, 1: { cellWidth: WIDTH - 9 } },
    alternateRowStyles: {},
    styles: { font: 'NotoSans', fontSize: 8.5, cellPadding: { top: 2, bottom: 2, left: 0, right: 1 }, textColor: INK, lineWidth: 0 },
  });
  // The footer has room for three lines. Flow a long address with the terms so the
  // registration number stays visible on every page, including on printed copies.
  const gstin = company.companyGstin ? `GSTIN ${company.companyGstin}` : '';
  const address = company.companyAddress.replace(/\s+/g, ' ').trim();
  let footer = [address, gstin].filter(Boolean).join(' | ');
  pdf.setFont('NotoSans', 'normal').setFontSize(7);
  if (pdf.splitTextToSize(clean(footer), 137).length > 3) {
    table({
      body: [['Company address', address]],
      columnStyles: { 0: { cellWidth: 39, textColor: MUTED, fontStyle: 'bold' } },
    });
    footer = gstin;
  }
  if (y > BOTTOM - 43) newPage();
  text(`For ${company.companyName}`, LEFT, y + 3, 9, INK, 'bold');
  text('Accepted by the client', 112, y + 3, 9, INK, 'bold');
  pdf.setDrawColor(RULE).setLineWidth(0.3).line(LEFT, y + 23, 96, y + 23).line(112, y + 23, RIGHT, y + 23);
  text('Authorised signatory', LEFT, y + 28, 8, MUTED);
  const signatureY = paragraph(client.name, 112, y + 28, 82, 8, MUTED);
  paragraph(works ? 'Date - __________' : `Package - ${selected ? TIER_LABEL[selected.tier] : '________________'}   Date - __________`, 112, signatureY + 2, 82, 8, MUTED);

  // Add the actual page count once the content has finished flowing.
  const pageCount = pdf.getNumberOfPages();
  for (let i = 1; i <= pageCount; i++) {
    pdf.setPage(i);
    pdf.setFillColor(AMBER).rect(0, 0, 210, 2, 'F');
    text(company.companyName, LEFT, 15, 13, INK, 'bold');
    text('Design and build | Turnkey construction', LEFT, 21, 8, MUTED);
    text(ref, RIGHT, 14, 8, INK, 'bold', { align: 'right' });
    text(`Version ${quote.version}`, RIGHT, 20, 8, MUTED, 'normal', { align: 'right' });
    if (status) text(status, RIGHT, 28, 8, '#b91c1c', 'bold', { align: 'right' });
    pdf.setDrawColor(RULE).setLineWidth(0.3).line(LEFT, 31, RIGHT, 31).line(LEFT, 279, RIGHT, 279);
    paragraph(footer, LEFT, 285, 137, 7, MUTED);
    text(`Page ${i} of ${pageCount}`, RIGHT, 285, 7, MUTED, 'normal', { align: 'right' });
  }
  return pdf;
}

export function quotationPdfFilename(quote: Pick<QuoteDetail, 'docNo' | 'id' | 'version'>): string {
  return `Aghora-Buildcon-${(quote.docNo ?? `Draft-${quote.id.slice(0, 8)}`).replace(/[^a-zA-Z0-9-]/g, '-')}-v${quote.version}.pdf`;
}
