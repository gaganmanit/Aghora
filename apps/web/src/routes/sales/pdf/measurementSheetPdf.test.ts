import { describe, expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PAINT_LINE, sheet } from '../../works/worksFixtures';
import type { JobSheet } from '../../works/types';
import { buildMeasurementSheetPdf, measurementShareText, sheetFigures } from './measurementSheetPdf';

/** Pass 12, 1.5: the measurement sheet the client signs. Fictional names and rates. */
const COMPANY = { companyName: 'Aghora Buildcon', companyAddress: 'Plot 7, Shivaji Nagar, Bhopal 462016', companyGstin: '23AAAFA1234B1Z9' };
const verified = (): JobSheet =>
  sheet({ id: 'b1c9d3f2-0000-4000-8000-000000000001', docNo: 'JM/26-27/00004', status: 'posted', verifiedAt: '2026-12-24T10:00:00.000Z' });

async function readText(s: JobSheet, rates?: Map<string, number>) {
  const pdf = buildMeasurementSheetPdf(s, COMPANY, rates);
  const task = getDocument({ data: new Uint8Array(pdf.output('arraybuffer')), useSystemFonts: false });
  const parsed = await task.promise;
  const pages: string[] = [];
  for (let i = 1; i <= parsed.numPages; i++) {
    const content = await (await parsed.getPage(i)).getTextContent();
    pages.push(content.items.map((item) => ('str' in item ? item.str : '')).join(' '));
  }
  await task.destroy();
  return pages.join(' ');
}

describe('the measurement sheet PDF (Pass 12, 1.5)', () => {
  it('the totals equal the verified rows', async () => {
    const s = verified();
    const figures = sheetFigures(s);
    // 200 sq ft of wall less a 21 sq ft door: 179 this sheet, 1,079 to date of 1,450 agreed.
    expect(figures).toEqual([expect.objectContaining({ jobLineId: PAINT_LINE, thisQty: '179.000', toDateQty: '1079.000', agreedQty: '1450.000', rows: 2 })]);
    const text = await readText(s);
    for (const value of ['MEASUREMENT SHEET', 'JM/26-27/00004', 'Mrs A. Sharma (fictional)', '14 Kolar Road, Bhopal', 'Aghora Buildcon', 'GSTIN 23AAAFA1234B1Z9', 'Plot 7, Shivaji Nagar',
      'Interior paint', 'Bedroom 2', 'Bedroom 2 door', '20 × 10', '200', '-21', 'This sheet', '179', 'To date', '1,079', '1,450', 'Measured by', "Client's signature"]) {
      expect(text).toContain(value);
    }
  });

  it("a supervisor's sheet has no rate or ₹", async () => {
    const text = await readText(verified());
    expect(text).not.toContain('₹');
    expect(text).not.toMatch(/\brate\b|amount/i);
    expect(measurementShareText(verified())).toBe('Measurement JM/26-27/00004 for your work at 14 Kolar Road, Bhopal. Please check, sign and send back a photo.');
  });

  it('with rates, the amount is quantity times rate', async () => {
    const s = verified();
    const rates = new Map([[PAINT_LINE, 2_800]]);
    // 179 sq ft × ₹28 = ₹5,012.
    expect(sheetFigures(s, rates)[0]).toMatchObject({ ratePaise: 2_800, amountPaise: 501_200 });
    const text = await readText(s, rates);
    for (const value of ['Rate', 'Amount', '₹28.00', '₹5,012.00', 'Total this sheet']) expect(text).toContain(value);
    expect(text).toMatch(/excl\. GST/);
  });
});
