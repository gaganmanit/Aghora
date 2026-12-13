import { describe, expect, it } from 'vitest';
import { DEFAULT_PAYMENT_STAGES } from '@aghora/shared';
import { proposalFilename, proposalWatermark, renderProposalPdf, type ProposalCompany } from './proposal-pdf.js';
import type { QuotationDetail } from './quotations.js';

const line = (tier: 'essential' | 'smart' | 'premium', label: string, ratePaise: number, specs = [{ label: 'Cement', value: `${label} cement` }]) => {
  const constructionPaise = ratePaise * 2000;
  const tax = Math.round(constructionPaise * 0.09);
  return {
    tier, label, tagline: null, listRatePaise: ratePaise, ratePaise, specs, constructionPaise, extrasPaise: 0,
    taxablePaise: constructionPaise, cgstPaise: tax, sgstPaise: tax, roundOffPaise: 0, totalPaise: constructionPaise + 2 * tax,
  };
};

function quote(over: Partial<QuotationDetail> = {}): QuotationDetail {
  return {
    id: 'q1', docNo: 'QT/26-27/00007', version: 1, parentId: null, leadId: 'l1', quoteDate: '2026-12-12', validUntil: '2027-01-11',
    plotAreaSqft: '1500.000', plotDimensions: '30 x 50', facing: 'East', siteLocation: 'Kolar Road, Bhopal', builtUpSqft: '2000.000', gstBps: 1800,
    recommendedTier: 'premium', discountBps: 0, terms: null, notes: null, status: 'posted', sentAt: null, sentBy: null, outcome: null, acceptedTier: null,
    outcomeAt: null, outcomeBy: null, outcomeNote: null, createdBy: 'u1', createdAt: new Date(), updatedAt: new Date(),
    lead: { id: 'l1', leadNo: 'LD/26-27/00001', name: 'Ravi Sharma', phone: '9826012345', email: null, location: 'Kolar Road', stage: 'quoted', channelPartnerId: null },
    floors: [{ name: 'Ground floor', areaSqft: '1000.000' }, { name: 'First floor', areaSqft: '1000.000' }],
    tiers: [line('smart', 'Smart', 155_000), line('premium', 'Premium', 170_000)],
    extras: [], stages: [...DEFAULT_PAYMENT_STAGES], versions: [], superseded: false, newerVersionId: null, booking: null, attachments: [], history: [],
    ...over,
  } as QuotationDetail;
}

const BARE: ProposalCompany = { name: 'Aghora Buildcon', address: '', gstin: null, phone: null, email: null };

async function textOf(q: QuotationDetail, company = BARE, today = '2026-12-12') {
  const seen: string[] = [];
  const pdf = await renderProposalPdf(q, company, { today, onText: (t) => seen.push(t) });
  return { text: seen.join('\n'), seen, pdf };
}

describe('client proposal PDF', () => {
  it('shows only the offered tiers, the recommended one marked, with Indian money formatting', async () => {
    const { text, pdf } = await textOf(quote());
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(text).toContain('Ravi Sharma');
    expect(text).toContain('QT/26-27/00007');
    expect(text).toContain('SMART');
    expect(text).toContain('PREMIUM');
    expect(text).not.toMatch(/ESSENTIAL|Essential/);
    expect(text).toContain('RECOMMENDED');
    // Premium: 2,000 sq ft × ₹1,700 = ₹34,00,000 + 18% = ₹40,12,000.
    expect(text).toContain('₹40,12,000');
    expect(text).toContain('Premium (recommended): Rupees Forty Lakh Twelve Thousand Only including GST.');
    // The schedule is for Premium: advance 10% of ₹34,00,000.
    expect(text).toContain('₹3,40,000');
    expect(text).toContain('Smart cement');
    expect(text).toMatch(/Page 1 of \d/);
    expect(text).toContain('civil labour contract');
    expect(text).not.toMatch(/theka/i);
  });

  it('a single-tier proposal has no comparison wording and no tick boxes', async () => {
    const { text } = await textOf(quote({ tiers: [line('premium', 'Premium', 170_000)] }));
    expect(text).toContain('in our Premium tier');
    expect(text).not.toContain('RECOMMENDED');
    expect(text).not.toContain('Tick the tier you choose');
  });

  it('after acceptance the chosen tier leads and is ticked', async () => {
    const { text } = await textOf(quote({ outcome: 'accepted', acceptedTier: 'smart' }));
    expect(text).toContain('CHOSEN');
    expect(text).toContain('Smart (chosen):');
    expect(text).toContain('You chose Smart.');
    expect(text).toContain('✓');
  });

  it('prints the company contact lines from settings only when they are set', async () => {
    const bare = (await textOf(quote())).text;
    expect(bare).not.toMatch(/GSTIN/);
    const full = (
      await textOf(quote(), { name: 'Aghora Buildcon', address: 'MP Nagar Zone 1\nBhopal 462011', gstin: '23ABCDE1234F1Z5', phone: '+91 98260 00000', email: 'office@example.in' })
    ).text;
    expect(full).toContain('Aghora Buildcon  ·  MP Nagar Zone 1, Bhopal 462011');
    expect(full).toContain('GSTIN 23ABCDE1234F1Z5   ·   +91 98260 00000   ·   office@example.in');
  });

  it('long specification sheets run over several pages without splitting a row', async () => {
    const specs = Array.from({ length: 25 }, (_, i) => ({ label: `Item ${i + 1}`, value: 'A long description of the material and its brand. '.repeat(4) }));
    const { seen } = await textOf(quote({ tiers: [line('essential', 'Essential', 145_000, specs), line('smart', 'Smart', 155_000, specs), line('premium', 'Premium', 170_000, specs)] }));
    const pages = seen.filter((t) => /^Page \d+ of \d+$/.test(t));
    expect(pages.length).toBeGreaterThanOrEqual(4);
    // The table header is drawn again on every page the table continues on.
    expect(seen.filter((t) => t === 'Item').length).toBeGreaterThanOrEqual(3);
  });

  it('watermarks anything that is not a live offer', () => {
    const q = quote();
    expect(proposalWatermark({ ...q, status: 'draft' }, '2026-12-12')).toBe('DRAFT · NOT APPROVED');
    expect(proposalWatermark({ ...q, status: 'cancelled' }, '2026-12-12')).toBe('WITHDRAWN');
    expect(proposalWatermark({ ...q, superseded: true }, '2026-12-12')).toBe('SUPERSEDED');
    expect(proposalWatermark({ ...q, outcome: 'declined' }, '2026-12-12')).toBe('DECLINED');
    expect(proposalWatermark(q, '2027-02-01')).toBe('EXPIRED');
    expect(proposalWatermark(q, '2026-12-12')).toBeNull();
    expect(proposalWatermark({ ...q, outcome: 'accepted', acceptedTier: 'smart' }, '2027-02-01')).toBeNull();
  });

  it('names the file after the quotation and the client', () => {
    expect(proposalFilename(quote(), 'Aghora Buildcon')).toBe('Aghora-Buildcon-Proposal-QT-26-27-00007-Ravi-Sharma.pdf');
    expect(proposalFilename(quote({ docNo: null }), 'Aghora Buildcon')).toBe('Aghora-Buildcon-Proposal-Draft-Ravi-Sharma.pdf');
    expect(proposalFilename(quote({ version: 2 }), 'Aghora Buildcon')).toBe('Aghora-Buildcon-Proposal-QT-26-27-00007-v2-Ravi-Sharma.pdf');
  });
});
