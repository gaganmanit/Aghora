import { describe, expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { QuoteDetail, QuoteLine } from '../types';
import { buildQuotationPdf } from './quotationPdf';
import { sampleQuotation, sampleSettings } from './quotationPdf.fixture';

/** Pass 11, 2b.7: a works quotation's PDF is a priced bill of quantities. Fictional names and rates. */
const line = (p: Partial<QuoteLine>): QuoteLine => ({
  lineNo: 1, tradeRateId: null, trade: 'painting', description: 'Plastic emulsion, 2 coats on putty', unit: 'sqft', qty: '1200.000',
  ratePaise: 2_800, listRatePaise: 3_100, sac: '9954', gstBps: 1800, amountPaise: 3_360_000, ...p,
});
function worksQuote(lines: QuoteLine[], totals: NonNullable<QuoteDetail['works']>): QuoteDetail {
  return sampleQuotation({
    kind: 'works', lines, works: totals, floors: [], tiers: [], extras: [], builtUpSqft: '0', plotAreaSqft: null, plotDimensions: null, facing: null,
    acceptedTier: null, outcome: null, stages: [{ name: 'Start of work', bps: 5000 }, { name: 'On completion', bps: 5000 }],
  });
}
async function readText(quote: QuoteDetail) {
  const pdf = buildQuotationPdf(quote, sampleSettings, '2026-12-25');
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

describe('a works quotation PDF (Pass 11, 2b.7)', () => {
  it('a works PDF lists each line with rate and amount, the GST and the total', async () => {
    const text = await readText(worksQuote([line({})], { taxablePaise: 3_360_000, cgstPaise: 302_400, sgstPaise: 302_400, roundOffPaise: 0, totalPaise: 3_964_800 }));
    for (const value of ['QUOTATION FOR WORKS', 'Bill of quantities', 'Painting', 'Plastic emulsion, 2 coats on putty', '1,200', 'sq ft', '₹28.00', '₹33,600.00',
      'CGST 9%', 'SGST 9%', '₹3,024.00', '₹39,648.00', 'Start of work', '₹16,800.00', 'civil labour contract']) expect(text).toContain(value);
    // No built-up area, tiers or packages on a works quotation.
    for (const value of ['Built-up area', 'Package', 'Essential', 'Construction specifications']) expect(text).not.toContain(value);
    expect(text).not.toMatch(/theka/i);
  });

  it('no cost or margin is printed', async () => {
    const withCost = { ...line({}), costRatePaise: 1_777, marginBps: 3654 };
    const text = await readText(worksQuote([withCost], { taxablePaise: 3_360_000, cgstPaise: 302_400, sgstPaise: 302_400, roundOffPaise: 0, totalPaise: 3_964_800 }));
    expect(text).not.toContain('17.77');
    expect(text).not.toMatch(/margin|our cost/i);
    // The list rate is not printed either.
    expect(text).not.toContain('31.00');
  });

  it('trades are subtotalled', async () => {
    const lines = [
      line({ lineNo: 1, trade: 'painting', amountPaise: 3_360_000 }),
      line({ lineNo: 2, trade: 'brickwork', description: 'Brickwork 9 inch in CM 1:6', unit: 'cum', qty: '10.000', ratePaise: 750_000, amountPaise: 7_500_000 }),
      line({ lineNo: 3, trade: 'painting', description: 'Exterior emulsion, 2 coats', qty: '500.000', ratePaise: 3_500, amountPaise: 1_750_000 }),
    ];
    const taxable = 12_610_000;
    const text = await readText(worksQuote(lines, { taxablePaise: taxable, cgstPaise: 1_134_900, sgstPaise: 1_134_900, roundOffPaise: 0, totalPaise: 14_879_800 }));
    expect(text).toContain('Subtotal, Brickwork');
    expect(text).toContain('Subtotal, Painting');
    // Painting ₹33,600 + ₹17,500 = ₹51,100; brickwork comes first, in list order.
    expect(text).toContain('₹51,100.00');
    expect(text.indexOf('Subtotal, Brickwork')).toBeLessThan(text.indexOf('Subtotal, Painting'));
    expect(text).toContain('₹1,48,798.00');
  });
});

describe('the defect repair period on a works quotation (Pass 12, 3.11)', () => {
  const totals = { taxablePaise: 3_360_000, cgstPaise: 302_400, sgstPaise: 302_400, roundOffPaise: 0, totalPaise: 3_964_800 };
  it('0 months prints No defect repair period is offered', async () => {
    const text = await readText({ ...worksQuote([line({})], totals), defectMonths: 0 } as QuoteDetail);
    expect(text).toContain('No defect repair period is offered.');
    expect(text).not.toContain('Defect repair:');
  });
  it('6 months prints the line', async () => {
    const text = await readText({ ...worksQuote([line({})], totals), defectMonths: 6 } as QuoteDetail);
    expect(text).toContain('Defect repair: 6 months after completion.');
  });
  it('a quotation made before prints nothing new', async () => {
    const text = await readText(worksQuote([line({})], totals));
    expect(text).not.toMatch(/defect repair/i);
  });
});

describe('optional lines on a works quotation PDF (Pass 13, 2.1)', () => {
  it('the option prints under its own heading and not in the total', async () => {
    const lines = [
      line({ lineNo: 1, trade: 'plaster', description: 'Internal plaster 12 mm', qty: '1000.000', ratePaise: 4_000, amountPaise: 4_000_000 }),
      line({ lineNo: 2, trade: 'waterproofing', description: 'Waterproofing coat on the terrace', qty: '300.000', ratePaise: 2_000, amountPaise: 600_000, optional: true }),
    ];
    const text = await readText(worksQuote(lines, { taxablePaise: 4_000_000, cgstPaise: 360_000, sgstPaise: 360_000, roundOffPaise: 0, totalPaise: 4_720_000, optionalPaise: 600_000 }));
    expect(text).toContain('Optional, not included unless you ask');
    expect(text).toContain('Waterproofing: Waterproofing coat on the terrace');
    expect(text).toContain('₹6,000.00');
    expect(text).toContain('₹47,200.00');
    // The option is not a trade of the bill of quantities.
    expect(text).not.toContain('Subtotal, Waterproofing');
  });
});
