import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { linkSsoOwner } from '../admin/commands.js';
import { auditLog } from '../db/schema/documents.js';
import { leads } from '../db/schema/sales.js';
import { seed } from '../db/seed.js';
import { testApp } from '../test/helpers.js';
import { getLead } from './leads.js';
import { leadPhone } from './websiteEnquiry.js';

const KEY = 'website-key-website-key-website-key-01';
let ctx: Awaited<ReturnType<typeof testApp>>;
let ownerId: string;

beforeAll(async () => {
  ctx = await testApp({ WEBSITE_ENQUIRY_KEY: KEY });
  await seed(ctx.db, {});
  ownerId = (await linkSsoOwner(ctx.db, { ssoUsername: 'gagan', name: 'Gaggan' })).id;
});
afterAll(async () => ctx.close());

const enquiry = (over: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  received: '2026-12-25 09:15:00',
  name: 'Asha Verma',
  phone: '+91 98000 12345',
  location: 'Kolar Road, Bhopal',
  plotDimensions: '30 x 50 ft',
  notes: 'G+1 house\nstart in March',
  ...over,
});
const send = (payload: object, key: string | null = KEY, remoteAddress = '10.9.0.1') =>
  ctx.app.inject({
    method: 'POST',
    url: '/api/website-enquiries',
    remoteAddress,
    headers: key === null ? {} : { authorization: `Bearer ${key}` },
    payload,
  });

describe('POST /api/website-enquiries', () => {
  it('adds a new lead marked as a website enquiry, given to the owner', async () => {
    const e = enquiry();
    const res = await send(e);
    expect(res.statusCode).toBe(201);
    const lead = await getLead(ctx.db, e.id);
    expect(res.json()).toEqual({ leadNo: lead.leadNo });
    expect(lead).toMatchObject({
      name: 'Asha Verma', phone: '9800012345', location: 'Kolar Road, Bhopal', source: 'website', path: 'turnkey',
      stage: 'new', plotDimensions: '30 x 50 ft', notes: 'G+1 house\nstart in March', assignedTo: ownerId,
    });
    const log = lead.activities.map((a) => a.body).join('\n');
    expect(log).toContain('(Website enquiry)');
    expect(log).toContain('received 2026-12-25 09:15:00 IST');
    expect(log).toContain('Phone as typed: +91 98000 12345');
    const [audit] = await ctx.db.select().from(auditLog).where(eq(auditLog.entityId, e.id));
    expect(audit).toMatchObject({ action: 'create', entity: 'leads', device: 'Website enquiry form' });
  });

  it('keeps one lead when the same enquiry is sent again, also at the same moment', async () => {
    const e = enquiry({ name: 'Twice' });
    const both = await Promise.all([send(e), send(e)]);
    const again = await send(e);
    expect(again.statusCode).toBe(200);
    expect(new Set([...both, again].map((r) => r.json().leadNo)).size).toBe(1);
    expect(await ctx.db.select().from(leads).where(eq(leads.name, 'Twice'))).toHaveLength(1);
  });

  it('takes the longest texts the website form allows, and empty optional fields', async () => {
    const long = enquiry({ name: 'न'.repeat(100), location: 'ल'.repeat(150), plotDimensions: 'प'.repeat(100), notes: 'ह'.repeat(2000) });
    expect((await send(long)).statusCode).toBe(201);
    const lead = await getLead(ctx.db, long.id);
    expect(lead.plotDimensions).toBeNull();
    expect(lead.activities.map((a) => a.body).join('\n')).toContain('प'.repeat(100));
    const bare = enquiry({ location: '', plotDimensions: '', notes: '' });
    expect((await send(bare)).statusCode).toBe(201);
    expect(await getLead(ctx.db, bare.id)).toMatchObject({ location: null, plotDimensions: null, notes: null });
  });

  it('refuses a missing or wrong key, then stops the address that keeps guessing', async () => {
    const count = async () => (await ctx.db.select({ id: leads.id }).from(leads)).length;
    const before = await count();
    expect((await send(enquiry(), null, '10.9.0.2')).statusCode).toBe(401);
    for (let i = 0; i < 9; i++) expect((await send(enquiry(), 'x'.repeat(40), '10.9.0.2')).statusCode).toBe(401);
    expect((await send(enquiry(), KEY, '10.9.0.2')).statusCode).toBe(429);
    expect(await count()).toBe(before);
  });

  it('refuses an enquiry without a complete phone number', async () => {
    expect((await send(enquiry({ phone: '98000 1234 abc' }))).statusCode).toBe(400);
  });

  it('is off without a key in the settings', async () => {
    const off = await testApp();
    try {
      const res = await off.app.inject({ method: 'POST', url: '/api/website-enquiries', headers: { authorization: 'Bearer undefined' }, payload: enquiry() });
      expect(res.statusCode).toBe(404);
    } finally {
      await off.close();
    }
  });
});

describe('leadPhone', () => {
  it.each([
    ['9800012345', '9800012345'],
    ['+91-98000-12345', '9800012345'],
    ['098000 12345', '09800012345'],
    ['98000 12345 / 97000 54321', '9800012345'],
    ['98000 12345 or 9700054321', '9800012345'],
    ['+44 20 7946 0958', '442079460958'],
    ['0755-2550000', '07552550000'],
    ['12345', null],
  ])('%s', (typed, kept) => expect(leadPhone(typed)).toBe(kept));
});
