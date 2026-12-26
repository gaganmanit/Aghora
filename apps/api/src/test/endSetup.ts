import { expect } from 'vitest';
import { attachReceipt, call, type VoucherWorld } from './fixtures.js';

/**
 * Pass 11, 4.13: posts one small voucher that names the world's project, which ends Getting started
 * (a user who has not chosen a design then gets the role or company default, as before).
 */
export async function endSetup(w: VoucherWorld): Promise<void> {
  const res = await call(w.app, w.accountant, 'POST', '/api/vouchers', {
    type: 'payment',
    date: '2026-12-20',
    narration: 'Fictional first site cost',
    lines: [
      { accountId: w.A['5100'], projectId: w.projectId, debitPaise: 1000 },
      { accountId: w.A['1110'], creditPaise: 1000 },
    ],
  });
  expect(res.statusCode, res.body).toBe(201);
  const id: string = res.json().id;
  await attachReceipt(w, id);
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    const r = await call(w.app, user, 'POST', `/api/vouchers/${id}/${action}`, {});
    expect(r.statusCode, r.body).toBe(200);
  }
}
