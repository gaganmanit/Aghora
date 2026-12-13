import { defaultAgreement, type AgreementDraft } from '@aghora/shared';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { agreementPdfFilename, buildAgreementPdf } from './agreementPdf';
import { sampleQuotation } from './quotationPdf.fixture';

function sampleAgreement(): AgreementDraft {
  const draft = defaultAgreement('smart');
  draft.details = { ...draft.details, number: 'AG/26-27/00007', date: '2026-12-12', clientAddress: 'Arera Colony, Bhopal', partner: 'Amit Verma', office: 'MP Nagar, Bhopal', contact: '0755 400 1234', gstin: '23TESTX1234X1Z0', site: 'Plot 17, Kolar Road, Bhopal', drawings: 'DR-07, revision C', months: '12', startDate: '2027-01-01', completionDate: '2027-12-31' };
  draft.items = [
    { kind: 'upgrade', description: 'Italian marble upgrade', qty: '100', unit: 'sq ft', ratePaise: 12_000, allowancePaise: 6_500 },
    { kind: 'service', description: 'Landscape design service', qty: '1', unit: 'job', ratePaise: 2_500_000, allowancePaise: 0 },
    { kind: 'credit', description: 'Omitted kitchen cabinets', qty: '1', unit: 'job', ratePaise: 500_000, allowancePaise: 0 },
  ];
  draft.segments.push({ title: 'Roof garden', text: 'Install the agreed roof garden with drip irrigation and a stainless steel access gate.' });
  return draft;
}

async function readAgreement(draft = sampleAgreement(), forSigning = true, quote = sampleQuotation()) {
  const pdf = await buildAgreementPdf(quote, draft, 3, forSigning);
  const bytes = new Uint8Array(pdf.output('arraybuffer'));
  const task = getDocument({ data: bytes.slice(), useSystemFonts: false });
  const parsed = await task.promise;
  const pages: string[] = [];
  const positions: number[] = [];
  const rightEdges: number[] = [];
  for (let i = 1; i <= parsed.numPages; i++) {
    const page = await parsed.getPage(i);
    const content = await page.getTextContent();
    pages.push(content.items.map(item => 'str' in item ? item.str : '').join(' '));
    positions.push(...content.items.flatMap(item => 'transform' in item ? [Number(item.transform[5])] : []));
    rightEdges.push(...content.items.flatMap(item => 'transform' in item ? [Number(item.transform[4]) + Number(item.width)] : []));
  }
  await task.destroy();
  return { bytes, pages, text: pages.join(' '), positions, rightEdges };
}

