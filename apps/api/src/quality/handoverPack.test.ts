import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setSetting } from '../masters/settings.js';
import { call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

// Pass 9, 4.4 (research QA2): the client keeps a handover pack: certificate number, unit, date,
// DLP end, each warranty, and how to report a defect. No rupee amount.
let w: VoucherWorld;
let issuedId: string;
let draftId: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const go = (user: Signed, method: 'GET' | 'POST', url: string, body?: unknown) => call(w.app, user, method, url, body);
const handover = async (unit: string) =>
  ok(await go(w.manager, 'POST', '/api/handovers', { projectId: w.projectId, unit, handoverDate: '2027-02-15', receivedBy: 'Mrs A. Sharma (fictional)', dlpMonths: 12, checklist: [{ label: 'Keys', handed: true }] }), 201).id as string;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-02-20T05:00:00Z') });
  w = await voucherWorld();
  for (const [item, vendorName, category] of [['Waterproofing of the terrace', 'Fictional Dr Fixit applicator', 'waterproofing'], ['Borewell pump', 'Fictional Kirloskar dealer', 'pump']] as const) {
    ok(await go(w.manager, 'POST', '/api/warranties', { projectId: w.projectId, item, category, vendorName, startDate: '2027-01-10', periodMonths: item.startsWith('Water') ? 60 : 12 }), 201);
  }
  issuedId = await handover('Main house');
  ok(await go(w.manager, 'POST', `/api/handovers/${issuedId}/submit`, {}));
  ok(await go(w.owner, 'POST', `/api/handovers/${issuedId}/approve`, {}));
  draftId = await handover('Garage');
}, 60_000);
afterAll(async () => {
  vi.useRealTimers();
  await w?.ctx.close();
});

describe('handover pack', () => {
  it('pack lists warranties and DLP', async () => {
    await setSetting(w.db, 'company.office_whatsapp', '9876500099');
    const pack = ok(await go(w.manager, 'GET', `/api/handovers/${issuedId}/pack-text`));
    expect(pack.text).toMatch(/^Handover pack: HC\//);
    expect(pack.text).toContain('Main house');
    expect(pack.text).toContain('Handed over on 15 Feb 2027');
    expect(pack.text).toContain('Defect repair period till 14 Feb 2028 (defects repaired free)');
    expect(pack.text).not.toMatch(/\bDLP\b/);
    expect(pack.text).toContain('Waterproofing of the terrace, Fictional Dr Fixit applicator, until 9 Jan 2032');
    expect(pack.text).toContain('Borewell pump, Fictional Kirloskar dealer, until 9 Jan 2028');
    expect(pack.text).toContain('To report a defect, WhatsApp 9876500099 with a photo.');
    expect(pack.text).not.toContain('₹');
    expect(pack.text.length).toBeLessThanOrEqual(1000);
    expect(pack.officeWhatsapp).toBe('9876500099');
    // The site sees it too: there is no money in it.
    ok(await go(w.supervisor, 'GET', `/api/handovers/${issuedId}/pack-text`));
  });

  it('without the office number the last line is left out', async () => {
    await setSetting(w.db, 'company.office_whatsapp', null);
    const pack = ok(await go(w.manager, 'GET', `/api/handovers/${issuedId}/pack-text`));
    expect(pack.text).not.toContain('To report a defect');
    expect(pack.officeWhatsapp).toBeNull();
  });

  it('draft handover has no pack', async () => {
    const res = await go(w.manager, 'GET', `/api/handovers/${draftId}/pack-text`);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('HANDOVER_NOT_ISSUED');
  });
});
