import { formatINR, tdsSectionLabel } from '@aghora/shared';
import { jsPDF } from 'jspdf';
import { autoTable } from 'jspdf-autotable';
import { bold, regular } from '../../assets/pdf-fonts/fonts';
import type { DocSettings } from '../../masterData';
import { fmtQty } from '../purchase/types';
import type { WoDetail } from './types';

const INK = '#0f172a';
const MUTED = '#64748b';
const RULE = '#e2e8f0';
const LEFT = 14;
const RIGHT = 196;

const date = (value: string) => new Date(`${value}T12:00:00+05:30`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
const clean = (value: string) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[\u2010-\u2015]/g, '-');

/**
 * Pass 9, 3.3: the issued work order as an A4 PDF for the contractor, with the print page's
 * facts (WoPrintPage): company, contractor, site, dates and the scope lines with quantities.
 * Rates, amounts, retention and TDS only when the office ticks "Include rates".
 */
export function buildWoPdf(wo: WoDetail, s: DocSettings, withRates: boolean): jsPDF {
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true, putOnlyUsedFonts: true });
  pdf.addFileToVFS('NotoSans-Regular.ttf', regular);
  pdf.addFont('NotoSans-Regular.ttf', 'NotoSans', 'normal');
  pdf.addFileToVFS('NotoSans-Bold.ttf', bold);
  pdf.addFont('NotoSans-Bold.ttf', 'NotoSans', 'bold');
  pdf.setProperties({ title: `Work order ${wo.docNo ?? ''}`, author: s.companyName, creator: 'Aghora Buildcon' });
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
  text('WORK ORDER', RIGHT, 18, 12, INK, 'bold', { align: 'right' });
  text(wo.docNo ?? '', RIGHT, 24, 10, INK, 'bold', { align: 'right' });
  text(`Date ${date(wo.woDate)}`, RIGHT, 29, 8.5, MUTED, 'normal', { align: 'right' });
  if (wo.startDate || wo.endDate) text(`${wo.startDate ? date(wo.startDate) : '—'} to ${wo.endDate ? date(wo.endDate) : '—'}`, RIGHT, 34, 8.5, MUTED, 'normal', { align: 'right' });
  y = Math.max(y, 38) + 4;
  pdf.setDrawColor(RULE).line(LEFT, y, RIGHT, y);
  y += 6;

  text('CONTRACTOR', LEFT, y, 7.5, MUTED, 'bold');
  text('SITE', 108, y, 7.5, MUTED, 'bold');
  const c = wo.contractor;
  const partyEnd = block([c.name, c.address ?? '', c.gstin ? `GSTIN ${c.gstin}` : '', c.pan ? `PAN ${c.pan}` : '', c.phone ?? ''], LEFT, y + 5, 88);
  const siteEnd = block([`${wo.site.code} ${wo.site.name}`, wo.site.siteAddress ?? ''], 108, y + 5, 88);
  y = Math.max(partyEnd, siteEnd) + 4;
  text(wo.title, LEFT, y, 10, INK, 'bold');
  y += 3;
  if (wo.scope) y = block([wo.scope], LEFT, y + 4, RIGHT - LEFT);

  autoTable(pdf, {
    startY: y + 3,
    margin: { left: LEFT, right: 210 - RIGHT },
    theme: 'plain',
    styles: { font: 'NotoSans', fontStyle: 'normal', fontSize: 8, cellPadding: 2, textColor: INK, lineColor: RULE, lineWidth: { bottom: 0.2 }, overflow: 'linebreak' },
    headStyles: { fillColor: INK, textColor: '#ffffff', fontStyle: 'bold' },
    columnStyles: { 0: { cellWidth: 8 }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' } },
    head: [withRates ? ['#', 'Work', 'Qty', 'Rate', 'Amount'] : ['#', 'Work', 'Qty']],
    body: wo.items.map((i, n) => [
      String(n + 1),
      clean(i.description),
      `${fmtQty(i.qty)} ${i.uom}`,
      ...(withRates ? [formatINR(i.ratePaise ?? 0), formatINR(i.amountPaise ?? 0)] : []),
    ]),
  });
  y = (pdf as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6;
  if (withRates) {
    text('Contract value (before GST)', 150, y, 9, INK, 'bold', { align: 'right' });
    text(formatINR(wo.valuePaise ?? 0), RIGHT, y, 9, INK, 'bold', { align: 'right' });
    y += 6;
    const terms = [
      `Retention: ${(wo.retentionBps ?? 0) / 100}% of the gross of each bill.`,
      (wo.advancePaise ?? 0) > 0 ? `Advance: ${formatINR(wo.advancePaise!)}, recovered at ${(wo.advanceRecoveryBps ?? 0) / 100}% of each bill.` : '',
      wo.tdsSection ? `TDS: ${tdsSectionLabel(wo.tdsSection)}, deducted from each bill.` : '',
    ];
    y = block(terms, LEFT, y, RIGHT - LEFT) + 2;
  }
  if (wo.milestones.length) {
    text('MILESTONES', LEFT, y + 2, 7.5, MUTED, 'bold');
    y = block(wo.milestones.map((m) => `${m.name}${m.dueDate ? `, by ${date(m.dueDate)}` : ''}`), LEFT, y + 7, RIGHT - LEFT) + 2;
  }
  if (wo.terms) {
    text('TERMS', LEFT, y + 2, 7.5, MUTED, 'bold');
    y = block([wo.terms], LEFT, y + 7, RIGHT - LEFT) + 4;
  }
  text(`For ${s.companyName}`, RIGHT, Math.min(y + 12, 280), 9, INK, 'bold', { align: 'right' });
  return pdf;
}

export const woPdfFilename = (wo: Pick<WoDetail, 'docNo' | 'id'>) => `${(wo.docNo ?? `WO-${wo.id.slice(0, 8)}`).replace(/[^a-zA-Z0-9-]/g, '-')}.pdf`;
