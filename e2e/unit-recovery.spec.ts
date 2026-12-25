import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

// Each mutation creates fictional data in the disposable local ERP.
test.beforeEach(({ baseURL }) => {
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname))
    throw new Error('Use an isolated local ERP for unit booking recovery.');
});
test.use({ serviceWorkers: 'block', viewport: { width: 390, height: 844 }, actionTimeout: 15000 });

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(process.env.E2E_OWNER_PHONE ?? '9800000001');
  await page.getByLabel('Password', { exact: true }).fill(process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
}
async function call(api: APIRequestContext, path: string, data?: unknown, expected = data === undefined ? 200 : 201) {
  const response = data === undefined ? await api.get(path) : await api.post(path, { data });
  expect(response.status(), await response.text()).toBe(expected);
  return response.json();
}
interface Unit { id: string; unitNo: string; status: string; bookingId: string | null }
interface Booking { id: string; bookingNo: string; clientPartyId: string; unitId: string; stage: string }
interface Party { id: string; name: string }

test('reserves a unit once, releases a cancelled hold and recovers a committed booking after its response is lost', async ({ page, request, playwright }, info) => {
  const login = await request.post('/api/auth/login', { data: {
    phone: process.env.E2E_OWNER_PHONE ?? '9800000001', password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123',
    device: 'Local unit recovery fixture',
  } });
  expect(login.status()).toBe(200);
  const api = await playwright.request.newContext({
    baseURL: info.project.use.baseURL,
    extraHTTPHeaders: { authorization: 'Bearer ' + (await login.json()).accessToken },
  });
  try {
    const run = Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();
    const date = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    const prefix = 'Fictional unit buyer ' + run;
    const project = await call(api, '/api/projects', {
      code: 'UR-' + run, name: 'Fictional unit recovery ' + run,
      type: 'development', stateCode: '23', siteAddress: 'Fictional site, Bhopal',
    });
    // Pass 11, 2.5: units on a development project are booked once it has a RERA number.
    const rera = await api.put('/api/projects/' + project.id + '/rera', { data: { reraNo: 'P-BPL-' + run, reraAccountId: null } });
    expect(rera.status(), await rera.text()).toBe(200);
    await call(api, '/api/units/bulk', {
      projectId: project.id,
      units: ['F-101', 'F-102'].map(unitNo => ({ unitNo, unitType: '2BHK', areaSqft: '1000', ratePaise: 400000 })),
    });
    const units = async (): Promise<Unit[]> => call(api, '/api/units?projectId=' + project.id);
    const [recoverUnit, raceUnit] = await units();
    expect(recoverUnit).toMatchObject({ unitNo: 'F-101', status: 'available', bookingId: null });
    expect(raceUnit).toMatchObject({ unitNo: 'F-102', status: 'available', bookingId: null });
    const postHold = (name: string) => api.post('/api/bookings', { data: {
      unitId: raceUnit!.id, client: { name }, bookingDate: date,
      agreementValuePaise: 400000000, gstBps: 500,
      stages: [{ name: 'On booking', bps: 1000 }, { name: 'On handover', bps: 9000 }],
    } });
    const race = await Promise.all([postHold(prefix + ' first'), postHold(prefix + ' second')]);
    expect(race.map(response => response.status()).sort()).toEqual([201, 409]);
    const winner: Booking = await race.find(response => response.status() === 201)!.json();
    expect((await race.find(response => response.status() === 409)!.json()).code).toBe('UNIT_NOT_AVAILABLE');
    expect((await units()).find(unit => unit.id === raceUnit!.id)).toMatchObject({ status: 'held', bookingId: winner.id });
    const raceParties: Party[] = await call(api, '/api/parties?type=client');
    expect(raceParties.filter(party => party.name.startsWith(prefix))).toHaveLength(1);
    const cancelled = await call(api, '/api/bookings/' + winner.id + '/cancel', { reason: 'Fictional unit recovery cancellation check' }, 200);
    expect(cancelled.stage).toBe('cancelled');
    expect((await units()).find(unit => unit.id === raceUnit!.id)).toMatchObject({ status: 'available', bookingId: null });

    await signIn(page);
    await page.goto('/units?projectId=' + project.id);
    await page.getByRole('button', { name: /F-101/ }).click();
    await page.getByRole('button', { name: 'Book this unit', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: 'Book unit F-101', exact: true });
    await drawer.getByRole('textbox', { name: 'Name as on the agreement', exact: true }).fill(prefix + ' recovered');
    let attempts = 0;
    let committed: Booking | undefined;
    await page.route('**/api/bookings', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      attempts++;
      const response = await route.fetch();
      expect(response.status(), await response.text()).toBe(201);
      committed = await response.json();
      // The database committed. Only this browser loses the success response.
      await route.abort('failed');
    });
    await drawer.getByRole('button', { name: 'Pre-book unit', exact: true }).click();
    await expect.poll(() => committed?.id).toBeTruthy();
    const recovered = drawer.getByRole('link', { name: 'Open booking ' + committed!.bookingNo, exact: true });
    await expect(recovered).toBeVisible();
    await expect(drawer.getByRole('button', { name: 'Pre-book unit', exact: true })).toHaveCount(0);
    expect(attempts).toBe(1);
    await recovered.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ animations: 'disabled', path: info.outputPath('unit-response-recovered-phone.png') });
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.screenshot({ animations: 'disabled', path: info.outputPath('unit-response-recovered-desktop.png') });

    const freshUnits = await units();
    expect(freshUnits).toHaveLength(2);
    expect(freshUnits.filter(unit => unit.status === 'held')).toEqual([expect.objectContaining({ id: recoverUnit!.id, bookingId: committed!.id })]);
    expect(freshUnits.find(unit => unit.id === raceUnit!.id)).toMatchObject({ status: 'available', bookingId: null });
    const bookings: Booking[] = await call(api, '/api/bookings?projectId=' + project.id);
    expect(bookings.map(booking => ({ id: booking.id, stage: booking.stage })).sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: winner.id, stage: 'cancelled' }, { id: committed!.id, stage: 'pre_booking' },
    ].sort((a, b) => a.id.localeCompare(b.id)));
    const parties: Party[] = await call(api, '/api/parties?type=client');
    expect(parties.filter(party => party.name.startsWith(prefix))).toHaveLength(2);
    expect(parties.filter(party => party.name === prefix + ' recovered')).toEqual([expect.objectContaining({ id: committed!.clientPartyId })]);
    const accounts: { id: string; code: string }[] = await call(api, '/api/accounts');
    for (const booking of [winner, committed!]) {
      const detail = await call(api, '/api/bookings/' + booking.id);
      expect(detail).toMatchObject({ agreementDate: null, tokenAmountPaise: null, receipts: [], commission: null });
      expect(detail.stages.every((stage: { invoiceId: string | null; state: string }) => stage.invoiceId === null && stage.state === 'pending')).toBe(true);
      expect(detail.money).toMatchObject({ demandedPaise: 0, receivedPaise: 0, advanceHeldPaise: 0, adjustedPaise: 0 });
      for (const code of ['1130', '2160']) {
        const account = accounts.find(row => row.code === code);
        expect(account).toBeTruthy();
        const ledger = await call(api, '/api/reports/ledger?' + new URLSearchParams({ accountId: account!.id, partyId: booking.clientPartyId, from: date, to: date }));
        expect(ledger.rows).toEqual([]);
        expect(ledger.closingPaise).toBe(0);
      }
    }
    await recovered.click();
    await expect(page).toHaveURL(new RegExp('/bookings/' + committed!.id + '$'));
    await expect(page.getByText('Pre-booking', { exact: true }).first()).toBeVisible();
    expect(attempts).toBe(1);
  } finally {
    await api.dispose();
  }
});
