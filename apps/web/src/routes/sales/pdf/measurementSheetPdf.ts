import { formatINR, MEASURE_TYPE_OF_UNIT, qtyToMilli, TRADE_LABEL, TRADE_UNIT_LABEL } from '@aghora/shared';
import { jsPDF } from 'jspdf';
import { autoTable, type UserOptions } from 'jspdf-autotable';
import { bold, regular } from '../../../assets/pdf-fonts/fonts';
import { dimsText } from '../../contracts/parts';
import type { JobSheet } from '../../works/types';

/**
 * Pass 12, 1.5: the measurement sheet the client signs. The firm's name, address and GSTIN (as the
 * quotation's footer), the client and site, the sheet number and date, then each job line's rows and
 * its total this sheet and to date against the agreed quantity, then "Measured by" and "Client's
 * signature". With the office's rates (a map of job line to rate), rate and amount columns and a total
 * are added; a supervisor's sheet has none, because the body it is built from has no rate.
 *
 * Loaded with import() from the sheet's page, so jsPDF and the fonts stay in their own chunk.
 */

export interface SheetCompany {
  companyName: string;
  companyAddress: string;
  companyGstin: string | null;
}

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
const qty = (q: string) => Number(q).toLocaleString('en-IN', { maximumFractionDigits: 3 });

/** Each line's figures from the sheet's rows: this sheet, to date, agreed, and with rates the amount. */
export function sheetFigures(s: JobSheet, rates?: ReadonlyMap<string, number>) {
  return s.lines.map((l) => {
    const rows = s.rows.filter((r) => r.jobLineId === l.jobLineId);
    const thisMilli = rows.reduce((t, r) => t + qtyToMilli(r.qty), 0n);
    const ratePaise = rates?.get(l.jobLineId);
    return {
      jobLineId: l.jobLineId,
      lineNo: l.lineNo,
      rows: rows.length,
      thisQty: l.thisQty,
      toDateQty: l.toDateQty,
      agreedQty: l.agreedQty,
      /** The sheet's own rows add up to the line's figure. */
      matches: thisMilli === qtyToMilli(l.thisQty),
      ...(ratePaise !== undefined ? { ratePaise, amountPaise: Number((thisMilli * BigInt(ratePaise) + (thisMilli >= 0n ? 500n : -500n)) / 1000n) } : {}),
    };
  });
}

/** The WhatsApp text with the shared PDF. No rupee in it, whoever shares it. */
export const measurementShareText = (s: Pick<JobSheet, 'docNo' | 'siteAddress' | 'projectName'>) =>
  `Measurement ${s.docNo ?? 'draft'} for your work at ${s.siteAddress ?? s.projectName}. Please check, sign and send back a photo.`;

export const measurementSheetFilename = (s: Pick<JobSheet, 'docNo' | 'id'>) => `Measurement-${(s.docNo ?? `Draft-${s.id.slice(0, 8)}`).replace(/[^a-zA-Z0-9-]/g, '-')}.pdf`;

