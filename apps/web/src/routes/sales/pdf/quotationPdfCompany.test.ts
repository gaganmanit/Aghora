import { describe, expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { buildQuotationPdf } from './quotationPdf';
import { sampleDocumentContacts, sampleQuotation, sampleSettings } from './quotationPdf.fixture';

/** Pass 11, 2.1: the firm's address and GSTIN at the foot of every page of the quotation. */
async function pagesOf(quote = sampleQuotation()) {
  const pdf = buildQuotationPdf(quote, sampleSettings, '2026-12-12');
  const task = getDocument({ data: new Uint8Array(pdf.output('arraybuffer')), useSystemFonts: false });
  const parsed = await task.promise;
  const pages: string[] = [];
  for (let i = 1; i <= parsed.numPages; i++) {
    const text = await (await parsed.getPage(i)).getTextContent();
    pages.push(text.items.map((item) => ('str' in item ? item.str : '')).join(' '));
  }
  await task.destroy();
  return pages;
}

describe('quotation PDF footer (Pass 11, 2.1)', () => {
  it('the footer prints the address and the GSTIN', async () => {
    const company = { ...sampleDocumentContacts.company, companyAddress: '12 Fictional Road, Bhopal 462001', companyGstin: '23AAAFA1234B1Z9' };
    const pages = await pagesOf(sampleQuotation({ documentContacts: { ...sampleDocumentContacts, company } }));
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      expect(page).toContain('12 Fictional Road, Bhopal 462001');
      expect(page).toContain('GSTIN 23AAAFA1234B1Z9');
    }
  });
});
