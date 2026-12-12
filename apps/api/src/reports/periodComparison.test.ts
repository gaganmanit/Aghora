import { expect, it } from 'vitest';
import { billWorld, call } from '../test/fixtures.js';

it('shows cross-month invoice tax in a separate reconciliation, including when the original period is locked', async () => {
  const w = await billWorld();
  try {
    const create = await call(w.app, w.accountant, 'POST', '/api/sales-invoices', {
      partyId: w.gstClientId, projectId: w.projectId, invoiceDate: '2026-11-18', placeOfSupply: '23',
      lines: [{ description: 'November stage', taxablePaise: 1_000_100, gstBps: 1800 }],
    });
    expect(create.statusCode, create.body).toBe(201);
    const invoiceId = create.json().id;
    const path = '/api/sales-invoices/' + invoiceId;
    for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
      const res = await call(w.app, user, 'POST', path + '/' + action, {});
      expect(res.statusCode, res.body).toBe(200);
    }
    const { docNo } = (await call(w.app, w.accountant, 'GET', path)).json();
    const view = (month: string) => call(w.app, w.accountant, 'GET', '/api/reports/gst-summary?month=' + month);
    const before = (await view('2026-11')).json();
    expect(before.output.totals).toEqual({ cgst: 90_009, sgst: 90_009, igst: 0 });
    expect(before.invoiceReversals).toEqual([]);
    expect((await call(w.app, w.owner, 'POST', '/api/periods/2026-11/lock')).statusCode).toBe(200);
    const cancel = await call(w.app, w.owner, 'POST', path + '/cancel', { date: '2026-12-05', comment: 'Correction' });
    expect(cancel.statusCode, cancel.body).toBe(200);
    for (const [month, sign] of [['2026-11', 1], ['2026-12', -1]] as const) {
      const summary = (await view(month)).json();
      const zero = { cgst: 0, sgst: 0, igst: 0 };
      expect(summary.output.totals).toEqual(zero);
      expect(summary.netPayable).toEqual(zero);
      const row = {
        invoiceId, docNo, invoiceDate: '2026-11-18', reversalDate: '2026-12-05',
        cgstPaise: sign * 90_009, sgstPaise: sign * 90_009, igstPaise: 0,
      };
      expect(summary.invoiceReversals).toEqual([row]);
      const reportPath = '/api/reports/invoice-reversals?month=' + month;
      expect((await call(w.app, w.manager, 'GET', reportPath)).json()).toEqual({ month, invoiceReversals: [row] });
      const csv = await call(w.app, w.accountant, 'GET', reportPath + '&format=csv');
      expect(csv.headers['content-disposition']).toBe(`attachment; filename="invoice-reversals-${month}.csv"`);
      const amount = sign === 1 ? '900.09' : '-900.09';
      expect(csv.body).toBe('Month,Invoice,Invoice date,Reversal date,CGST,SGST,IGST\r\n'
        + `${month},${docNo},2026-11-18,2026-12-05,${amount},${amount},0.00\r\n`);
      const original = await call(w.app, w.accountant, 'GET', '/api/reports/gst-summary?month=' + month + '&format=csv');
      expect(original.body).toMatch(/^Section,Rate %,Head,Taxable,Tax\r\n/);
      expect(original.body).not.toContain(docNo);
    }
    expect((await view('2027-01')).json().invoiceReversals).toEqual([]);
  } finally {
    await w.ctx.close();
  }
}, 30_000);
