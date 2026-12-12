import { tierAmounts } from '@aghora/shared';
import { describe, expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { buildQuotationPdf } from './quotationPdf';
import { sampleDocumentContacts, sampleQuotation, sampleSettings } from './quotationPdf.fixture';

async function readPdf(quote = sampleQuotation(), settings = sampleSettings) {
  const pdf = buildQuotationPdf(quote, settings, '2026-12-12');
  const bytes = new Uint8Array(pdf.output('arraybuffer'));
  const task = getDocument({ data: bytes.slice(), useSystemFonts: false });
  const parsed = await task.promise;
  const pages: string[] = [];
  for (let i = 1; i <= parsed.numPages; i++) {
    const page = await parsed.getPage(i);
    const text = await page.getTextContent();
    pages.push(text.items.map((item) => 'str' in item ? item.str : '').join(' '));
  }
  const metadata = await parsed.getMetadata();
  await task.destroy();
  return { bytes, pages, text: pages.join(' '), metadata };
}

describe('Customer quotation PDF', () => {
  it('keeps approved client and company details when current contacts change', async () => {
    const quote = sampleQuotation({ documentContacts: sampleDocumentContacts, siteLocation: null });
    const { text, metadata } = await readPdf(quote, { ...sampleSettings, companyName: 'Changed builder', companyAddress: 'Changed office' });
    for (const value of ['Original buyer', '9811122233', 'original@example.com', 'Original site, Bhopal', 'Original builder', 'Original office, Bhopal', '23ORIGX1234X1Z0', '₹40,17,900.00']) expect(text).toContain(value);
    for (const value of ['Ravi Sharma', 'ravi@example.com', 'Changed builder', 'Changed office']) expect(text).not.toContain(value);
    expect(metadata.info).toMatchObject({ Author: 'Original builder', Subject: 'Prepared for Original buyer' });
  });

  it('preserves intentionally blank approved email, address and GSTIN without importing current values', async () => {
    const documentContacts = { client: { ...sampleDocumentContacts.client, email: null }, company: { ...sampleDocumentContacts.company, companyAddress: '', companyGstin: null } };
    const { text } = await readPdf(sampleQuotation({ documentContacts }), { ...sampleSettings, companyAddress: 'New office', companyGstin: '23NEWXX1234X1Z0' });
    expect(text).toContain('Original buyer');
    for (const value of ['ravi@example.com', 'New office', '23NEWXX1234X1Z0', 'GSTIN']) expect(text).not.toContain(value);
  });

  it('checks glyphs in saved contacts and ignores unsupported glyphs in contacts that will not print', () => {
    const quote = sampleQuotation({ documentContacts: sampleDocumentContacts });
    quote.lead.name = 'रवि शर्मा';
    expect(() => buildQuotationPdf(quote, { ...sampleSettings, companyName: 'बिल्डर' }, '2026-12-12')).not.toThrow();
    quote.documentContacts = { ...sampleDocumentContacts, client: { ...sampleDocumentContacts.client, name: 'रवि शर्मा' } };
    expect(() => buildQuotationPdf(quote, sampleSettings, '2026-12-12')).toThrow(/cannot render/);
  });

  it('keeps current withdrawal status and selected package while printing saved contacts', async () => {
    const { pages, text } = await readPdf(sampleQuotation({ documentContacts: sampleDocumentContacts, status: 'cancelled', acceptedTier: 'premium' }));
    expect(pages.every(page => page.includes('WITHDRAWN'))).toBe(true);
    expect(text).toContain('Original buyer');
    expect(text).toMatch(/Premium Selected by client/);
  });

  it('exports the saved version, client, all tier totals, GST, extras, stage amounts and terms with a real rupee glyph', async () => {
    const { bytes, pages, text } = await readPdf();
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
    for (const value of ['Aghora Buildcon', 'QT/26-27/00007', 'Version 2', 'Ravi Sharma', 'Kolar Road, Bhopal',
      'Essential', 'Smart', 'Premium', '₹34,27,900.00', '₹36,63,900.00', '₹40,17,900.00',
      'CGST 9%', 'SGST 9%', '₹3,10,500.00', 'Rainwater harvesting provision', 'civil labour contract',
      'Premium vitrified tiles up to ₹120 per sq ft.', 'Selected by client']) expect(text).toContain(value);
    expect(text).not.toContain('INTERNAL ONLY');
    expect(text).not.toContain('Not registered');
    expect(text).not.toContain('GSTIN');
    expect(pages.length).toBeGreaterThanOrEqual(3);
    expect(pages.every((p, i) => p.includes(`Page ${i + 1} of ${pages.length}`))).toBe(true);
  });

  it('keeps the GSTIN visible on every page even for a multi-line registered address', async () => {
    const settings = {
      ...sampleSettings, companyGstin: '23TESTX1234X1Z0',
      companyAddress: ['Office 12', 'Second floor', 'Business centre', 'Main road', 'Bhopal', 'Madhya Pradesh', 'India 462001'].join('\n'),
    };
    const { text, pages } = await readPdf(sampleQuotation(), settings);
    for (const page of pages) expect(page).toContain('GSTIN 23TESTX1234X1Z0');
    expect(text).toContain('Office 12');
    expect(text).toContain('India 462001');
  });

  it('flows a long address into the document without losing the end or pushing the GSTIN off the page', async () => {
    const settings = {
      ...sampleSettings, companyGstin: '23TESTX1234X1Z0',
      companyAddress: `Office 12, ${'Commercial centre, Madhya Pradesh, '.repeat(13)}India 462001`,
    };
    const { text, pages } = await readPdf(sampleQuotation(), settings);
    expect(text).toContain('Company address');
    expect(text).toContain('India 462001');
    for (const page of pages) expect(page).toContain('GSTIN 23TESTX1234X1Z0');
  });

  it('keeps decimal percentages and negative adjustments exactly as quoted', async () => {
    const { text } = await readPdf(sampleQuotation({ terms: '2.5% retention on completion.\n-₹500 adjustment for fittings.' }));
    expect(text).toContain('2.5% retention on completion.');
    expect(text).toContain('-₹500 adjustment for fittings.');
  });

  it('includes every saved line when a package repeats a specification label', async () => {
    const quote = sampleQuotation();
    quote.tiers[2]!.specs.push({ label: 'Flooring', value: 'Outdoor paving in the courtyard' });
    const { text } = await readPdf(quote);
    expect(text).toContain('Premium vitrified tiles up to ₹120 per sq ft.');
    expect(text).toContain('Outdoor paving in the courtyard');
  });

  it('does not silently export a document with missing glyphs in a client name', () => {
    const quote = sampleQuotation();
    quote.lead.name = 'रवि शर्मा';
    expect(() => buildQuotationPdf(quote, sampleSettings, '2026-12-12')).toThrow(/cannot render/);
  });

  it.each([
    [{ status: 'draft' as const, outcome: null, acceptedTier: null }, 'DRAFT - NOT APPROVED'],
    [{ status: 'cancelled' as const }, 'WITHDRAWN'],
    [{ superseded: true }, 'SUPERSEDED'],
    [{ outcome: 'declined' as const, acceptedTier: null }, 'DECLINED'],
    [{ outcome: null, acceptedTier: null, validUntil: '2026-12-01' }, 'EXPIRED'],
  ])('labels unavailable quotations on every page', async (patch, label) => {
    const { pages } = await readPdf(sampleQuotation(patch));
    expect(pages.every((p) => p.includes(label))).toBe(true);
  });

  it('preserves fractional quantities, paise, saved discount rates and round off when tier order changes', async () => {
    const quote = sampleQuotation({ builtUpSqft: '1850.5', acceptedTier: 'premium', terms: 'Custom agreed term for this version.' });
    quote.floors = [{ name: 'Ground floor', areaSqft: '1850.5' }];
    quote.extras = [{ description: 'Extra waterproofing', qty: '2.75', unit: 'sq m', ratePaise: 12_345, amountPaise: 33_949 }];
    quote.tiers = quote.tiers.map((t) => {
      const ratePaise = t.tier === 'premium' ? 156_789 : t.ratePaise;
      return { ...t, ratePaise, listRatePaise: ratePaise + 30_000, ...tierAmounts({ builtUpSqft: '1850.5', ratePaise, extras: quote.extras, gstBps: 1800 }) };
    }).reverse();
    const { text, pages } = await readPdf(quote);
    for (const value of ['1,850.5 sq ft', '₹1,567.89', '₹29,01,380.45', '₹339.49', '₹29,01,719.94', '₹2,61,154.79', 'Round off', '₹0.48', '₹34,24,030.00', '2.75 sq m', 'Custom agreed term for this version.']) expect(text).toContain(value);
    expect(pages[0]!.indexOf('Essential')).toBeLessThan(pages[0]!.indexOf('Smart'));
    expect(pages[0]!.indexOf('Smart')).toBeLessThan(pages[0]!.indexOf('Premium'));
    expect(text).not.toContain('Rates are per sq ft of built-up area measured');
  });

  it('flows long specifications, extras and terms across pages without dropping the last item', async () => {
    const quote = sampleQuotation();
    quote.tiers = quote.tiers.map((t) => ({ ...t, specs: Array.from({ length: 25 }, (_, i) => ({ label: `Specification ${i + 1}`, value: `${t.label} ${'Complete specification with materials and installation details. '.repeat(14)} End of specification ${i + 1}.` })) }));
    quote.terms = Array.from({ length: 20 }, (_, i) => `Condition ${i + 1}. ${'Agreed construction terms and payment obligations. '.repeat(3)}`).join('\n');
    const { pages, text } = await readPdf(quote);
    expect(pages.length).toBeGreaterThan(5);
    expect(text).toContain('End of specification 25.');
    expect(text).toContain('Condition 20.');
    expect(text).toContain('Authorised signatory');
    expect(pages.every((p, i) => p.includes(`Page ${i + 1} of ${pages.length}`))).toBe(true);
  });
});
