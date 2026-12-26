import type { FastifyInstance } from 'fastify';
import { areaToMilli, milliToQty } from '@aghora/shared';
import { requireRole } from '../auth/guard.js';
import { DomainError } from '../errors.js';

export { actorAndAudit, forbidden, type AuditInfo } from '../procurement/common.js';

/** Owner, manager and accountant: the office, who see sales and JV records (never supervisors). */
export const officeOnly = (app: FastifyInstance) => [app.authenticate, requireRole('owner', 'manager', 'accountant')];

export const notFound = (what: string) => new DomainError('NOT_FOUND', 404, `${what} not found`);

/** A numeric(14,3) area as the API shows it ("1250.500"), or null. */
export const areaOut = (v: string | null | undefined): string | null => (v === null || v === undefined ? null : milliToQty(areaToMilli(v)));

/** The first day of the month of an ISO date. */
export const monthStart = (date: string) => `${date.slice(0, 7)}-01`;

/** ISO date `days` after `date`. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
