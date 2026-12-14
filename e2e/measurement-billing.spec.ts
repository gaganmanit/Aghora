import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';

// Isolated fictional site records only. This journey posts and reverses accounting entries.
test.beforeEach(({ baseURL }) => {
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname))
    throw new Error('Use an isolated local ERP for measurement billing.');
});
test.use({ actionTimeout: 15000 });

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
async function choose(page: Page, label: string, value: string) {
  await page.getByRole('combobox', { name: label, exact: true }).selectOption(value);
}
async function call(api: APIRequestContext, path: string, data?: unknown, expected = data === undefined ? 200 : 201) {
  const response = data === undefined ? await api.get(path) : await api.post(path, { data });
  expect(response.status(), await response.text()).toBe(expected);
  return response.json();
}
const photo = { name: 'fictional-brickwork.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') };

test('verified phone measurements become retained RA bills with previous quantities and reversible ledgers', async ({ browser, playwright, request }, info) => {
  const run = Date.now().toString(36).toUpperCase();
  const ownerPhone = process.env.E2E_OWNER_PHONE ?? '9800000001';
  const ownerPassword = process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123';
  const login = await request.post('/api/auth/login', { data: { phone: ownerPhone, password: ownerPassword, device: 'Local measurement fixture' } });
  expect(login.ok()).toBe(true);
  const api = await playwright.request.newContext({ baseURL: info.project.use.baseURL, extraHTTPHeaders: { authorization: 'Bearer ' + (await login.json()).accessToken } });
  const pages: Page[] = [];
  const stage = 'Ground floor north wall';
  const roofStage = 'Roof band';
  const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  try {
    const project = await call(api, '/api/projects', { code: 'MB-' + run, name: 'Measurement site ' + run, type: 'turnkey', stateCode: '23', siteAddress: 'Fictional measurement test site, Bhopal' });
    const contractor = await call(api, '/api/contractors', { name: 'Measurement Civil Works ' + run, pan: 'ABCPS1234K', profile: { model: 'labour_only', defaultRetentionBps: 500 } });
    const phone = () => '95' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
    const users = [];
    for (const role of ['supervisor', 'manager', 'accountant'] as const) {
      const credentials = { name: 'Measurement ' + role + ' ' + run, role, phone: phone(), password: 'measurement-local-123' };
      const user = await call(api, '/api/users', credentials);
      expect((await api.put('/api/users/' + user.id + '/projects', { data: { projectIds: [project.id] } })).ok()).toBe(true);
      users.push(credentials);
    }
    const rate = await call(api, '/api/rate-cards', { contractorId: contractor.id, title: 'Masonry test rates ' + run, validFrom: today, items: [{ description: 'Brickwork labour', uom: 'cum', measureType: 'volume', ratePaise: 120000, gstBps: 0 }] });
    let wo = await call(api, '/api/work-orders', { contractorId: contractor.id, projectId: project.id, rateCardId: rate.id, contractModel: 'labour_only', title: 'Fictional masonry package ' + run, woDate: today, retentionBps: 500, items: [{ rateItemId: rate.items[0].id, qty: '50' }], milestones: [{ name: stage, dueDate: today, shareBps: 5000 }, { name: roofStage, dueDate: today, shareBps: 5000 }] });
    for (const action of ['submit', 'verify', 'approve']) wo = await call(api, '/api/work-orders/' + wo.id + '/' + action, {}, 200);
    const supervisor = await signIn(browser, users[0]!.phone, users[0]!.password, true);
    const manager = await signIn(browser, users[1]!.phone, users[1]!.password);
    const accountant = await signIn(browser, users[2]!.phone, users[2]!.password);
    const owner = await signIn(browser, ownerPhone, ownerPassword);
    pages.push(supervisor, manager, accountant, owner);
    const fieldOrderResponse = supervisor.waitForResponse((r) => new URL(r.url()).pathname === '/api/work-orders/' + wo.id);
    await supervisor.goto('/work-orders/' + wo.id);
    const fieldOrder = await (await fieldOrderResponse).json();
    expect(fieldOrder.valuePaise).toBeUndefined();
    expect(fieldOrder.retentionBps).toBeUndefined();
    expect(fieldOrder.items[0].ratePaise).toBeUndefined();
    await expect(supervisor.getByRole('heading', { name: new RegExp(wo.docNo) })).toBeVisible();
    await expect(supervisor.locator('main')).not.toContainText('₹');
    await supervisor.goto('/measurements/new');
    await choose(supervisor, 'Work order', wo.id);
    await supervisor.getByLabel('Location', { exact: true }).fill(stage);
    await supervisor.getByLabel('Length (m)', { exact: true }).fill('10');
    await supervisor.getByLabel('Breadth (m)', { exact: true }).fill('0.2');
    await supervisor.getByLabel('Height (m)', { exact: true }).fill('3');
    await supervisor.getByRole('button', { name: 'Add a deduction', exact: true }).click();
    await supervisor.getByLabel('Length (m)', { exact: true }).nth(1).fill('1');
    await supervisor.getByLabel('Breadth (m)', { exact: true }).nth(1).fill('0.2');
    await supervisor.getByLabel('Height (m)', { exact: true }).nth(1).fill('2');
    await supervisor.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(supervisor.getByRole('alert').filter({ hasText: 'Take a photo of the work' })).toBeVisible();
    expect((await call(api, '/api/measurements?workOrderId=' + wo.id))).toHaveLength(0);
    await supervisor.locator('input[type="file"]').first().setInputFiles(photo);
    await supervisor.screenshot({ path: info.outputPath('measurement-phone.png'), fullPage: true });
    const created = supervisor.waitForResponse((r) => r.url().endsWith('/api/measurements') && r.request().method() === 'POST');
    await supervisor.getByRole('button', { name: 'Submit', exact: true }).click();
    const mb = await (await created).json();
    await expect(supervisor).toHaveURL(new RegExp('/measurements/' + mb.id));
    await expect(supervisor.getByText('Submitted', { exact: true }).first()).toBeVisible();
    await expect(supervisor.locator('main')).not.toContainText('₹');
    const prematureBill = await api.get('/api/work-orders/' + wo.id + '/ra-preview?billDate=' + today);
    expect(prematureBill.status()).toBe(422);
    expect((await prematureBill.json()).code).toBe('NOTHING_TO_BILL');
    await expect(supervisor.getByRole('button', { name: 'Verify and lock', exact: true })).toHaveCount(0);
    await manager.goto('/measurements/' + mb.id);
    await manager.getByRole('button', { name: 'Verify and lock', exact: true }).click();
    await manager.getByRole('dialog').getByRole('button', { name: 'Verify and lock', exact: true }).click();
    await expect(manager.getByText('Verified and locked', { exact: true }).first()).toBeVisible();
    const verified = await call(api, '/api/measurements/' + mb.id);
    expect(verified.abstract[0].thisQty).toBe('5.600');
    expect((await api.patch('/api/measurements/' + mb.id, { data: { notes: 'Attempt to change verified sheet' } })).status()).toBe(409);
    await accountant.goto('/ra-bills/new');
    await choose(accountant, 'Work order', wo.id);
    const createdBill = accountant.waitForResponse((r) => r.url().endsWith('/api/ra-bills') && r.request().method() === 'POST');
    await accountant.getByRole('button', { name: 'Save draft', exact: true }).click();
    const bill = await (await createdBill).json();
    await expect(accountant).toHaveURL(new RegExp('/ra-bills/' + bill.id));
    expect(bill).toMatchObject({ grossPaise: 672000, retentionPaise: 33600, tdsPaise: 6720, netPayablePaise: 631680, previousGrossPaise: 0 });
    const accounts = await call(api, '/api/accounts');
    const account = (code: string) => accounts.find((a: { code: string }) => a.code === code);
    const retainedAccount = account('2150');
    const postings = [
      { code: '5300', debitPaise: 672000, creditPaise: 0 },
      { code: '2110', debitPaise: 0, creditPaise: 631680 },
      { code: '2150', debitPaise: 0, creditPaise: 33600 },
      { code: '2140', debitPaise: 0, creditPaise: 6720 },
    ];
    const ledger = (code: string) => '/api/reports/ledger?' + new URLSearchParams({ accountId: account(code).id, ...(code === '2140' ? { partyId: contractor.id } : { projectId: project.id }), from: today, to: today });
    const retainedLedger = '/api/reports/ledger?' + new URLSearchParams({ accountId: retainedAccount.id, projectId: project.id, partyId: contractor.id, from: today, to: today });
    expect((await call(api, retainedLedger)).rows).toHaveLength(0);
    // A different session may still read a draft until the prior transition commits.
    const transition = async (actor: Page, label: string, action: string, status: string) => {
      const response = actor.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/api/ra-bills/' + bill.id + '/' + action));
      await actor.getByRole('button', { name: label, exact: true }).click();
      const result = await response;
      expect(result.status()).toBe(200);
      expect(await result.json()).toMatchObject({ id: bill.id, status });
    };
    await transition(accountant, 'Submit', 'submit', 'submitted');
    await manager.goto('/ra-bills/' + bill.id);
    await transition(manager, 'Verify', 'verify', 'verified');
    expect((await call(api, retainedLedger)).rows).toHaveLength(0);
    // The bill pays for the stages marked done. A new quality failure on such a stage can
    // arrive after the office has verified the bill.
    await call(api, '/api/work-orders/' + wo.id + '/milestones/' + wo.milestones[0].id + '/achieve', { achievedOn: today }, 200);
    const template = (await call(api, '/api/qa-templates')).find((t: { code: string }) => t.code === 'BRICK');
    const inspect = async (fail: boolean, reinspectionOf?: string, milestone = stage) => {
      const inspection = await call(api, '/api/qa-inspections', {
        projectId: project.id, templateId: template.id, inspectionDate: today, location: milestone, milestone, reinspectionOf,
        ...(reinspectionOf ? {} : { workOrderId: wo.id }),
      });
      const updated = await api.patch('/api/qa-inspections/' + inspection.id, { data: {
        items: inspection.items.map((item: { lineNo: number }) => ({
          lineNo: item.lineNo, result: fail && item.lineNo === 1 ? 'fail' : 'pass',
          remark: fail && item.lineNo === 1 ? 'Fictional brickwork needs rectification' : null,
        })),
      } });
      expect(updated.status()).toBe(200);
      const upload = await api.post('/api/files', { multipart: { docType: 'qa_inspection', docId: inspection.id, file: photo } });
      expect(upload.status()).toBe(201);
      await call(api, '/api/qa-inspections/' + inspection.id + '/submit', {}, 200);
      return inspection;
    };
    const signOff = async (id: string, failed = false) => {
      await manager.goto('/quality/' + id);
      await manager.getByRole('button', { name: failed ? 'Sign off as failed' : 'Sign off', exact: true }).click();
      await manager.getByRole('dialog').getByRole('button', { name: 'Sign off', exact: true }).click();
      await expect(manager.getByText('Posted', { exact: true }).first()).toBeVisible();
    };
    const failed = await inspect(true);
    await signOff(failed.id, true);
    const gatePath = '/api/quality/gate?' + new URLSearchParams({ projectId: project.id, milestone: stage });
    expect((await call(api, gatePath)).blocked).toBe(true);
    // A failure on a stage that is not done yet holds marking it done, not the bill.
    const failedRoof = await inspect(true, undefined, roofStage);
    await signOff(failedRoof.id, true);
    await owner.goto('/work-orders/' + wo.id);
    await owner.getByRole('button', { name: 'Mark done', exact: true }).click();
    const achievementDialog = owner.getByRole('dialog', { name: 'Mark milestone achieved', exact: true });
    const heldAchievement = owner.waitForResponse((r) => r.url().endsWith('/milestones/' + wo.milestones[1].id + '/achieve') && r.request().method() === 'POST');
    await achievementDialog.getByRole('button', { name: 'Mark achieved', exact: true }).click();
    const achievementResponse = await heldAchievement;
    expect(achievementResponse.status()).toBe(409);
    const achievementError = await achievementResponse.json();
    expect(achievementError.code).toBe('QA_GATE_BLOCKED');
    await expect(achievementDialog.getByRole('alert')).toHaveText(achievementError.message);
    await expect(achievementDialog.getByRole('alert')).toContainText(roofStage);
    await expect(achievementDialog.getByRole('alert')).toContainText(/quality|rework|inspection/i);
    await achievementDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await owner.goto('/ra-bills/' + bill.id);
    const qualityHold = owner.getByText('Quality hold on this work order', { exact: true }).locator('..');
    await expect(qualityHold).toBeVisible();
    await expect(qualityHold).toContainText(stage);
    await expect(qualityHold.locator('a[href="/quality/' + failed.id + '"]')).toBeVisible();
    await expect(qualityHold).toContainText('Holds RA bills: this stage is marked done.');
    await expect(qualityHold).toContainText('Holds marking this stage done.');
    await owner.screenshot({ path: info.outputPath('measurement-quality-hold-page-desktop.png') });
    await owner.getByRole('button', { name: 'Approve and post', exact: true }).click();
    const approvalDialog = owner.getByRole('dialog', { name: 'Approve and post this bill?', exact: true });
    const assertPostingHeld = async () => {
      const held = owner.waitForResponse((r) => r.url().endsWith('/ra-bills/' + bill.id + '/approve') && r.request().method() === 'POST');
      await approvalDialog.getByRole('button', { name: 'Approve and post', exact: true }).click();
      const response = await held;
      expect(response.status()).toBe(409);
      const postingError = await response.json();
      expect(postingError.code).toBe('QA_GATE_BLOCKED');
      await expect(approvalDialog.getByRole('alert')).toHaveText(postingError.message);
      await expect(approvalDialog.getByRole('alert')).toContainText(stage);
      await expect(approvalDialog.getByRole('alert')).not.toContainText(roofStage);
      await expect(approvalDialog.getByRole('alert')).toContainText(/rework|inspection/i);
      expect((await call(api, '/api/ra-bills/' + bill.id)).status).toBe('verified');
      for (const posting of postings) expect((await call(api, ledger(posting.code))).rows).toHaveLength(0);
      expect((await call(api, retainedLedger)).closingPaise).toBe(0);
    };
    await assertPostingHeld();
    await owner.screenshot({ path: info.outputPath('measurement-quality-hold-desktop.png') });
    const reinspection = await inspect(false, failed.id);
    expect((await call(api, gatePath)).blocked).toBe(true);
    await assertPostingHeld();
    // Passing observations stay on hold until a different person signs off the check.
    await signOff(reinspection.id);
    expect((await call(api, gatePath)).blocked).toBe(false);
    expect((await call(api, '/api/qa-inspections/' + failed.id))).toMatchObject({ open: false, resolvedBy: reinspection.id });
    // The open roof failure does not hold this bill: the roof is not done, so it is not paid for yet.
    expect((await call(api, '/api/work-orders/' + wo.id)).milestones.map((m: { status: string }) => m.status)).toEqual(['achieved', 'pending']);
    await owner.goto('/ra-bills/' + bill.id);
    await owner.getByRole('button', { name: 'Approve and post', exact: true }).click();
    await owner.getByRole('dialog').getByRole('button', { name: 'Approve and post', exact: true }).click();
    await expect(owner.getByText('Posted', { exact: true }).first()).toBeVisible();
    await owner.screenshot({ path: info.outputPath('measurement-bill-posted-desktop.png'), fullPage: true });
    let debits = 0;
    let credits = 0;
    for (const posting of postings) {
      const journal = await call(api, ledger(posting.code));
      expect(journal.rows, 'Posted account ' + posting.code).toHaveLength(1);
      expect(journal.rows[0]).toMatchObject({ debitPaise: posting.debitPaise, creditPaise: posting.creditPaise });
      debits += journal.rows[0].debitPaise;
      credits += journal.rows[0].creditPaise;
    }
    expect(debits).toBe(672000);
    expect(credits).toBe(debits);
    const retained = await call(api, retainedLedger);
    expect(retained.rows).toHaveLength(1);
    expect(retained.closingPaise).toBe(-33600);
    expect((await call(api, '/api/contractors/' + contractor.id)).retentionHeldPaise).toBe(33600);
    expect((await api.post('/api/ra-bills/' + bill.id + '/approve', { data: {} })).status()).toBe(409);
    await owner.getByRole('link', { name: 'Print', exact: true }).click();
    await expect(owner).toHaveURL(new RegExp('/ra-bills/' + bill.id + '/print'));
    await expect(owner.locator('main')).toContainText('Brickwork labour');
    await expect(owner.locator('main')).toContainText('6,720');
    await owner.screenshot({ path: info.outputPath('measurement-bill-print.png'), fullPage: true });
    const mb2 = await call(api, '/api/measurements', { workOrderId: wo.id, mbDate: today, lines: [{ woItemId: wo.items[0].id, location: 'First floor', length: '4', breadth: '0.2', height: '3' }] });
    const uploaded = await api.post('/api/files', { multipart: { docType: 'measurement', docId: mb2.id, file: { name: photo.name, mimeType: photo.mimeType, buffer: photo.buffer } } });
    expect(uploaded.ok(), await uploaded.text()).toBe(true);
    await call(api, '/api/measurements/' + mb2.id + '/submit', {}, 200);
    await manager.goto('/measurements/' + mb2.id);
    await manager.getByRole('button', { name: 'Verify and lock', exact: true }).click();
    await manager.getByRole('dialog').getByRole('button', { name: 'Verify and lock', exact: true }).click();
    await expect(manager.getByText('Verified and locked', { exact: true }).first()).toBeVisible();
    const next = await call(api, '/api/ra-bills', { workOrderId: wo.id, billDate: today });
    expect(next).toMatchObject({ raSeq: 2, previousGrossPaise: 672000 });
    expect(next.lines[0]).toMatchObject({ prevQty: '5.600', thisQty: '2.400', cumulativeQty: '8.000' });
    expect((await api.post('/api/ra-bills/' + bill.id + '/cancel', { data: { comment: 'Blocked while a subsequent bill exists' } })).status()).toBe(409);
    await call(api, '/api/ra-bills/' + next.id + '/discard', {}, 200);
    await owner.goto('/ra-bills/' + bill.id);
    await owner.getByRole('button', { name: 'Cancel bill', exact: true }).click();
    const cancel = owner.getByRole('dialog', { name: 'Cancel this RA bill?' });
    await cancel.getByLabel('Reason', { exact: true }).fill('Fictional measurement bill reversal');
    await cancel.getByRole('button', { name: 'Cancel bill', exact: true }).click();
    await expect(owner.getByText('Cancelled', { exact: true }).first()).toBeVisible();
    const cleared = await call(api, retainedLedger);
    expect(cleared.rows).toHaveLength(2);
    expect(cleared.closingPaise).toBe(0);
    for (const posting of postings) {
      const reversed = await call(api, ledger(posting.code));
      expect(reversed.rows).toHaveLength(2);
      expect(reversed.closingPaise).toBe(0);
    }
    expect((await call(api, '/api/contractors/' + contractor.id))).toMatchObject({ retentionHeldPaise: 0, payablePaise: 0 });
    expect((await api.post('/api/ra-bills/' + bill.id + '/cancel', { data: { comment: 'Repeated test reversal' } })).status()).toBe(409);
    const available = await call(api, '/api/work-orders/' + wo.id + '/ra-preview?billDate=' + today);
    expect(available.measurements).toHaveLength(2);
    expect(available.lines[0].thisQty).toBe('8.000');
    await owner.screenshot({ path: info.outputPath('measurement-bill-reversed-desktop.png'), fullPage: true });
  } finally {
    await Promise.all(pages.map((p) => p.context().close()));
    await api.dispose();
  }
});
