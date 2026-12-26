import { randomInt, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { photo } from './asset-fixture';
import { localCompany } from './local-company';

test.use({ serviceWorkers: 'block', actionTimeout: 12_000 });

type Attachment = { id: string; filename: string; size: number; uploadedBy: string };
type Repair = { id: string; note: string; status: string; createdBy: string; attachments: Attachment[];
  history: Array<{ action: string; actorId: string }> };
type Defect = { id: string; status: string; fixes: Repair[] };
type Handover = { id: string; unit: string; status: string; docNo: string | null; updatedAt: string;
  checklist: Array<{ label: string; handed: boolean; note?: string | null }>; notes: string | null };

// Real local writes are restricted by both the explicit fixture flag and localCompany's
// loopback, fictional owner and company checks before creating any records.
test('recovers one stored repair photo and submits once for a separate reviewer to accept', async ({ page, browser, baseURL }, info) => {
  test.skip(process.env.E2E_P4_RECORDS !== 'disposable-company', 'Requires disposable local records.');
  const { request, today } = await localCompany(page, baseURL);
  const run = randomUUID().slice(0, 8).toUpperCase();
  const owner = await request<{ id: string }>('me');
  const project = await request('projects', { code: 'FIX-' + run, name: 'Example repair site ' + run,
    type: 'turnkey', siteAddress: 'Fictional repair site', stateCode: '23' });
  const reviewerCredentials = { phone: '96' + String(randomInt(100_000_000)).padStart(8, '0'), password: 'fictional-reviewer-123' };
  const reviewer = await request('users', { ...reviewerCredentials, name: 'Example repair reviewer ' + run, role: 'manager' });
  const snag = await request<Defect>('snags', { projectId: project.id, unit: 'Example repair unit ' + run,
    location: 'Fictional bathroom', description: 'Fictional loose tile for interrupted repair check', category: 'tiling',
    severity: 'major', assigneeType: 'user', assigneeUserId: owner.id, dueDate: today });
  const unrelated = await request<Handover>('handovers', { projectId: project.id, unit: 'Other example unit ' + run,
    handoverDate: today, receivedBy: 'Fictional resident', dlpMonths: 12,
    checklist: [{ label: 'Fictional keys', handed: true }], notes: 'Unrelated handover must remain unchanged' });
  const handoverBefore = await request<Handover>('handovers/' + unrelated.id);
  const unchangedHandover = (h: Handover) => ({ id: h.id, unit: h.unit, status: h.status, docNo: h.docNo,
    updatedAt: h.updatedAt, checklist: h.checklist, notes: h.notes });
  const counts = { creates: 0, uploads: 0, submits: 0, approves: 0 };
  const keys: string[] = [], storedFiles: string[] = [];
  page.on('request', req => {
    if (req.method() !== 'POST') return;
    const path = new URL(req.url()).pathname;
    if (path === '/api/snags/' + snag.id + '/fixes') counts.creates++;
    if (/^\/api\/rectifications\/[^/]+\/submit$/.test(path)) counts.submits++;
    if (/^\/api\/rectifications\/[^/]+\/approve$/.test(path)) counts.approves++;
  });
  await page.exposeFunction('observeRepairPhoto', (key: string, stored?: string) => {
    if (stored) storedFiles.push(stored);
    else { counts.uploads++; keys.push(key); }
  });
  // Preserve each browser's original multipart bytes, including WebKit. Let the real
  // server store the photo before hiding its successful reply from the application.
  await page.addInitScript(() => {
    const observe = (window as Window & { observeRepairPhoto?: (key: string, stored?: string) => Promise<void> }).observeRepairPhoto!;
    const send = window.fetch.bind(window);
    let interrupted = false;
    window.fetch = async (input, init) => {
      const address = input instanceof Request ? input.url : String(input);
      if (new URL(address, location.origin).pathname !== '/api/files' || init?.method !== 'POST'
        || !(init.body instanceof FormData) || init.body.get('docType') !== 'rectification') return send(input, init);
      const key = String(init.body.get('requestId'));
      await observe(key);
      const response = await send(input, init);
      if (response.ok && !interrupted) {
        interrupted = true;
        await observe(key, (await response.clone().json() as { id: string }).id);
        throw new TypeError('Synthetic interruption after storing repair photo');
      }
      return response;
    };
  });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto('/snags/' + snag.id);
  await page.getByRole('button', { name: 'Record fix', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Record the fix', exact: true });
  const note = 'Fictional tile reset with new bedding ' + run;
  await dialog.getByRole('textbox', { name: 'What was done', exact: true }).fill(note);
  await dialog.locator('input[type=file]').setInputFiles({ ...photo, name: 'example-after-repair.png' });
  await dialog.getByRole('button', { name: 'Mark fixed', exact: true }).click();
  const check = dialog.getByRole('button', { name: 'Check saved repair', exact: true });
  await expect(check).toBeEnabled();
  expect(counts).toEqual({ creates: 1, uploads: 1, submits: 0, approves: 0 });
  expect(keys).toHaveLength(1); expect(keys[0]).toMatch(/^[a-f0-9-]{36}$/); expect(storedFiles).toHaveLength(1);
  await expect(dialog.getByRole('textbox', { name: 'What was done', exact: true })).toHaveValue(note);
  await expect(dialog.getByRole('img', { name: 'Photo 1', exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Mark fixed', exact: true })).toBeDisabled();
  const interrupted = await request<Defect>('snags/' + snag.id);
  expect(interrupted.status).toBe('open'); expect(interrupted.fixes).toHaveLength(1);
  const repairId = interrupted.fixes[0]!.id;
  expect(interrupted.fixes[0]).toMatchObject({ status: 'draft', note, createdBy: owner.id,
    attachments: [{ id: storedFiles[0], filename: 'example-after-repair.png', size: photo.buffer.length }] });
  await page.screenshot({ path: info.outputPath('repair-interrupted-1440.png'), animations: 'disabled' });

  await check.click();
  await expect(dialog.getByText('Saved repair checked', { exact: true })).toBeVisible();
  const proceed = dialog.getByRole('button', { name: 'Continue checked repair', exact: true });
  await expect(proceed).toBeEnabled();
  expect(counts).toEqual({ creates: 1, uploads: 1, submits: 0, approves: 0 });
  await proceed.click();
  await expect(dialog.getByRole('button', { name: 'Mark fixed', exact: true })).toBeEnabled();
  // Continue is acknowledgement only. A separate deliberate action submits the repair.
  expect(counts).toEqual({ creates: 1, uploads: 1, submits: 0, approves: 0 });
  await dialog.getByRole('button', { name: 'Mark fixed', exact: true }).click();
  await expect(dialog.getByText('Repair submitted for checking.', { exact: true })).toBeVisible();
  expect(counts).toEqual({ creates: 1, uploads: 1, submits: 1, approves: 0 });
  const submitted = await request<Defect>('snags/' + snag.id);
  expect(submitted.status).toBe('fixed'); expect(submitted.fixes).toHaveLength(1);
  expect(submitted.fixes[0]).toMatchObject({ id: repairId, status: 'submitted', note,
    attachments: [{ id: storedFiles[0], filename: 'example-after-repair.png' }] });
  expect(submitted.fixes[0]!.history.filter(step => step.action === 'submit')).toHaveLength(1);
  expect(submitted.fixes[0]!.history.filter(step => step.action === 'approve')).toHaveLength(0);
  expect(unchangedHandover(await request<Handover>('handovers/' + unrelated.id))).toEqual(unchangedHandover(handoverBefore));
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Marked fixed: an owner or manager checks the after-photos.', { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('repair-awaiting-review-1440.png'), animations: 'disabled' });

  const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 960 }, serviceWorkers: 'block' });
  const origin = new URL(baseURL!).origin;
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const office = await context.newPage();
  let approvals = 0;
  office.on('request', req => { if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/rectifications/' + repairId + '/approve') approvals++; });
  try {
    await office.goto('/login');
    await office.getByLabel('Phone number').fill(reviewerCredentials.phone);
    await office.getByLabel('Password', { exact: true }).fill(reviewerCredentials.password);
    await office.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(office).not.toHaveURL(/\/login/);
    await office.goto('/approvals');
    const review = office.locator('a[href="/snags/fixes/' + repairId + '"]');
    await expect(review).toHaveAccessibleName('Review repair');
    await review.click();
    await expect(office).toHaveURL(new RegExp('/snags/' + snag.id + '$'));
    await expect(office.getByRole('img', { name: 'example-after-repair.png', exact: true })).toBeVisible();
    await office.getByRole('button', { name: 'Accept fix', exact: true }).click();
    const acceptance = office.getByRole('dialog', { name: 'Accept this fix?', exact: true });
    await acceptance.getByRole('button', { name: 'Accept', exact: true }).click();
    await expect(office.getByText('Fix checked and accepted.', { exact: true })).toBeVisible();
    const accepted = await request<Defect>('snags/' + snag.id);
    expect(accepted.status).toBe('closed'); expect(accepted.fixes).toHaveLength(1);
    expect(accepted.fixes[0]).toMatchObject({ id: repairId, status: 'posted', attachments: [{ id: storedFiles[0] }] });
    expect(accepted.fixes[0]!.attachments).toHaveLength(1);
    expect(accepted.fixes[0]!.history.filter(step => step.action === 'submit')).toHaveLength(1);
    expect(accepted.fixes[0]!.history.filter(step => step.action === 'approve')).toEqual([expect.objectContaining({ actorId: reviewer.id })]);
    expect(approvals).toBe(1); expect(counts).toEqual({ creates: 1, uploads: 1, submits: 1, approves: 0 });
    expect(unchangedHandover(await request<Handover>('handovers/' + unrelated.id))).toEqual(unchangedHandover(handoverBefore));
    await office.screenshot({ path: info.outputPath('repair-accepted-1440.png'), animations: 'disabled' });
  } finally { await context.close(); }
});

test('continues a sent-back defect-period repair and keeps the issued handover unchanged', async ({ page, baseURL }, info) => {
  test.skip(process.env.E2E_P4_RECORDS !== 'disposable-company', 'Requires disposable local records.');
  const { request, photo: attach, today } = await localCompany(page, baseURL);
  const run = randomUUID().slice(0, 8).toUpperCase();
  const site = await request('projects', { code: 'DL-' + run, name: 'Example apartments ' + run,
    type: 'turnkey', siteAddress: 'Fictional site', stateCode: '23' });
  const certificate = await request('handovers', {
    projectId: site.id, unit: 'Flat 4', handoverDate: today, receivedBy: 'Fictional resident', dlpMonths: 12,
    checklist: [{ label: 'Keys', handed: true }],
  });
  const handover = 'handovers/' + certificate.id;
  await request(handover + '/submit', {});
  await request(handover + '/approve', {});
  const issued = await request<Handover>(handover);
  expect(issued.status).toBe('posted');
  const ticket = await request('dlp-tickets', { projectId: site.id, handoverId: certificate.id,
    reportedOn: today, reportedBy: 'Fictional resident', description: 'Balcony damp patch',
    category: 'waterproofing', severity: 'major' });
  const ticketPath = 'dlp-tickets/' + ticket.id;
  const note = 'Repaired joint and checked runoff';
  const first = await request<Defect>(ticketPath + '/fixes', { note });
  const id = first.fixes[0]!.id;
  await attach('rectification', id);
  await request('rectifications/' + id + '/submit', {});
  const reviewer = { phone: '96' + String(randomInt(100_000_000)).padStart(8, '0'), password: 'fictional-reviewer-123' };
  await request('users', { ...reviewer, name: 'Fictional defect reviewer ' + run, role: 'manager' });
  const login = await page.request.post('/api/auth/login', { maxRedirects: 0, data: { ...reviewer, device: 'Local defect reviewer' } });
  expect(login.ok()).toBe(true);
  const returned = await page.request.post('/api/rectifications/' + id + '/reject', {
    maxRedirects: 0, data: { comment: 'Please include a second angle.' },
    headers: { authorization: 'Bearer ' + (await login.json()).accessToken },
  });
  expect(returned.status()).toBe(200);
  const before = await request<Defect>(ticketPath);
  const original = before.fixes[0]!.attachments[0]!.id;
  const writes: string[] = [];
  let evidence: string[] = [];
  page.on('request', req => {
    if (req.method() !== 'POST') return;
    const url = new URL(req.url()).pathname;
    if (url.endsWith('/fixes') || url.startsWith('/api/rectifications/') || url === '/api/files') writes.push(url);
    if (url.endsWith('/submit')) evidence = req.postDataJSON().expectedAttachmentIds;
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/handover/tickets/' + ticket.id);
  await page.getByRole('button', { name: 'Continue repair', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Record the fix', exact: true });
  await expect(dialog.getByRole('textbox', { name: 'What was done' })).toHaveValue(note);
  await expect(dialog.getByRole('img', { name: 'local-fixture.png', exact: true })).toBeVisible();
  await dialog.locator('input[type=file]').setInputFiles({ ...photo, name: 'second-angle.png' });
  expect(writes).toHaveLength(0);
  await expect(dialog.getByRole('img', { name: 'Photo 1', exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('repair-returned-390.png'), animations: 'disabled' });
  await dialog.getByRole('button', { name: 'Mark fixed' }).click();
  await expect(dialog.getByText('Repair submitted for checking.', { exact: true })).toBeVisible();
  expect(writes).toEqual(['/api/files', '/api/rectifications/' + id + '/submit']);
  const after = await request<Defect>(ticketPath);
  expect(after.status).toBe('fixed');
  expect(after.fixes).toHaveLength(1);
  const repair = after.fixes[0]!;
  expect(repair).toMatchObject({ id, note, status: 'submitted' });
  expect(repair.attachments).toHaveLength(2);
  expect(evidence).toContain(original);
  expect(evidence.slice().sort()).toEqual(repair.attachments.map(a => a.id).sort());
  expect(repair.history.filter(h => h.action === 'submit')).toHaveLength(2);
  expect(repair.history.filter(h => h.action === 'approve')).toHaveLength(0);
  const current = await request<Handover>(handover);
  expect(current).toMatchObject({ id: certificate.id, status: 'posted', updatedAt: issued.updatedAt, docNo: issued.docNo });
});
