import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

let w: BillWorld;
beforeAll(async () => { w = await billWorld(); });
afterAll(async () => { await w?.ctx.close(); });
async function report(query: string) {
  const response = await call(w.app, w.owner, 'GET', '/api/analytics?' + query);
  expect(response.statusCode, response.body).toBe(200);
  return response.json();
}

describe('Calendar boundaries across analytics and GST', () => {
  it('uses the actual fiscal year of an earlier report when the start is omitted', async () => {
    const historical = await report('to=2000-01-31');
    expect(historical.from).toBe('1999-04-01');
    expect(historical.cashflow.months).toHaveLength(10);
    expect(historical.cashflow.months.at(-1).month).toBe('2000-01');
  });


  it('rejects a start later than the implicit end date', async () => {
    expect((await call(w.app, w.owner, 'GET', '/api/analytics?from=9999-01-01')).statusCode).toBe(400);
  });

  it('ends at the last supported December and preserves zero-padded years', async () => {
    const last = await report('from=9999-11-28&to=9999-12-31');
    expect(last.cashflow.months.map((row: { month: string }) => row.month)).toEqual(['9999-11', '9999-12']);
    const first = await report('from=0999-12-31&to=1000-01-01');
    expect(first.cashflow.months.map((row: { month: string }) => row.month)).toEqual(['0999-12', '1000-01']);
  });

  it.each(['/api/analytics?gstPeriod=', '/api/gst/summary?period=', '/api/gst/gstr1?period='])(
    'validates the GST month for %s before calculating any amounts', async (url) => {
      expect((await call(w.app, w.owner, 'GET', url + '0000-12')).statusCode).toBe(400);
    },
  );
});
