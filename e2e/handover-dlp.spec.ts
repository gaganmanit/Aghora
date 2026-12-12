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
async function signIn(browser: Browser, phone: string, password: string, mobile = false) {
  const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 950 } });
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
async function recordFix(page: Page, note: string, fileName: string) {
  await page.getByRole('button', { name: 'Record fix', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Record the fix', exact: true });
  await dialog.getByLabel('What was done', { exact: true }).fill(note);
  await dialog.locator('input[type="file"]').setInputFiles(photo(fileName));
  const submitted = page.waitForResponse((r) => /\/api\/rectifications\/[^/]+\/submit$/.test(r.url()) && r.request().method() === 'POST');
  await dialog.getByRole('button', { name: 'Mark fixed', exact: true }).click();
  expect((await submitted).status()).toBe(200);
  await expect(dialog).toHaveCount(0);
  await expect(badge(page)).toHaveText('Fixed, to check');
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
    await office.getByLabel('Defect liability period (months)', { exact: true }).fill('12');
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
    await site.locator('#fix-' + repairId).setInputFiles(photo('fictional-snag-repair-rechecked.png'));
    await expect(site.getByRole('img', { name: 'fictional-snag-repair-rechecked.png' })).toBeVisible();
    await site.getByRole('button', { name: 'Mark fixed', exact: true }).click();
    await expect(badge(site)).toHaveText('Fixed, to check');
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
