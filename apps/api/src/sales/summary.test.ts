import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { OPEN_LEAD_STAGES, type LeadStage } from '@aghora/shared';
import { bookings, leadFollowUps, leads, quotations, quotationTiers } from '../db/schema/sales.js';
import { billWorld, type BillWorld } from '../test/fixtures.js';
import { getQuotation } from './quotations.js';
import { salesSummary } from './summary.js';

const AS_OF = '2026-12-15';

async function withWorld(run: (w: BillWorld) => Promise<void>) {
  const w = await billWorld();
  try { await run(w); } finally { await w.ctx.close(); }
}

async function lead(w: BillWorld, stage: LeadStage = 'quoted') {
  const [row] = await w.db.insert(leads).values({
    leadNo: `LD/FIX/${randomUUID()}`, name: 'Fictional summary customer', phone: '9800012345',
    source: 'referral', stage, lostReason: stage === 'lost' ? 'Fictional close' : null, createdBy: w.accountant.id,
  }).returning();
  return row!;
}

async function quote(w: BillWorld, leadId: string, over: Partial<typeof quotations.$inferInsert> = {}) {
  const [row] = await w.db.insert(quotations).values({
    leadId, docNo: `QT/FIX/${randomUUID()}`, quoteDate: '2026-12-01', validUntil: '2026-12-31',
    builtUpSqft: '1.000', gstBps: 0, status: 'posted', sentAt: new Date('2026-12-02T10:00:00Z'),
    sentBy: w.accountant.id, createdBy: w.accountant.id, ...over,
  }).returning();
  await w.db.insert(quotationTiers).values((['essential', 'smart', 'premium'] as const).map((tier, i) => ({
    quotationId: row!.id, tier, label: tier, listRatePaise: (i + 1) * 1100, ratePaise: (i + 1) * 1100,
    specs: [], constructionPaise: (i + 1) * 1100, extrasPaise: 0, taxablePaise: (i + 1) * 1100,
    cgstPaise: 0, sgstPaise: 0, roundOffPaise: 0, totalPaise: (i + 1) * 1100,
  })));
  return row!;
}

it('counts bookings from month start through asOf, excluding future dates and cancelled bookings', async () => {
  await withWorld(async (w) => {
    for (const [date, value, stage] of [
      ['2026-11-30', 50, 'pre_booking'],
      ['2026-12-01', 100, 'pre_booking'],
      [AS_OF, 200, 'booked'],
      ['2026-12-16', 400, 'pre_booking'],
      ['2027-01-01', 800, 'pre_booking'],
      ['2027-12-01', 1600, 'pre_booking'],
      ['2026-12-07', 3200, 'cancelled'],
    ] as const) {
      await w.db.insert(bookings).values({
        bookingNo: `BK/FIX/${randomUUID()}`, kind: 'turnkey', projectId: w.projectId, clientPartyId: w.gstClientId,
        bookingDate: date, agreementValuePaise: value, gstBps: 0, stage,
        agreementDate: stage === 'booked' ? date : null,
        cancelledAt: stage === 'cancelled' ? new Date() : null, createdBy: w.accountant.id,
      });
    }
    const s = await salesSummary(w.db, AS_OF);
    expect(s.asOf).toBe(AS_OF);
    expect(s.bookings.thisMonth).toBe(2);
    expect(s.bookings.thisMonthValuePaise).toBe(300);
    // The date cutoff is only for the monthly KPI, not the existing live-stage totals.
    expect(s.bookings.preBookings).toBe(5);
  });
});

it('counts sent open quotations valid on asOf and excludes expired, unsent, unapproved or closed documents', async () => {
  await withWorld(async (w) => {
    const l = await lead(w);
    await quote(w, l.id, { validUntil: '2026-12-14' });
    await quote(w, l.id, { validUntil: AS_OF });
    await quote(w, l.id, { validUntil: '2026-12-16' });
    await quote(w, l.id, { sentAt: null, sentBy: null });
    for (const status of ['draft', 'submitted', 'verified', 'cancelled'] as const) {
      await quote(w, l.id, { status });
    }
    for (const outcome of ['declined', 'superseded'] as const) await quote(w, l.id, { outcome });
    await quote(w, l.id, { outcome: 'accepted', acceptedTier: 'premium', validUntil: '2026-12-14' });
    const s = await salesSummary(w.db, AS_OF);
    expect(s.quotes.sentOpen).toBe(2);
    expect(s.quotes.sentOpenValuePaise).toBe(4400);
    expect(s.quotes.awaitingApproval).toBe(1);
    expect(s.quotes.won).toBe(1);
    expect(s.quotes.wonValuePaise).toBe(3300);
  });
});

it('uses the exact live revision rule from quotation detail even before the replacement is approved', async () => {
  await withWorld(async (w) => {
    for (const status of ['draft', 'submitted', 'verified', 'posted', 'cancelled'] as const) {
      const l = await lead(w);
      const v1 = await quote(w, l.id);
      await quote(w, l.id, { docNo: v1.docNo, version: 2, parentId: v1.id, status, sentAt: null, sentBy: null });
      expect((await getQuotation(w.db, v1.id)).superseded).toBe(status !== 'cancelled');
    }
    const s = await salesSummary(w.db, AS_OF);
    // Only the version whose replacement was discarded is still available to the client.
    expect(s.quotes.sentOpen).toBe(1);
    expect(s.quotes.sentOpenValuePaise).toBe(2200);
  });
});

it('does not let another lead, another document or a lower version suppress an open quotation', async () => {
  await withWorld(async (w) => {
    const a = await lead(w), b = await lead(w);
    const v2 = await quote(w, a.id, { version: 2 });
    await quote(w, a.id, { docNo: v2.docNo, version: 1, sentAt: null, sentBy: null });
    await quote(w, b.id, { docNo: v2.docNo, version: 3, status: 'draft', sentAt: null, sentBy: null });
    await quote(w, a.id, { version: 4, status: 'draft', sentAt: null, sentBy: null });
    expect((await getQuotation(w.db, v2.id)).superseded).toBe(false);
    const s = await salesSummary(w.db, AS_OF);
    expect(s.quotes.sentOpen).toBe(1);
    expect(s.quotes.sentOpenValuePaise).toBe(2200);
  });
});

it('restricts sent-open quotations to live leads while retaining accepted totals and existing open-task semantics', async () => {
  await withWorld(async (w) => {
    for (const stage of [...OPEN_LEAD_STAGES, 'won', 'lost'] as const) {
      const l = await lead(w, stage);
      await quote(w, l.id);
      if (stage === 'won' || stage === 'lost') {
        await quote(w, l.id, { outcome: 'accepted', acceptedTier: 'essential', validUntil: '2026-12-01' });
        await w.db.insert(leadFollowUps).values({
          leadId: l.id, dueDate: stage === 'won' ? '2026-12-14' : AS_OF,
          purpose: 'Fictional existing task', createdBy: w.accountant.id,
        });
      }
    }
    const s = await salesSummary(w.db, AS_OF);
    expect(s.quotes.sentOpen).toBe(OPEN_LEAD_STAGES.length);
    expect(s.quotes.sentOpenValuePaise).toBe(OPEN_LEAD_STAGES.length * 2200);
    expect(s.quotes.won).toBe(2);
    expect(s.quotes.wonValuePaise).toBe(2200);
    expect(s.followUps).toEqual({ overdue: 1, dueToday: 1 });
  });
});
