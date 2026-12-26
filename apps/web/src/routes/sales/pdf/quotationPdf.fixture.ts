import { DEFAULT_PAYMENT_STAGES } from '@aghora/shared';
import type { DocSettings } from '../../../masterData';
import type { QuoteDetail, QuoteTierLine } from '../types';

export const sampleSettings: DocSettings = {
  companyName: 'Aghora Buildcon', companyAddress: 'Bhopal, Madhya Pradesh', companyState: '23',
  companyGstin: null, gstRates: [1800], tdsSections: {},
};

/** Fictional data only, shared by the PDF tests and the visual review sample. */
export function sampleQuotation(patch: Partial<QuoteDetail> = {}): QuoteDetail {
  const tier = (tier: QuoteTierLine['tier'], label: string, ratePaise: number): QuoteTierLine => {
    const constructionPaise = ratePaise * 2000;
    const extrasPaise = 500_000;
    const taxablePaise = constructionPaise + extrasPaise;
    const tax = Math.round(taxablePaise * 0.09);
    return {
      tier, label, tagline: 'Thoughtful materials, carefully finished', listRatePaise: ratePaise + 5000, ratePaise,
      constructionPaise, extrasPaise, taxablePaise, cgstPaise: tax, sgstPaise: tax, roundOffPaise: 0,
      totalPaise: taxablePaise + 2 * tax,
      specs: [
        { label: 'Structure', value: 'RCC framed structure, designed by a qualified structural engineer.' },
        { label: 'Cement', value: `${label} cement, approved equivalent as agreed before procurement.` },
        { label: 'Flooring', value: tier === 'premium' ? 'Premium vitrified tiles up to ₹120 per sq ft.' : 'Vitrified tiles up to ₹65 per sq ft.' },
        { label: 'Electrical', value: 'Concealed copper wiring with modular switches, DB and earthing.' },
        { label: 'Plumbing', value: 'CPVC water lines, UPVC waste lines and pressure testing.' },
        { label: 'Paint', value: 'Interior putty, primer and washable emulsion. Exterior weatherproof finish.' },
      ],
    };
  };
  return {
    id: '00000000-0000-4000-8000-000000000001', docNo: 'QT/26-27/00007', version: 2,
    parentId: null, leadId: '00000000-0000-4000-8000-000000000002', quoteDate: '2026-12-12', validUntil: '2027-01-11',
    plotAreaSqft: '1500', plotDimensions: '30 x 50 ft', facing: 'East', siteLocation: 'Kolar Road, Bhopal', builtUpSqft: '2000',
    gstBps: 1800, discountBps: 323, terms: null, notes: 'INTERNAL ONLY - never include this note in the customer PDF',
    status: 'posted', sentAt: null, outcome: 'accepted', acceptedTier: 'smart', outcomeAt: null, outcomeNote: null,
    createdAt: '2026-12-12T06:00:00Z', createdBy: '00000000-0000-4000-8000-000000000003',
    lead: { id: '00000000-0000-4000-8000-000000000002', leadNo: 'LD/26-27/00001', name: 'Ravi Sharma',
      phone: '9826012345', email: 'ravi@example.com', location: 'Kolar Road', stage: 'quoted', channelPartnerId: null },
    floors: [{ name: 'Ground floor', areaSqft: '1000' }, { name: 'First floor', areaSqft: '1000' }],
    tiers: [tier('essential', 'Essential', 145_000), tier('smart', 'Smart', 155_000), tier('premium', 'Premium', 170_000)],
    extras: [{ description: 'Rainwater harvesting provision', qty: '1', unit: 'job', ratePaise: 500_000, amountPaise: 500_000 }],
    stages: [...DEFAULT_PAYMENT_STAGES], versions: [], superseded: false, newerVersionId: null, booking: null,
    attachments: [], history: [], ...patch,
  };
}

/** Contacts captured when this fictional quotation version was approved. */
export const sampleDocumentContacts = {
  client: { name: 'Original buyer', phone: '9811122233', email: 'original@example.com', location: 'Original site, Bhopal' },
  company: { companyName: 'Original builder', companyAddress: 'Original office, Bhopal', companyGstin: '23ORIGX1234X1Z0' },
};
