import type { FastifyInstance } from 'fastify';
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Actor } from '../accounting/posting.js';
import { safeEqual } from '../auth/sso.js';
import { LoginRateLimiter } from '../auth/rate-limit.js';
import type { DbOrTx } from '../db/client.js';
import { users } from '../db/schema/identity.js';
import { leads } from '../db/schema/sales.js';
import { DomainError, isUniqueViolation } from '../errors.js';
import { createLead, logActivity } from './leads.js';

/**
 * The enquiry form on aghorabuildcon.com. Its server (not the visitor's browser) sends each
 * enquiry here with the shared key WEBSITE_ENQUIRY_KEY; without that key set the route is off.
 * `id` is made by the website once per enquiry and becomes the lead's id, so a repeated send
 * after a lost answer finds the lead that is already there instead of adding another.
 */

const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);

const enquirySchema = z
  .object({
    id: z.string().uuid().toLowerCase(),
    /** When the visitor pressed Send, as the website shows it ("2026-12-25 09:15:00", IST). */
    received: z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/),
    name: z.string().trim().min(1).max(100),
    phone: z.string().trim().min(10).max(30),
    location: optional(150),
    plotDimensions: optional(100),
    notes: optional(2000),
  })
  .strict();

const MAX_LEAD_PLOT = 60;

/**
 * The number as leads keep it: digits only, without +91. A leading 0 stays, because a landline
 * (0755…) cannot be told from a mobile and both can be dialled with it. A
 * visitor may type two numbers ("98… / 97…"): the first complete one is used.
 */
export function leadPhone(typed: string): string | null {
  const parts = typed.split(/[/,;|&]|\bor\b/i).map((p) => p.replace(/\D/g, ''));
  let digits = parts.find((p) => p.length >= 10) ?? parts.join('');
  const indian = /^(?:91|0091)([6-9]\d{9})$/.exec(digits);
  if (indian) digits = indian[1]!;
  return /^\d{10,}$/.test(digits) ? digits.slice(0, 15) : null;
}

/** A lead needs a person: the firm's first active owner, who can hand it to someone else. */
async function enquiryOwner(db: DbOrTx): Promise<Actor> {
  const [owner] = await db
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(and(eq(users.role, 'owner'), eq(users.active, true)))
    .orderBy(asc(users.createdAt))
    .limit(1);
  if (!owner) throw new DomainError('NO_OWNER', 503, 'There is no active owner to give the lead to');
  return owner;
}

const leadNoOf = async (db: DbOrTx, id: string): Promise<string | null> =>
  (await db.select({ leadNo: leads.leadNo }).from(leads).where(eq(leads.id, id)))[0]?.leadNo ?? null;

export async function websiteEnquiryRoutes(app: FastifyInstance): Promise<void> {
  const key = app.config.WEBSITE_ENQUIRY_KEY;
  // Only wrong keys count: 10 in 15 minutes from one address.
  const limiter = new LoginRateLimiter();

  app.post('/api/website-enquiries', { bodyLimit: 32 * 1024 }, async (req, reply) => {
    if (!key) throw new DomainError('NOT_FOUND', 404, 'Website enquiries are not enabled');
    if (!limiter.tryReserve(req.ip)) throw new DomainError('TOO_MANY_ATTEMPTS', 429, 'Too many attempts. Try again later.');
    if (!safeEqual(req.headers.authorization ?? '', `Bearer ${key}`)) throw new DomainError('UNAUTHENTICATED', 401, 'Wrong key');
    limiter.release(req.ip);

    const e = enquirySchema.parse(req.body);
    const phone = leadPhone(e.phone);
    if (!phone) throw new DomainError('VALIDATION', 400, 'The phone number is not complete');
    const existing = await leadNoOf(app.db, e.id);
    if (existing) return { leadNo: existing };

    const longPlot = (e.plotDimensions?.length ?? 0) > MAX_LEAD_PLOT;
    const facts = [
      `Website enquiry received ${e.received} IST from the form on the website.`,
      phone === e.phone ? null : `Phone as typed: ${e.phone}`,
      longPlot ? `Plot size as typed: ${e.plotDimensions}` : null,
    ];
    try {
      const leadNo = await app.db.transaction(async (tx) => {
        const owner = await enquiryOwner(tx);
        const lead = await createLead(
          tx,
          {
            name: e.name,
            phone,
            location: e.location,
            source: 'website',
            path: 'turnkey',
            plotDimensions: longPlot ? null : e.plotDimensions,
            notes: e.notes,
          },
          owner,
          { ip: req.ip, device: 'Website enquiry form' },
          e.id,
        );
        await logActivity(tx, e.id, 'note', facts.filter(Boolean).join('\n'), owner.id);
        return lead.leadNo;
      });
      return reply.status(201).send({ leadNo });
    } catch (err) {
      // The same enquiry sent twice at the same moment: the other request made the lead.
      if (!isUniqueViolation(err, 'leads_pkey')) throw err;
      return { leadNo: await leadNoOf(app.db, e.id) };
    }
  });
}
