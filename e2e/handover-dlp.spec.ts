import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';

// Synthetic records only. This test never targets the owner's live ERP.
test.beforeEach(({ baseURL }) => {
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname)) {
    throw new Error('Handover checks require an isolated local ERP.');
  }
});
test.use({ actionTimeout: 15_000 });
const photo = (name: string) => ({
  name,
  mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
});
const badge = (page: Page) => page.getByRole('heading', { level: 1 }).locator('xpath=following-sibling::span[1]');
async function signIn(browser: Browser, phone: string, password: string, mobile = false, interceptReads = false) {
  // Intercept explicit status checks in the page, including on WebKit with a registered PWA.
  const context = await browser.newContext({ serviceWorkers: interceptReads ? 'block' : 'allow', viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 950 } });
  const page = await context.newPage();
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(phone);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}
async function choose(page: Page, name: string, value: string) {
  await expect(page.getByRole('combobox', { name, exact: true }).locator(`option[value="${value}"]`)).toBeAttached();
  await page.getByRole('combobox', { name, exact: true }).selectOption(value);
}
async function send(api: APIRequestContext, token: string, path: string, method = 'GET', data?: unknown, expected = method === 'POST' ? 201 : 200) {
  const response = await api.fetch(path, { method, headers: { authorization: 'Bearer ' + token }, ...(data === undefined ? {} : { data }) });
  expect(response.status(), await response.text()).toBe(expected);
  return response.json();
}
async function tokenOf(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('aghora.session')!).accessToken as string);
}
const repairDialog = (page: Page) => page.getByRole('dialog', { name: 'Record the fix', exact: true });
// Since Pass 4 the repair dialog stays open on its result, so any photo it could not confirm can
// still be downloaded. The person reads the result and closes it.
async function markFixed(page: Page, fileName: string) {
  const dialog = repairDialog(page);
  await dialog.locator('input[type="file"]').setInputFiles(photo(fileName));
  const submitted = page.waitForResponse((r) => /\/api\/rectifications\/[^/]+\/submit$/.test(r.url()) && r.request().method() === 'POST');
  await dialog.getByRole('button', { name: 'Mark fixed', exact: true }).click();
  expect((await submitted).status()).toBe(200);
  await expect(dialog.getByText('Repair submitted for checking.', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('region', { name: 'Unconfirmed local repair photos' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
  await expect(dialog).toHaveCount(0);
  await expect(badge(page)).toHaveText('Fixed, to check');
  await expect(page.getByRole('img', { name: fileName, exact: true })).toBeVisible();
}
async function recordFix(page: Page, note: string, fileName: string) {
  await page.getByRole('button', { name: 'Record fix', exact: true }).click();
  await repairDialog(page).getByLabel('What was done', { exact: true }).fill(note);
  await markFixed(page, fileName);
}
async function clearNotices(page: Page) {
  const notices = page.getByRole('status').getByRole('button', { name: 'Dismiss', exact: true });
  while (await notices.count()) await notices.first().click();
}
async function acceptFix(page: Page) {
  await page.getByRole('button', { name: 'Accept fix', exact: true }).click();
  await page.getByRole('dialog', { name: 'Accept this fix?', exact: true }).getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(badge(page)).toHaveText('Closed');
}

test('checks photographed repairs before handover and keeps retention held until defects are checked and DLP expires', async ({ browser, request }, info) => {
  const run = Date.now().toString(36).toUpperCase() + info.workerIndex;
  const ownerPhone = process.env.E2E_OWNER_PHONE ?? '9800000001';
  const ownerPassword = process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123';
  const login = await request.post('/api/auth/login', { data: { phone: ownerPhone, password: ownerPassword, device: 'local-handover-fixture' } });
  expect(login.ok()).toBe(true);
  const ownerToken = (await login.json()).accessToken;
  const api = (path: string, method = 'GET', data?: unknown, expected?: number) => send(request, ownerToken, path, method, data, expected);
  const project = await api('/api/projects', 'POST', { code: 'HDO-' + run, name: 'Handover fixture ' + run, type: 'turnkey', siteAddress: 'Fictional quality test site, Bhopal', stateCode: '23' });
  const contractor = await api('/api/parties', 'POST', { type: 'contractor', name: 'Handover repairs ' + run, trade: 'Civil' });
  const randomPhone = () => '96' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
  const supervisor = { name: 'Handover supervisor ' + run, phone: randomPhone(), password: 'handover-supervisor-123', role: 'supervisor' };
  const manager = { name: 'Handover manager ' + run, phone: randomPhone(), password: 'handover-manager-123', role: 'manager' };
  const siteUser = await api('/api/users', 'POST', supervisor);
  await api('/api/users/' + siteUser.id + '/projects', 'PUT', { projectIds: [project.id] });
  await api('/api/users', 'POST', manager);
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const pages: Page[] = [];
  try {
    const site = await signIn(browser, supervisor.phone, supervisor.password, true);
    const office = await signIn(browser, manager.phone, manager.password);
    const owner = await signIn(browser, ownerPhone, ownerPassword);
    pages.push(site, office, owner);
    const siteToken = await tokenOf(site);
    const officeToken = await tokenOf(office);
    await site.goto('/snags/new');
    await choose(site, 'Site', project.id);
    await site.getByLabel('Unit', { exact: true }).fill('Villa 01');
    await site.getByLabel('Room or area', { exact: true }).fill('Bathroom');
    await site.getByLabel('What is wrong', { exact: true }).fill('Fictional tile has a hollow sound beside the drain');
    await choose(site, 'Trade', 'tiling');
    await choose(site, 'Contractor', contractor.id);
    await site.getByRole('button', { name: 'Log snag', exact: true }).click();
    await expect(site).toHaveURL(/\/snags\/new$/);
    await site.locator('input[type="file"]').setInputFiles(photo('fictional-defect-before.png'));
    const snagCreated = site.waitForResponse((r) => r.url().endsWith('/api/snags') && r.request().method() === 'POST');
    await site.getByRole('button', { name: 'Log snag', exact: true }).click();
    const snag = await (await snagCreated).json();
    await expect(site).toHaveURL(new RegExp('/snags/' + snag.id));
    await expect(site.getByRole('img', { name: 'fictional-defect-before.png' })).toBeVisible();
    await expect(badge(site)).toHaveText('Open');
    await clearNotices(site);
    await site.evaluate(() => window.scrollTo(0, 0));
    await site.screenshot({ path: info.outputPath('snag-mobile.png') });

    await office.goto('/handover/new');
    await choose(office, 'Site', project.id);
    // The unit normalisation must match the snag despite whitespace and letter case.
    await office.getByLabel('Unit', { exact: true }).fill('villa   01');
    await office.getByLabel('Keys received by', { exact: true }).fill('Fictional customer ' + run);
    await office.getByLabel('Handover date', { exact: true }).fill(today);
    await office.getByLabel('Defect repair period (months)', { exact: true }).fill('12');
    // Pass 10, 4.3: the checklist starts unticked; everything here is handed over.
    await office.getByRole('button', { name: 'Tick all', exact: true }).click();
    const handoverCreated = office.waitForResponse((r) => r.url().endsWith('/api/handovers') && r.request().method() === 'POST');
    await office.getByRole('button', { name: 'Save handover', exact: true }).click();
    const handover = await (await handoverCreated).json();
    await expect(office).toHaveURL(new RegExp('/handover/' + handover.id));
    await expect(office.getByText(/1 snag is still open/)).toBeVisible();
    const blocked = office.waitForResponse((r) => r.url().endsWith('/api/handovers/' + handover.id + '/submit'));
    await office.getByRole('button', { name: 'Send for issue', exact: true }).click();
    const denied = await blocked;
    expect(denied.status()).toBe(409);
    expect((await denied.json()).code).toBe('SNAGS_OPEN');
    expect((await api('/api/handovers/' + handover.id)).status).toBe('draft');
    await office.screenshot({ path: info.outputPath('handover-held-desktop.png') });
    await send(request, siteToken, '/api/handovers/' + handover.id + '/submit', 'POST', {}, 403);

    await recordFix(site, 'Fictional tile replaced and bedding repaired', 'fictional-snag-repair.png');
    const fixedSnag = await api('/api/snags/' + snag.id);
    const repairId = fixedSnag.fixes.find((f: { status: string }) => f.status === 'submitted').id;
    await send(request, siteToken, '/api/rectifications/' + repairId + '/approve', 'POST', {}, 403);
    await office.goto('/snags/' + snag.id);
    await office.getByRole('button', { name: 'Not fixed', exact: true }).click();
    const rejection = office.getByRole('dialog', { name: 'Not fixed?', exact: true });
    await rejection.getByLabel('What is still wrong', { exact: true }).fill('Fictional review requires a clearer photo at the drain');
    await rejection.getByRole('button', { name: 'Send back', exact: true }).click();
    await expect(badge(office)).toHaveText('Open');
    await site.reload();
    await expect(site.getByText('Sent back: Fictional review requires a clearer photo at the drain')).toBeVisible();
    // Since Pass 4 a sent-back repair continues in the same dialog, with its saved note and photo.
    await site.getByRole('button', { name: 'Continue repair', exact: true }).click();
    await expect(repairDialog(site).getByRole('textbox', { name: 'What was done', exact: true })).toHaveValue('Fictional tile replaced and bedding repaired');
    await expect(repairDialog(site).getByRole('img', { name: 'fictional-snag-repair.png', exact: true })).toBeVisible();
    await markFixed(site, 'fictional-snag-repair-rechecked.png');
    const resubmitted = (await api('/api/snags/' + snag.id)).fixes;
    expect(resubmitted).toHaveLength(1);
    expect(resubmitted[0]).toMatchObject({ id: repairId, status: 'submitted' });
    expect(resubmitted[0].attachments.map((a: { filename: string }) => a.filename).sort()).toEqual(['fictional-snag-repair-rechecked.png', 'fictional-snag-repair.png']);
    await office.reload();
    await acceptFix(office);
    await office.goto('/handover/' + handover.id);
    await expect(office.getByText('1 of 1 closed', { exact: true })).toBeVisible();
    await office.getByRole('button', { name: 'Send for issue', exact: true }).click();
    await expect(badge(office)).toHaveText('Submitted');
    await send(request, officeToken, '/api/handovers/' + handover.id + '/approve', 'POST', {}, 403);
    await owner.goto('/handover/' + handover.id);
    await owner.getByRole('button', { name: 'Issue certificate', exact: true }).click();
    await owner.getByRole('dialog', { name: /Issue the certificate/ }).getByRole('button', { name: 'Issue', exact: true }).click();
    await expect(badge(owner)).toHaveText('Issued');
    const issued = await api('/api/handovers/' + handover.id);
    expect(issued).toMatchObject({ status: 'posted', dlpActive: true, snags: { total: 1, closed: 1, pending: [] } });
    expect(issued.docNo).toMatch(/^HC\//);
    expect(issued.issuedAt).toBeTruthy();
    await send(request, ownerToken, '/api/handovers/' + handover.id + '/approve', 'POST', {}, 409);
    await clearNotices(owner);
    await owner.screenshot({ path: info.outputPath('handover-issued-desktop.png') });
    await owner.getByRole('link', { name: 'Certificate', exact: true }).click();
    await expect(owner.getByRole('heading', { name: 'Handover certificate', exact: true })).toBeVisible();
    await expect(owner.getByText(issued.docNo, { exact: true })).toBeVisible();
    await owner.emulateMedia({ media: 'print' });
    await expect(owner.getByRole('button', { name: 'Print', exact: true })).toBeHidden();
    await owner.screenshot({ path: info.outputPath('handover-certificate-desktop.png'), fullPage: true });
    await owner.emulateMedia({ media: 'screen' });

    const gatePath = '/api/dlp/retention-gate?' + new URLSearchParams({ projectId: project.id, contractorId: contractor.id });
    expect(await api(gatePath)).toMatchObject({ blocked: true, dlpExpired: false, handedOverUnits: 1 });
    await office.goto('/handover/' + handover.id);
    await office.getByRole('button', { name: 'Log defect', exact: true }).click();
    const ticketForm = office.getByRole('dialog', { name: 'Log a defect in villa   01', exact: true });
    await ticketForm.getByLabel('What is wrong', { exact: true }).fill('Fictional seepage reported after handover');
    await choose(office, 'Route to contractor', contractor.id);
    await ticketForm.locator('input[type="file"]').setInputFiles(photo('fictional-dlp-before.png'));
    const ticketCreated = office.waitForResponse((r) => r.url().endsWith('/api/dlp-tickets') && r.request().method() === 'POST');
    await ticketForm.getByRole('button', { name: 'Log ticket', exact: true }).click();
    const ticket = await (await ticketCreated).json();
    await expect(office).toHaveURL(new RegExp('/handover/tickets/' + ticket.id));
    const afterDlp = new Date(new Date(issued.dlpEndsOn + 'T00:00:00Z').valueOf() + 86_400_000).toISOString().slice(0, 10);
    const laterGate = gatePath + '&asOf=' + afterDlp;
    expect(await api(laterGate)).toMatchObject({ blocked: true, dlpExpired: true, openTickets: [{ id: ticket.id }] });
    await send(request, ownerToken, '/api/handovers/' + handover.id + '/cancel', 'POST', { comment: 'Fictional duplicate withdrawal' }, 409);
    await site.goto('/handover/tickets/' + ticket.id);
    await recordFix(site, 'Fictional leak sealed and water test completed', 'fictional-dlp-repair.png');
    expect(await api(laterGate)).toMatchObject({ blocked: true, openTickets: [{ id: ticket.id, status: 'fixed' }] });
    await site.setViewportSize({ width: 320, height: 740 });
    await expect(site.getByRole('button', { name: 'Accept fix', exact: true })).toHaveCount(0);
    expect(await site.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await clearNotices(site);
    const repairCard = site.getByRole('heading', { name: 'Repair', exact: true }).locator('xpath=ancestor::section[1]');
    await repairCard.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await expect(site.getByText('Fictional leak sealed and water test completed', { exact: true })).toBeInViewport();
    await site.screenshot({ path: info.outputPath('dlp-fix-awaiting-check-mobile.png') });
    await office.reload();
    await acceptFix(office);
    expect(await api(laterGate)).toMatchObject({ blocked: false, dlpExpired: true, openTickets: [], reasons: [] });
    expect(await api(gatePath)).toMatchObject({ blocked: true, dlpExpired: false, openTickets: [] });
    await clearNotices(office);
    await office.screenshot({ path: info.outputPath('dlp-checked-desktop.png') });
    await send(request, siteToken, gatePath, 'GET', undefined, 403);
  } finally {
    await Promise.all(pages.map((page) => page.context().close()));
  }
});

test('retains issued warranties and checks certificate status again before printing', async ({ browser, request }, info) => {
  const run = Date.now().toString(36).toUpperCase() + info.workerIndex;
  const ownerPhone = process.env.E2E_OWNER_PHONE ?? '9800000001';
  const ownerPassword = process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123';
  const page = await signIn(browser, ownerPhone, ownerPassword, true, true);
  try {
    const owner = await tokenOf(page);
    const api = (path: string, method = 'GET', data?: unknown, status?: number) => send(request, owner, path, method, data, status);
    const project = await api('/api/projects', 'POST', {
      code: 'HCS-' + run, name: 'Fictional handover ' + run, type: 'turnkey', siteAddress: 'Fictional residence in Bhopal', stateCode: '23',
    });
    const manager = { name: 'Certificate preparer ' + run, phone: '96' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0'), password: 'fixture-approval-123', role: 'manager' };
    await api('/api/users', 'POST', manager);
    const login = await request.post('/api/auth/login', { data: { phone: manager.phone, password: manager.password, device: 'Local certificate fixture' } });
    expect(login.ok()).toBe(true);
    const office = (await login.json()).accessToken;
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const draft = await send(request, office, '/api/handovers', 'POST', {
      projectId: project.id, unit: 'Villa 7', handoverDate: today, receivedBy: 'Fictional recipient',
      checklist: [{ label: 'Entry keys', handed: true }, { label: 'Electrical drawings', handed: true }], dlpMonths: 12,
    });
    const path = '/api/handovers/' + draft.id;
    await send(request, office, path + '/submit', 'POST', {}, 200);
    const warranty = (item: string) => api('/api/warranties', 'POST', {
      projectId: project.id, unit: 'villa   7', item, category: 'pump', vendorName: 'Fictional pump supplier',
      startDate: today, periodMonths: 24, reference: 'COVER-' + run,
    });
    const original = await warranty('Original booster pump');
    const issued = await api(path + '/approve', 'POST', {}, 200);
    expect(issued.status).toBe('posted');
    await api('/api/warranties/' + original.id, 'PATCH', { active: false });
    const replacement = await warranty('Later replacement');
    expect((await api(path)).warranties).toMatchObject([{ id: replacement.id }]);

    const url = '/handover/' + draft.id + '/certificate';
    await page.goto(url);
    const certificate = page.getByRole('article', { name: 'Handover certificate' });
    await expect(certificate.getByText(issued.docNo, { exact: true })).toBeVisible();
    await expect(certificate.getByText(original.item, { exact: true })).toBeVisible();
    await expect(certificate).not.toContainText(replacement.item);
    await expect(certificate).not.toContainText('WITHDRAWN');
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 970 });
      await clearNotices(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect(await certificate.evaluate(el => [el.scrollWidth - el.clientWidth, ...Array.from(el.querySelectorAll('td,th'), cell => cell.scrollWidth - cell.clientWidth)].every(n => n <= 1))).toBe(true);
      await page.screenshot({ path: info.outputPath('certificate-issued-' + width + '.png'), fullPage: true, animations: 'disabled' });
    }
    await page.evaluate(() => { window.print = () => {
      const root = document.documentElement;
      root.dataset.prints = String(Number(root.dataset.prints || 0) + 1);
      root.dataset.statusWhenPrinted = document.querySelector('article')?.textContent?.includes('WITHDRAWN') ? 'withdrawn' : 'issued';
    }; });
    const print = page.getByRole('button', { name: 'Print', exact: true });
    const html = page.locator('html');
    const checkPrint = async (expected: number) => {
      const checked = page.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() === 'GET');
      await print.click();
      expect((await checked).status()).toBe(expected);
    };
    await page.route('**' + path, route => route.fulfill({ status: 503, json: { code: 'UNAVAILABLE', message: 'Fictional interruption' } }), { times: 1 });
    await checkPrint(503);
    await expect(page.getByText(/Could not refresh the certificate/)).toBeVisible();
    expect(await html.getAttribute('data-prints')).toBeNull();
    await checkPrint(200);
    await expect(html).toHaveAttribute('data-prints', '1');
    await expect(html).toHaveAttribute('data-status-when-printed', 'issued');
    const withdrawn = await api(path + '/cancel', 'POST', { comment: 'Synthetic withdrawal before reprint' }, 200);
    expect(withdrawn.status).toBe('cancelled');
    await checkPrint(200);
    await expect(page.getByText(/The certificate has changed/)).toBeVisible();
    await expect(certificate).toContainText('WITHDRAWN');
    await expect(certificate).toContainText(original.item);
    await expect(certificate).not.toContainText(replacement.item);
    await expect(html).toHaveAttribute('data-prints', '1');
    await checkPrint(200);
    await expect(html).toHaveAttribute('data-prints', '2');
    await expect(html).toHaveAttribute('data-status-when-printed', 'withdrawn');
    await page.emulateMedia({ media: 'print' });
    await expect(print).toBeHidden();
    await expect(certificate.getByText('WITHDRAWN', { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('certificate-withdrawn.png'), fullPage: true, animations: 'disabled' });
    if (browser.browserType().name() === 'chromium')
      await page.pdf({ path: info.outputPath('withdrawn-certificate.pdf'), format: 'A4', printBackground: true });
    await page.emulateMedia({ media: 'screen' });
    await page.route('**' + path, route => route.fulfill({ status: 403, json: { code: 'FORBIDDEN', message: 'Fictional access change' } }), { times: 1 });
    await checkPrint(403);
    await expect(certificate).toHaveCount(0);
    await expect(print).toHaveCount(0);
    await expect(html).toHaveAttribute('data-prints', '2');

    const unissued = await send(request, office, '/api/handovers', 'POST', {
      projectId: project.id, unit: 'Villa 8', handoverDate: today, receivedBy: 'Fictional recipient',
      dlpMonths: 12, checklist: [{ label: 'Keys', handed: true }],
    });
    const discarded = await send(request, office, '/api/handovers/' + unissued.id + '/discard', 'POST', {}, 200);
    expect(discarded).toMatchObject({ status: 'cancelled', docNo: null, issuedAt: null });
    await page.goto('/handover/' + unissued.id + '/certificate');
    await expect(certificate).toContainText('DISCARDED');
    await expect(certificate).not.toContainText('was handed over');
    await expect(certificate).not.toContainText('WITHDRAWN');
  } finally {
    await page.context().close();
  }
});
