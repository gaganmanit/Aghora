import { amountInWords, formatINR } from '@aghora/shared';
import { jsPDF } from 'jspdf';
import { autoTable } from 'jspdf-autotable';
import { bold, regular } from '../../assets/pdf-fonts/fonts';
import type { DocSettings } from '../../masterData';
import { stateLabel } from '../../states';
import { fmtQty, type PoDetail } from './types';

const INK = '#0f172a';
const MUTED = '#64748b';
const RULE = '#e2e8f0';
const LEFT = 14;
const RIGHT = 196;

const date = (value: string) => new Date(`${value}T12:00:00+05:30`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
const clean = (value: string) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[\u2010-\u2015]/g, '-');

/**
 * Pass 9, 1.7: the issued purchase order as an A4 PDF, with the same facts as the print page
 * (PoPrintPage): company, vendor, site, lines with rate and GST, totals and terms. It is the
 * file shared with the supplier; the WhatsApp message itself carries no rate.
 */
export function buildPoPdf(po: PoDetail, s: DocSettings): jsPDF {
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true, putOnlyUsedFonts: true });
  pdf.addFileToVFS('NotoSans-Regular.ttf', regular);
  pdf.addFont('NotoSans-Regular.ttf', 'NotoSans', 'normal');
  pdf.addFileToVFS('NotoSans-Bold.ttf', bold);
  pdf.addFont('NotoSans-Bold.ttf', 'NotoSans', 'bold');
  pdf.setProperties({ title: `Purchase order ${po.docNo ?? ''}`, author: s.companyName, creator: 'Aghora Buildcon' });
  const text = (value: string, x: number, y: number, size = 9, color = INK, weight: 'normal' | 'bold' = 'normal', opts: Parameters<jsPDF['text']>[3] = {}) => {
    pdf.setFont('NotoSans', weight).setFontSize(size).setTextColor(color);
    pdf.text(clean(value), x, y, opts);
  };
  const block = (lines: string[], x: number, y: number, width: number) => {
    pdf.setFont('NotoSans', 'normal').setFontSize(8.5).setTextColor(INK);
    const wrapped = pdf.splitTextToSize(clean(lines.filter(Boolean).join('\n')), width) as string[];
    pdf.text(wrapped, x, y);
    return y + wrapped.length * 4;
  };

  text(s.companyName, LEFT, 18, 14, INK, 'bold');
  let y = block([s.companyAddress, s.companyGstin ? `GSTIN ${s.companyGstin}` : ''], LEFT, 24, 100);
  text('PURCHASE ORDER', RIGHT, 18, 12, INK, 'bold', { align: 'right' });
  text(po.docNo ?? '', RIGHT, 24, 10, INK, 'bold', { align: 'right' });
  text(`Date ${date(po.poDate)}`, RIGHT, 29, 8.5, MUTED, 'normal', { align: 'right' });
  if (po.expectedDate) text(`Deliver by ${date(po.expectedDate)}`, RIGHT, 34, 8.5, MUTED, 'normal', { align: 'right' });
  y = Math.max(y, 38) + 4;
  pdf.setDrawColor(RULE).line(LEFT, y, RIGHT, y);
  y += 6;

  text('TO', LEFT, y, 7.5, MUTED, 'bold');
  text('DELIVER AT', 108, y, 7.5, MUTED, 'bold');
  const v = po.vendor;
  const vendorEnd = block([v.name, v.tradeName ?? '', v.address ?? '', v.gstin ? `GSTIN ${v.gstin}` : '', v.phone ?? ''], LEFT, y + 5, 88);
  const siteEnd = block([`${po.site.code} ${po.site.name}`, po.site.siteAddress ?? '', `Place of supply: ${stateLabel(po.placeOfSupply)}`], 108, y + 5, 88);
  y = Math.max(vendorEnd, siteEnd) + 4;

  const tax = (l: PoDetail['lines'][number]) => (l.cgstPaise ?? 0) + (l.sgstPaise ?? 0) + (l.igstPaise ?? 0);
  autoTable(pdf, {
    startY: y,
    margin: { left: LEFT, right: 210 - RIGHT },
    theme: 'plain',
    styles: { font: 'NotoSans', fontStyle: 'normal', fontSize: 8, cellPadding: 2, textColor: INK, lineColor: RULE, lineWidth: { bottom: 0.2 }, overflow: 'linebreak' },
    headStyles: { fillColor: INK, textColor: '#ffffff', fontStyle: 'bold' },
    columnStyles: { 0: { cellWidth: 8 }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' } },
    head: [['#', 'Item', 'Qty', 'Rate', 'Taxable', 'GST', 'Amount']],
    body: po.lines.map((l, i) => [
      String(i + 1),
      clean(`${l.description}${l.hsnSac ? `\nHSN ${l.hsnSac}` : ''}`),
      `${fmtQty(l.qty)} ${l.unit}`,
      formatINR(l.ratePaise ?? 0),
      formatINR(l.taxablePaise ?? 0),
      `${(l.gstBps / 100).toString()}%\n${formatINR(tax(l))}`,
      formatINR((l.taxablePaise ?? 0) + tax(l)),
    ]),
  });
  y = (pdf as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6;

  const rows: Array<[string, number]> = [
    ['Taxable value', po.taxablePaise ?? 0],
    ...(po.interState ? [['IGST', po.igstPaise ?? 0] as [string, number]] : [['CGST', po.cgstPaise ?? 0] as [string, number], ['SGST', po.sgstPaise ?? 0] as [string, number]]),
    ['Round off', po.roundOffPaise ?? 0],
  ];
  for (const [label, paise] of rows) {
    text(label, 150, y, 8.5, MUTED, 'normal', { align: 'right' });
    text(formatINR(paise), RIGHT, y, 8.5, INK, 'normal', { align: 'right' });
    y += 5;
  }
  text('Order total', 150, y + 1, 10, INK, 'bold', { align: 'right' });
  text(formatINR(po.totalPaise ?? 0), RIGHT, y + 1, 10, INK, 'bold', { align: 'right' });
  y += 7;
  y = block([amountInWords(po.totalPaise ?? 0)], LEFT, y, RIGHT - LEFT) + 4;
  if (po.terms) {
    text('TERMS', LEFT, y, 7.5, MUTED, 'bold');
    y = block([po.terms], LEFT, y + 5, RIGHT - LEFT) + 4;
  }
  text(`For ${s.companyName}`, RIGHT, Math.min(y + 12, 280), 9, INK, 'bold', { align: 'right' });
  return pdf;
}

export const poPdfFilename = (po: Pick<PoDetail, 'docNo' | 'id'>) => `${(po.docNo ?? `PO-${po.id.slice(0, 8)}`).replace(/[^a-zA-Z0-9-]/g, '-')}.pdf`;
