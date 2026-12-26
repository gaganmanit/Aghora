import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WHATSAPP_TEXT_LIMIT } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { setSetting } from '../masters/settings.js';
import { COMPANY_GSTIN, call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { addDays } from './common.js';
import { salesSummary } from './summary.js';

/** Pass 11, 2b.8: a works quotation on the list, the lead, the inbox, the summary and WhatsApp. Fictional names and rates. */
let w: VoucherWorld;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, user, method, path, body);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
let leadId: string;
let draft: { id: string };

/** ₹33,600 of painting with a cost the list knows; total with GST ₹39,648. */
async function painting() {
  const rate = ok(await go(w.owner, 'POST', '/api/trade-rates', { trade: 'painting', description: 'Plastic emulsion, 2 coats (fictional rate)', unit: 'sqft', costRatePaise: 1_777, sellRatePaise: 2_800 }), 201);
  return { tradeRateId: rate.id, trade: 'painting', description: rate.description, unit: 'sqft', qty: '1200', ratePaise: 2_800 };
}
const works = (lines: unknown[]) => ({ leadId, kind: 'works', quoteDate: today, validUntil: addDays(today, 30), siteLocation: 'Shahpura, Bhopal', lines, stages: [{ name: 'Start of work', bps: 5000 }, { name: 'On completion', bps: 5000 }] });

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
  leadId = ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Mrs N. Agarwal (fictional)', phone: '9826000501', source: 'referral', location: 'Shahpura, Bhopal' }), 201).id;
  draft = ok(await go(w.accountant, 'POST', '/api/quotations', works([await painting(), { trade: 'flooring_tiling', description: 'Vitrified tile laying', unit: 'sqft', qty: '400', ratePaise: 4_000 }])), 201);
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('a works quotation on the lists (Pass 11, 2b.8)', () => {
  it('the list and the lead show the kind and the works total', async () => {
    const list = ok(await go(w.accountant, 'GET', `/api/quotations?leadId=${leadId}`));
    // ₹33,600 + ₹16,000 = ₹49,600 + 18% = ₹58,528.
    expect(list[0]).toMatchObject({ id: draft.id, kind: 'works', worksTotalPaise: 5_852_800, tiers: {} });
    const lead = ok(await go(w.accountant, 'GET', `/api/leads/${leadId}`));
    expect(lead.quotations[0]).toMatchObject({ id: draft.id, kind: 'works', worksTotalPaise: 5_852_800 });
  });

  it('the inbox amount is the works total', async () => {
    ok(await go(w.accountant, 'POST', `/api/quotations/${draft.id}/submit`, {}));
    const inbox = ok(await go(w.manager, 'GET', '/api/approvals/inbox')) as Array<{ docType: string; id: string; amountPaise: number; narration: string }>;
    const row = inbox.find((d) => d.id === draft.id)!;
    expect(row).toMatchObject({ docType: 'quotation', amountPaise: 5_852_800, narration: 'Mrs N. Agarwal (fictional) · trade works quotation' });
    ok(await go(w.owner, 'POST', `/api/quotations/${draft.id}/approve`, {}));
  });

  it('the WhatsApp text names the trades and the total, and no cost', async () => {
    const share = ok(await go(w.accountant, 'GET', `/api/quotations/${draft.id}/share-text`));
    expect(share.phone).toBe('9826000501');
    expect(share.text).toMatch(/^Dear Mrs N\. Agarwal \(fictional\), our quotation QT\/\S+ v1 for Flooring and tiling, Painting at Shahpura, Bhopal: ₹58,528 including GST \(2 items\)\. Valid till .+\. – /);
    expect(share.text).not.toMatch(/17\.77|1,777|margin|cost/i);
    expect(share.text.length).toBeLessThanOrEqual(WHATSAPP_TEXT_LIMIT);
  });

  it('the sales summary counts a works quotation at its total', async () => {
    const before = await salesSummary(w.db);
    ok(await go(w.accountant, 'POST', `/api/quotations/${draft.id}/send`, {}));
    const sent = await salesSummary(w.db);
    expect(sent.quotes.sentOpenValuePaise - before.quotes.sentOpenValuePaise).toBe(5_852_800);
    ok(await go(w.accountant, 'POST', `/api/quotations/${draft.id}/accept`, {}));
    const won = await salesSummary(w.db);
    expect(won.quotes.wonValuePaise - before.quotes.wonValuePaise).toBe(5_852_800);
  });
});
