import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

// Every mutation creates a new fictional record on the isolated local ERP.
test.beforeEach(({ baseURL }) => {
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname))
    throw new Error('Use an isolated local ERP for booking recovery.');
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

test('replaces a cancelled booking with the same client and recovers its lost response without submitting twice', async ({ page, playwright, request }, info) => {
  const login = await request.post('/api/auth/login', { data: {
    phone: process.env.E2E_OWNER_PHONE ?? '9800000001', password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123',
    device: 'Local booking recovery fixture',
  } });
  expect(login.status()).toBe(200);
  const api = await playwright.request.newContext({
    baseURL: info.project.use.baseURL,
    extraHTTPHeaders: { authorization: 'Bearer ' + (await login.json()).accessToken },
  });
  try {
    const run = Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();
    const date = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    const lead = await call(api, '/api/leads', {
      name: 'Fictional booking recovery ' + run, phone: '96' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0'),
      source: 'walk_in', path: 'turnkey', location: 'Fictional recovery site, Bhopal',
    });
    const tiers = await call(api, '/api/quote-tiers');
    const draft = await call(api, '/api/quotations', {
      leadId: lead.id, quoteDate: date, validUntil: date,
      floors: [{ name: 'Ground floor', areaSqft: '1000' }],
      tiers: tiers.map((tier: { tier: string; ratePaise: number }) => ({ tier: tier.tier, ratePaise: tier.ratePaise })),
      stages: [{ name: 'Advance', bps: 1000 }, { name: 'Handover', bps: 9000 }],
    });
    const quotePath = '/api/quotations/' + draft.id;
    for (const step of ['submit', 'approve', 'send', 'accept'])
      await call(api, quotePath + '/' + step, step === 'accept' ? { tier: 'premium' } : {}, 200);
    const convertPath = '/api/leads/' + lead.id + '/convert';
    const first = await call(api, convertPath, {
      quotationId: draft.id, tier: 'premium', client: { name: 'Fictional existing buyer ' + run },
      project: { code: 'CAN-' + run, name: 'Fictional cancelled house ' + run, siteAddress: 'Bhopal', stateCode: '23' },
      bookingDate: date,
    });
    expect(first).toMatchObject({ stage: 'pre_booking', agreementDate: null, signedAgreement: null });
    expect((await call(api, '/api/bookings/' + first.id + '/cancel', { reason: 'Local isolated booking recovery check' }, 200)).stage).toBe('cancelled');
    expect(await call(api, quotePath)).toMatchObject({
      status: 'posted', acceptedTier: 'premium', booking: { id: first.id, stage: 'cancelled' },
    });
    await signIn(page);
    await page.goto('/quotations/' + draft.id);
    await page.getByRole('link', { name: first.bookingNo, exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('cancelled-booking-phone.png') });
    await expect(page.getByText(/Cancelled booking/)).toBeVisible();
    await expect(page.getByRole('link', { name: first.bookingNo, exact: true })).toHaveAttribute('href', '/bookings/' + first.id);
    await page.getByRole('button', { name: 'Convert to booking', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: 'Convert to a booking', exact: true });
    await expect(drawer.getByRole('tab', { name: 'Existing client', exact: true })).toHaveAttribute('aria-selected', 'true');
    await drawer.getByRole('combobox', { name: 'Client', exact: true }).selectOption(first.clientPartyId);
    await drawer.getByLabel('Project code', { exact: false }).fill('REP-' + run);
    await drawer.getByLabel('Project name', { exact: false }).fill('Fictional replacement house ' + run);
    let attempts = 0;
    let committed: { id: string; bookingNo: string } | undefined;
    await page.route('**' + convertPath, async (route) => {
      attempts++;
      const response = await route.fetch();
      expect(response.status(), await response.text()).toBe(201);
      committed = await response.json();
      // The database committed. Only this browser loses the response.
      await route.abort('failed');
    });
    await drawer.getByRole('button', { name: 'Create booking', exact: true }).click();
    await expect.poll(() => committed?.id).toBeTruthy();
    const recovered = drawer.getByRole('link', { name: 'Open booking ' + committed!.bookingNo, exact: true });
    await expect(recovered).toBeVisible();
    expect(attempts).toBe(1);
    await expect(drawer.getByRole('button', { name: 'Create booking', exact: true })).toHaveCount(0);
    await recovered.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('booking-response-recovered-phone.png') });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const replacement = await call(api, '/api/bookings/' + committed!.id);
    expect(replacement).toMatchObject({
      stage: 'pre_booking', tier: 'premium', quotationId: draft.id, clientPartyId: first.clientPartyId,
      agreementDate: null, signedAgreement: null,
    });
    expect(replacement.id).not.toBe(first.id);
    expect(replacement.receipts).toEqual([]);
    expect(replacement.money).toMatchObject({ demandedPaise: 0, receivedPaise: 0 });
    const cancelled = await call(api, '/api/bookings/' + first.id);
    expect(cancelled).toMatchObject({ stage: 'cancelled', agreementDate: null, signedAgreement: null });
    const freshQuote = await call(api, quotePath);
    expect(freshQuote).toMatchObject({ acceptedTier: 'premium', booking: { id: replacement.id, stage: 'pre_booking' } });
    const freshLead = await call(api, '/api/leads/' + lead.id);
    expect(freshLead.bookings.map((booking: { id: string; stage: string }) => ({ id: booking.id, stage: booking.stage }))).toEqual([
      { id: replacement.id, stage: 'pre_booking' }, { id: first.id, stage: 'cancelled' },
    ]);
    const accounts = await call(api, '/api/accounts');
    for (const code of ['1130', '2160']) {
      const account = accounts.find((row: { code: string }) => row.code === code);
      expect(account).toBeTruthy();
      const ledger = await call(api, '/api/reports/ledger?' + new URLSearchParams({
        accountId: account.id, partyId: first.clientPartyId, from: date, to: date,
      }));
      expect(ledger.rows).toEqual([]);
      expect(ledger.closingPaise).toBe(0);
    }
    await recovered.click();
    await expect(page).toHaveURL(new RegExp('/bookings/' + replacement.id + '$'));
    await expect(page.getByText('Pre-booking', { exact: true }).first()).toBeVisible();
    expect(attempts).toBe(1);
  } finally {
    await api.dispose();
  }
});