export function buildMeasurementSheetPdf(s: JobSheet, company: SheetCompany, rates?: ReadonlyMap<string, number>): jsPDF {
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true, putOnlyUsedFonts: true });
  pdf.addFileToVFS('NotoSans-Regular.ttf', regular);
  pdf.addFont('NotoSans-Regular.ttf', 'NotoSans', 'normal');
  pdf.addFileToVFS('NotoSans-Bold.ttf', bold);
  pdf.addFont('NotoSans-Bold.ttf', 'NotoSans', 'bold');
  pdf.setFont('NotoSans', 'normal');
  pdf.setProperties({ title: `Measurement sheet - ${s.docNo ?? 'Draft'}`, subject: `For ${s.clientName}`, author: company.companyName, creator: 'Aghora Buildcon' });
  const priced = !!rates && s.lines.some((l) => rates.has(l.jobLineId));
  const figures = sheetFigures(s, priced ? rates : undefined);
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
  const table = (options: UserOptions) => {
    autoTable(pdf, {
      startY: y,
      margin: { top: 38, right: 16, bottom: 23, left: 16 },
      tableWidth: WIDTH,
      theme: 'plain',
      styles: { font: 'NotoSans', fontStyle: 'normal', fontSize: 8, cellPadding: 2.2, textColor: INK, lineColor: RULE, lineWidth: { bottom: 0.2 }, overflow: 'linebreak' },
      headStyles: { fillColor: INK, textColor: '#ffffff', fontStyle: 'bold', fontSize: 8, cellPadding: 2.6 },
      rowPageBreak: 'avoid',
      ...options,
    });
    y = (pdf as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6;
  };

  text('MEASUREMENT SHEET', LEFT, y + 6, 10, BLUE, 'bold');
  y += 18;
  y = paragraph(`For ${s.clientName}`, LEFT, y, WIDTH, 16, INK, 'bold') + 2;
  table({
    body: [
      ['Site', s.siteAddress ?? `${s.projectCode} ${s.projectName}`],
      ['Job', `${s.bookingNo} | ${s.projectCode} ${s.projectName}`],
      ['Sheet', s.docNo ?? 'Draft, not verified'],
      ['Measured on', date(s.measuredOn)],
    ],
    columnStyles: { 0: { cellWidth: 34, textColor: MUTED, fontStyle: 'bold' } },
  });

  const cols = priced ? 7 : 5;
  const totalRow = (label: string, value: string, extra: string[] = []) => [
    { content: label, colSpan: 4, styles: { fontStyle: 'bold' as const, halign: 'right' as const, fillColor: '#f1f5f9' } },
    { content: value, styles: { fontStyle: 'bold' as const, halign: 'right' as const, fillColor: '#f1f5f9' } },
    ...extra.map((e) => ({ content: e, styles: { fontStyle: 'bold' as const, halign: 'right' as const, fillColor: '#f1f5f9' } })),
  ];
  let totalPaise = 0;
  const body = s.lines.flatMap((l) => {
    const f = figures.find((x) => x.jobLineId === l.jobLineId)!;
    const unit = TRADE_UNIT_LABEL[l.unit];
    const type = MEASURE_TYPE_OF_UNIT[l.unit];
    if (f.amountPaise !== undefined) totalPaise += f.amountPaise;
    const rows = s.rows.filter((r) => r.jobLineId === l.jobLineId);
    return [
      [{ content: `Line ${l.lineNo}. ${TRADE_LABEL[l.trade]}: ${clean(l.description)} (${unit})`, colSpan: cols, styles: { fontStyle: 'bold' as const, textColor: BLUE } }],
      ...rows.map((r, i) => [
        String(i + 1),
        `${r.deduction ? 'Less: ' : ''}${clean(r.place ?? '')}`,
        type === 'direct' || type === 'count' ? '' : dimsText(type, { ...r, nos: '1' }),
        r.nos && Number(r.nos) !== 1 ? qty(r.nos) : '1',
        { content: qty(r.qty), styles: { halign: 'right' as const } },
        ...(priced ? ['', ''] : []),
      ]),
      totalRow(
        'This sheet',
        `${qty(l.thisQty)} ${unit}`,
        priced ? [f.ratePaise !== undefined ? formatINR(f.ratePaise) : '', f.amountPaise !== undefined ? formatINR(f.amountPaise) : ''] : [],
      ),
      totalRow('To date, of agreed', `${qty(l.toDateQty)} of ${qty(l.agreedQty)} ${unit}`, priced ? ['', ''] : []),
    ];
  });
  table({
    head: [['No.', 'Place', 'Measured', 'Nos', 'Quantity', ...(priced ? ['Rate', 'Amount'] : [])]],
    body: [...body, ...(priced ? [totalRow('Total this sheet, excl. GST', '', ['', formatINR(totalPaise)])] : [])],
    columnStyles: priced
      ? { 0: { cellWidth: 10, textColor: MUTED }, 1: { cellWidth: 44 }, 2: { cellWidth: 28 }, 3: { cellWidth: 12 }, 4: { halign: 'right', cellWidth: 34 }, 5: { halign: 'right', cellWidth: 22 }, 6: { halign: 'right', cellWidth: 28 } }
      : { 0: { cellWidth: 10, textColor: MUTED }, 1: { cellWidth: 70 }, 2: { cellWidth: 40 }, 3: { cellWidth: 14 }, 4: { halign: 'right', cellWidth: 44 } },
  });
  if (s.note) y = paragraph(`Note: ${s.note}`, LEFT, y, WIDTH, 8.5, MUTED) + 4;
  if (priced) y = paragraph('Amounts are at the quoted rates, before GST. The bill is raised separately.', LEFT, y, WIDTH, 8, MUTED) + 4;

  if (y > BOTTOM - 40) {
    pdf.addPage();
    y = 40;
  }
  text('Measured by', LEFT, y + 3, 9, INK, 'bold');
  text("Client's signature", 112, y + 3, 9, INK, 'bold');
  pdf.setDrawColor(RULE).setLineWidth(0.3).line(LEFT, y + 23, 96, y + 23).line(112, y + 23, RIGHT, y + 23);
  text(`For ${company.companyName}`, LEFT, y + 28, 8, MUTED);
  const signY = paragraph(s.clientName, 112, y + 28, 82, 8, MUTED);
  paragraph('Date - __________', 112, signY + 2, 82, 8, MUTED);

  const gstin = company.companyGstin ? `GSTIN ${company.companyGstin}` : '';
  const footer = [company.companyAddress.replace(/\s+/g, ' ').trim(), gstin].filter(Boolean).join(' | ');
  const pages = pdf.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    pdf.setPage(i);
    pdf.setFillColor(AMBER).rect(0, 0, 210, 2, 'F');
    text(company.companyName, LEFT, 15, 13, INK, 'bold');
    text('Design and build | Turnkey construction', LEFT, 21, 8, MUTED);
    text(s.docNo ?? 'Draft', RIGHT, 14, 8, INK, 'bold', { align: 'right' });
    text(date(s.measuredOn), RIGHT, 20, 8, MUTED, 'normal', { align: 'right' });
    pdf.setDrawColor(RULE).setLineWidth(0.3).line(LEFT, 31, RIGHT, 31).line(LEFT, 279, RIGHT, 279);
    paragraph(footer, LEFT, 285, 137, 7, MUTED);
    text(`Page ${i} of ${pages}`, RIGHT, 285, 7, MUTED, 'normal', { align: 'right' });
  }
  return pdf;
}
