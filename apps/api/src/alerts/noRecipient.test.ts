import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { notifications } from '../db/schema/alerts.js';
import { users } from '../db/schema/identity.js';
import { evaluateEscalations, registerEscalationSource } from './escalations.js';
import { voucherWorld, call, type VoucherWorld } from '../test/fixtures.js';

/** Pass 11, 4.6 (research D1): an alert never goes to nobody. */
let w: VoucherWorld;
const HOUR = 3_600_000;
const items: Array<{ entityType: string; entityId: string; title: string; link: string; projectId: string; since: Date }> = [];
let ruleId: string;

const escalationsOf = (userId: string) =>
  w.db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.kind, 'escalation')));
const managersActive = (active: boolean) => w.db.update(users).set({ active }).where(eq(users.role, 'manager'));

beforeAll(async () => {
  w = await voucherWorld();
  registerEscalationSource('test_no_recipient', { label: 'Test item waiting', list: async () => items });
  const res = await call(w.app, w.owner, 'POST', '/api/escalations/rules', {
    name: 'Test waiting', source: 'test_no_recipient', level1Hours: 2, level2Hours: 48, level3Hours: 96, level1Role: 'manager', level2Role: 'accountant', level3Role: 'owner',
  });
  expect(res.statusCode, res.body).toBe(201);
  ruleId = res.json().id;
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('an alert to nobody', () => {
  it('with no manager, a level-1 manager alert reaches the owner', async () => {
    await managersActive(false);
    items.push({ entityType: 'test_item', entityId: w.vendorId, title: 'Gate pass waiting', link: '/escalations', projectId: w.projectId, since: new Date(Date.now() - 10 * HOUR) });
    expect((await evaluateEscalations(w.db)).opened).toBe(1);
    const mine = await escalationsOf(w.owner.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.title).toBe('Escalation level 1: Gate pass waiting (no active manager: sent to the owner)');
  });

  it('the rules list names unfilled roles', async () => {
    const rules = (await call(w.app, w.accountant, 'GET', '/api/escalations/rules')).json();
    expect(rules.find((r: { id: string }) => r.id === ruleId).unfilledRoles).toEqual(['manager']);
    await managersActive(true);
    const after = (await call(w.app, w.accountant, 'GET', '/api/escalations/rules')).json();
    expect(after.find((r: { id: string }) => r.id === ruleId).unfilledRoles).toEqual([]);
  });

  it('with a manager it reaches the manager', async () => {
    await managersActive(true);
    const ownerBefore = (await escalationsOf(w.owner.id)).length;
    items.length = 0;
    items.push({ entityType: 'test_item', entityId: w.clientId, title: 'Another pass waiting', link: '/escalations', projectId: w.projectId, since: new Date(Date.now() - 10 * HOUR) });
    await evaluateEscalations(w.db);
    expect((await escalationsOf(w.manager.id)).some((n) => n.title === 'Escalation level 1: Another pass waiting')).toBe(true);
    expect(await escalationsOf(w.owner.id)).toHaveLength(ownerBefore);
  });
});