describe('Negotiated construction agreement PDF', () => {
  it('prints the selected package, edited clauses, negotiated differences and payment stages', async () => {
    const { bytes, pages, text } = await readAgreement();
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
    for (const value of ['Home Construction Agreement', 'AG/26-27/00007', 'Agreement revision 3', 'QT/26-27/00007', 'Version 2', 'Ravi Sharma', 'Arera Colony, Bhopal', 'Plot 17, Kolar Road, Bhopal', 'Amit Verma', 'DR-07, revision C', 'Smart', 'Italian marble upgrade', '₹5,500.00', 'Landscape design service', 'Omitted kitchen cabinets', '-₹5,000.00', '₹31,30,500.00', '₹36,93,990.00', 'CGST 9%', 'SGST 9%', 'Roof garden', 'stainless steel access gate.', '₹3,13,050.00', 'Client signature', 'For Aghora Buildcon']) expect(text).toContain(value);
    expect(text).not.toContain('INTERNAL ONLY');
    expect(text).not.toContain('Essential');
    expect(text).not.toContain('Premium');
    expect(text).not.toContain('Draft');
    for (const [i, page] of pages.entries()) {
      expect(page).toContain(`Page ${i + 1} of ${pages.length}`);
      expect(page).toContain('Client initials');
      expect(page).toContain('GSTIN 23TESTX1234X1Z0');
    }
  });

  it('prints the exact saved edits and removes deleted template clauses', async () => {
    const draft = sampleAgreement();
    draft.segments = [{ title: 'Agreed scope', text: 'Only the signed scope applies.\nThe client supplies the lift equipment.' }];
    const { text } = await readAgreement(draft, false);
    expect(text).toContain('1. Agreed scope');
    expect(text).toContain('The client supplies the lift equipment.');
    expect(text).not.toContain('Suspension and termination');
    expect(text).toContain('Draft');
    expect(text).not.toContain('DRAFT - NOT APPROVED');
  });

  it('keeps long segments and new products complete across page boundaries', async () => {
    const draft = sampleAgreement();
    draft.segments = Array.from({ length: 8 }, (_, i) => ({ title: `Negotiated segment ${i + 1}`, text: `${'The client and Aghora agree to the specified materials, workmanship and installation method. '.repeat(55)} End of segment ${i + 1}.` }));
    draft.items.push({ kind: 'product', description: `Solar equipment ${'Complete installation and wiring. '.repeat(20)} End of product.`, qty: '2.75', unit: 'set', ratePaise: 123_456, allowancePaise: 0 });
    const { text, pages, positions } = await readAgreement(draft);
    expect(pages.length).toBeGreaterThan(8);
    for (let i = 1; i <= 8; i++) expect(text).toContain(`End of segment ${i}.`);
    expect(text).toContain('End of product.');
    expect(text).toContain('2.75 set');
    expect(text).toContain('Client signature');
    expect(Math.min(...positions)).toBeGreaterThan(15);
    for (const [i, page] of pages.entries()) expect(page).toContain(`Page ${i + 1} of ${pages.length}`);
  });

  it('wraps a long negotiated heading inside the printable page width', async () => {
    const draft = sampleAgreement();
    draft.segments = [{ title: 'Negotiated installation requirements and detailed material specifications for electrical fittings, sanitary fixtures and external works', text: 'All final specifications are included.' }];
    const { text, rightEdges } = await readAgreement(draft);
    expect(text).toContain('All final specifications are included.');
    expect(Math.max(...rightEdges)).toBeLessThan(548);
  });

  it('reports unsupported printed glyphs instead of silently losing negotiated text', async () => {
    const draft = sampleAgreement();
    draft.segments.push({ title: 'Special finish', text: 'हिंदी' });
    await expect(buildAgreementPdf(sampleQuotation(), draft, 3, true)).rejects.toThrow(/cannot render/);
  });

  it('refuses a signing copy for an unaccepted package while allowing a negotiation draft', async () => {
    const quote = sampleQuotation({ acceptedTier: null, outcome: null, status: 'draft' });
    await expect(buildAgreementPdf(quote, sampleAgreement(), 3, true)).rejects.toThrow(/accepted/i);
    await expect(buildAgreementPdf(quote, sampleAgreement(), 3, false)).resolves.toBeDefined();
  });

  it('creates stable portable filenames for a quotation and revision', () => {
    expect(agreementPdfFilename(sampleQuotation(), 3)).toBe('Aghora-Buildcon-Agreement-QT-26-27-00007-v2-r3.pdf');
  });
});

it('prints the approved customer contact snapshot instead of later CRM contacts, preserving explicit nulls',async()=>{
 const base=sampleQuotation(),client={name:'Fictional approved agreement buyer',phone:'9811111111',email:null,location:null};
 const quote=sampleQuotation({lead:{...base.lead,name:'Fictional later CRM person',phone:'9822222222',email:'later@example.com',location:'Later CRM site'},documentContacts:{client,company:{companyName:'Aghora Buildcon',companyAddress:'Fictional office',companyGstin:null}}});
 const {text}=await readAgreement(sampleAgreement(),true,quote);expect(text).toContain(client.name);expect(text).toContain(client.phone);expect(text).not.toContain('Fictional later CRM person');expect(text).not.toContain('9822222222');expect(text).not.toContain('later@example.com');
});
