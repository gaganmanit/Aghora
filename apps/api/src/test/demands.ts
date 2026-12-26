import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { expect } from 'vitest';
import { parties } from '../db/schema/masters.js';
import { bookings, bookingStages } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { attachReceipt, billWorld, call, type BillWorld, type Signed } from './fixtures.js';

/**
 * Pass 13, Group 2: a booked client with stage demands, a bank account, and helpers to post a
 * demand and a receipt through the existing workflows. Fictional names and figures.
 */
export const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
export const refused = (res: { statusCode: number; body: string }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(JSON.parse(res.body).code).toBe(code);
};
export const CLIENT_BANK = {
  accountName: 'Aghora Buildcon (fictional)',
  accountNo: '50200012345678',
  ifsc: 'HDFC0001234',
  bankName: 'HDFC Bank',
  upiId: 'aghora@hdfcbank',
};

export async function demandWorld() {
  const w = await billWorld();
  await w.db.update(parties).set({ phone: '9826012345' }).where(eq(parties.id, w.gstClientId));
  await setSetting(w.db, 'company.client_bank', CLIENT_BANK);
  const accounts = ok(await call(w.app, w.owner, 'GET', '/api/accounts'));
  const bank = ok(
    await call(w.app, w.owner, 'POST', '/api/accounts', {
      code: '1121',
      name: 'Fictional SBI current',
      parentId: accounts.find((a: { code: string }) => a.code === '1120').id,
      isCashBank: true,
    }),
    201,
  ).id as string;
  const go = (user: Signed, method: 'GET' | 'POST' | 'PUT' | 'PATCH', path: string, body?: unknown) => call(w.app, user, method, path, body);

  let clients = 0;
  /** A new client of our own state with a phone, so each booking's money is its own. */
  async function client(name = `Mrs A. Sharma ${++clients} (fictional)`) {
    const [p] = await w.db
      .insert(parties)
      .values({
        type: 'client',
        name,
        phone: `98260${String(10000 + clients).slice(-5)}`,
        stateCode: '23',
      })
      .returning({ id: parties.id });
    return p!.id;
  }

  /** A booked turnkey contract of `valuePaise` before GST, at 18%, in two stages of half each, for a new client. */
  async function booking(valuePaise = 9_000_000, gstBps = 1800, projectId = w.projectId, clientPartyId?: string) {
    const clientId = clientPartyId ?? (await client());
    const [b] = await w.db
      .insert(bookings)
      .values({
        bookingNo: 'BK/G2/' + randomUUID().slice(0, 8),
        kind: 'turnkey',
        projectId,
        clientPartyId: clientId,
        bookingDate: '2026-12-01',
        agreementDate: '2026-12-01',
        agreementValuePaise: valuePaise,
        gstBps,
        stage: 'booked',
        createdBy: w.accountant.id,
      })
      .returning();
    const stages = await w.db
      .insert(bookingStages)
      .values([
        {
          bookingId: b!.id,
          lineNo: 1,
          name: 'Plinth',
          bps: 5000,
          amountPaise: valuePaise / 2,
        },
        {
          bookingId: b!.id,
          lineNo: 2,
          name: 'Roof slab',
          bps: 5000,
          amountPaise: valuePaise / 2,
        },
      ])
      .returning();
    return {
      id: b!.id,
      bookingNo: b!.bookingNo,
      clientId,
      stageIds: stages.map((s) => s.id),
    };
  }

  async function postInvoice(invoiceId: string) {
    ok(await go(w.accountant, 'POST', `/api/sales-invoices/${invoiceId}/submit`, {}));
    ok(await go(w.manager, 'POST', `/api/sales-invoices/${invoiceId}/verify`, {}));
    ok(await go(w.owner, 'POST', `/api/sales-invoices/${invoiceId}/approve`, {}));
  }

  /** Raises and posts the demand of stage `stageId`; returns the invoice id. */
  async function demand(bookingId: string, stageId: string, invoiceDate = '2026-12-20', dueDate?: string) {
    const { invoiceId } = ok(
      await go(w.accountant, 'POST', `/api/bookings/${bookingId}/stages/${stageId}/demand`, { invoiceDate, dueDate, earlyReason: 'Fictional stage done' }),
      201,
    );
    await postInvoice(invoiceId);
    return invoiceId as string;
  }

  async function postVoucher(voucherId: string) {
    await attachReceipt(w, voucherId);
    ok(await go(w.accountant, 'POST', `/api/vouchers/${voucherId}/submit`, {}));
    ok(await go(w.manager, 'POST', `/api/vouchers/${voucherId}/verify`, {}));
    ok(await go(w.owner, 'POST', `/api/vouchers/${voucherId}/approve`, {}));
  }

  /** A posted payment receipt of `amountPaise` into the bank on `date`; returns the voucher id. */
  async function receive(bookingId: string, amountPaise: number, date = '2026-12-22', extra: Record<string, unknown> = {}) {
    const { voucherId } = ok(
      await go(w.accountant, 'POST', `/api/bookings/${bookingId}/receipts`, {
        kind: 'payment',
        date,
        cashBankAccountId: bank,
        amountPaise,
        ...extra,
      }),
      201,
    );
    await postVoucher(voucherId);
    return voucherId as string;
  }

  return {
    ...w,
    bank,
    go,
    client,
    booking,
    demand,
    postInvoice,
    postVoucher,
    receive,
  };
}
export type DemandWorld = Awaited<ReturnType<typeof demandWorld>> & BillWorld;
