import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { companyPanMismatch, SETTING_SCHEMAS } from '@aghora/shared';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import { DomainError } from '../errors.js';
import { findSetting, setSetting } from '../masters/settings.js';

/**
 * Pass 11, 1.3: the firm's PAN must be the one inside its GSTIN. These two keys get their own
 * routes (a static path wins over PUT /api/settings/:key), which save exactly as the general
 * route does after checking the other key: whichever is saved second is refused with
 * GSTIN_PAN_MISMATCH. Clearing either is always allowed.
 */
const PAIRED = { 'company.pan': 'company.gstin', 'company.gstin': 'company.pan' } as const;
type PairedKey = keyof typeof PAIRED;
const putBody = z.object({ value: z.unknown() }).strict();

export async function companyTaxSettingRoutes(app: FastifyInstance): Promise<void> {
  const save = async (key: PairedKey, req: FastifyRequest) => {
    const body = putBody.parse(req.body);
    const parsed = z.object({ value: SETTING_SCHEMAS[key] }).safeParse({ value: body.value });
    if (!parsed.success) throw parsed.error;
    const value = parsed.data.value as string | null;
    return app.db.transaction(async (tx) => {
      const existing = await findSetting(tx, key);
      if (!existing) throw new DomainError('SETTING_NOT_FOUND', 404, 'Setting not found');
      const other = (await findSetting(tx, PAIRED[key]))?.value;
      const otherText = typeof other === 'string' ? other : null;
      const mismatch = key === 'company.pan' ? companyPanMismatch(value, otherText) : companyPanMismatch(otherText, value);
      if (mismatch) throw new DomainError('GSTIN_PAN_MISMATCH', 422, mismatch);
      await setSetting(tx, key, value);
      await writeAudit(tx, { ...auditContext(req), action: 'update', entity: 'settings', entityId: key, before: { value: existing.value }, after: { value } });
      return { key, value };
    });
  };
  const guard = { preHandler: [app.authenticate, requirePermission('settings.write')] };
  app.put('/api/settings/company.pan', guard, (req) => save('company.pan', req));
  app.put('/api/settings/company.gstin', guard, (req) => save('company.gstin', req));
}
