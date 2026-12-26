import { expect, test } from '@playwright/test';
import { materialOrder } from './material-order';

test.use({ serviceWorkers: 'block', actionTimeout: 15000, viewport: { width: 390, height: 844 } });

test('review a legacy project conflict without moving a separate charge or posting a bill', async ({ page, baseURL }, info) => {
  test.skip(process.env.E2E_P5_RECORDS !== 'disposable-company', 'Requires fictional records.');
  const { request, today, photo, po, project, vendor, id } = await materialOrder(page, baseURL);
  const other = await request('projects', {
    code: 'XT-' + id,
    name: 'Example other site ' + id,
    type: 'turnkey',
    siteAddress: 'Example site',
    stateCode: '23',
  });
  const issued = await request<{ lines: { id: string }[] }>('purchase-orders/' + po.id);
  const poLineId = issued.lines[0]!.id;
  const grn = await request('grns', {
    purchaseOrderId: po.id,
    grnDate: today,
    challanNo: 'GR-' + id,
    lines: [{ poLineId, receivedQty: '10' }],
  });
  await photo('grn', grn.id);
  await request('grns/' + grn.id + '/submit', {});
  const accounts = await request<{ id: string; code: string }[]>('accounts');
  const account = (code: string) => accounts.find((a) => a.code === code)!.id;
  const bill = await request('purchase-bills', {
    partyId: vendor.id,
    projectId: project.id,
    billNo: 'PRJ-' + id,
    billDate: today,
    placeOfSupply: '23',
    purchaseOrderId: po.id,
    lines: [
      { poLineId, description: 'Cement at order site', accountId: account('2170'), unit: 'bag', ratePaise: 40000, gstBps: 0, qty: '10' },
      {
        description: 'Separate materials',
        accountId: account('5100'),
        projectId: other.id,
        unit: 'bag',
        ratePaise: 30000,
        gstBps: 0,
        qty: '1',
      },
    ],
  });
  const path = 'purchase-bills/' + bill.id;
  // Emulate one old conflicting read while the fixture stays valid under current write rules.
  await page.route(
    '**/api/' + path,
    async (route) => {
      expect(route.request().method()).toBe('GET');
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      const legacy = await response.json();
      legacy.lines[0].projectId = other.id;
      await route.fulfill({ response, json: legacy });
    },
    { times: 1 },
  );
  const writes: string[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/api/' + path) && r.method() === 'PATCH') writes.push(r.method());
  });
  await page.goto('/bills/' + bill.id);
  await page.getByRole('button', { name: 'Edit draft' }).click();
  const save = page.getByRole('button', { name: 'Save draft', exact: true });
  const linked = page.getByRole('combobox', { name: 'Line 1 project' });
  const independent = page.getByRole('combobox', { name: 'Line 2 project' });
  await expect(independent).toHaveValue(other.id);
  await expect(linked).toHaveCount(0);
  const fix = page.getByRole('button', { name: 'Use order project for line 1' });
  await expect(fix).toBeEnabled();
  await expect(save).toBeDisabled();
  await fix.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('bill-project-390.png'), animations: 'disabled' });
  await fix.click();
  await expect(independent).toHaveValue(other.id);
  await expect(save).toBeEnabled();
  expect(writes).toHaveLength(0);
  const patch = page.waitForResponse((r) => r.url().endsWith('/api/' + path) && r.request().method() === 'PATCH');
  await save.click();
  expect((await patch).status()).toBe(200);
  const result = await request<{ projectId: string; lines: { projectId: string | null }[] }>(path);
  expect(result).toMatchObject({
    projectId: project.id,
    status: 'draft',
    lines: [
      { poLineId, ratePaise: 40000 },
      { poLineId: null, projectId: other.id, ratePaise: 30000 },
    ],
  });
  expect(result.lines[0]!.projectId ?? result.projectId).toBe(project.id);
  expect(writes).toHaveLength(1);
});
