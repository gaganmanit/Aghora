import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localCompany } from './local-company';

test.use({ serviceWorkers: 'block', actionTimeout: 12000 });
test.beforeEach(() => test.skip(process.env.E2E_P3_RECORDS !== 'disposable-company', 'Uses a dedicated local company.'));
const width = async (page: Page, w: number) => {
  await page.setViewportSize({ width: w, height: w > 800 ? 960 : 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(w);
};
const setup = async (page: Page, baseURL?: string) => {
  const local = await localCompany(page, baseURL);
  const id = randomUUID().slice(0, 8).toUpperCase();
  const project = await local.request('projects', {
    code: 'SITE-' + id, name: 'Example site ' + id, type: 'turnkey', siteAddress: 'Fictional site', stateCode: '23',
  });
  return { ...local, id, projectId: project.id };
};

test('keeps the note and the reviewed 12 bags after competing indent saves', async ({ page, baseURL }, info) => {
  const { request, today, id, projectId } = await setup(page, baseURL);
  const item = await request('items', { code: 'M-' + id, name: 'Example cement ' + id, category: 'material', uom: 'bag', hsnSac: '2523', gstBps: 0 });
  const draft = await request('indents', { projectId, requiredBy: today, lines: [{ itemId: item.id, qty: '5' }] });
  const path = '/indents/' + draft.id;
  await page.goto(path);
  await page.getByRole('button', { name: 'Edit draft' }).click();
  await page.getByLabel('Note', { exact: true }).fill('Keep dry');
  const other = await page.context().newPage();
  await other.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL!).origin ? route.continue() : route.abort());
  await other.goto(path);
  await other.getByRole('button', { name: 'Edit draft' }).click();
  await other.getByLabel('Item 1 quantity').fill('12');
  await other.getByLabel('Note for this item').fill('Sealed bags');
  await other.getByRole('button', { name: 'Save draft' }).click();
  await expect(other.getByRole('button', { name: 'Edit draft' })).toBeVisible();
  await other.close();

  const review = page.getByRole('button', { name: 'Review saved indent' });
  const submit = page.getByRole('button', { name: 'Submit', exact: true });
  if (!await review.isVisible()) await submit.click();
  await expect(review).toBeVisible();
  await expect(submit).toBeDisabled();
  await page.route('**/api' + path, route => route.fulfill({ status: 503, json: { code: 'TEMPORARY', message: 'Saved copy unavailable' } }), { times: 1 });
  await review.click();
  await expect(page.getByText('Saved copy unavailable')).toBeVisible();
  await expect(page.getByLabel('Note', { exact: true })).toHaveValue('Keep dry');
  await expect(page.getByLabel('Item 1 quantity')).toHaveValue('5');
  await review.click();
  const use = page.getByRole('button', { name: 'Use saved indent and keep my note' });
  await expect(use).toBeVisible();
  await width(page, 1440);
  await page.screenshot({ path: info.outputPath('indent-compare-1440.png'), animations: 'disabled' });
  await width(page, 320);
  await width(page, 390);
  await page.screenshot({ path: info.outputPath('indent-compare-390.png'), animations: 'disabled' });
  await use.click();
  await expect(page.getByLabel('Item 1 quantity')).toHaveValue('12');
  await expect(page.getByLabel('Note', { exact: true })).toHaveValue('Keep dry');
  await expect(page.getByLabel('Note for this item')).toHaveValue('Sealed bags');
  await submit.click();
  await expect(page.getByRole('heading', { name: /IND\// }).first()).toBeVisible();
  expect(await request('indents/' + draft.id)).toMatchObject({
    status: 'submitted', note: 'Keep dry', lines: [{ qty: '12.000', note: 'Sealed bags', itemId: item.id }],
  });
});

test('repeats the recorded checks after a template change and retirement', async ({ page, baseURL }, info) => {
  const { request, photo, today, id, projectId } = await setup(page, baseURL);
  const items = [
    { text: 'Reinforcement cover', critical: true, hint: 'Measure original cover' },
    { text: 'Formwork supports', critical: false, hint: 'Verify each support' },
  ];
  const name = 'Example slab inspection ' + id;
  const template = await request('qa-templates', { code: 'QA-' + id, name, stage: 'rcc_slab', items });
  const milestone = 'Example slab ' + id;
  const original = await request('qa-inspections', { projectId, templateId: template.id, inspectionDate: today, location: 'Fictional floor', milestone });
  const source = 'qa-inspections/' + original.id;
  await request(source, { items: [
    { lineNo: 1, result: 'fail', remark: 'Example needs correction' }, { lineNo: 2, result: 'pass', remark: 'Example verified' },
  ] }, 'PATCH');
  await photo('qa_inspection', original.id);
  await request(source + '/submit', {});
  await request(source + '/approve', {});
  await request('qa-templates/' + template.id, { name: 'Example finishing ' + id, stage: 'finishing',
    items: [{ text: 'Replacement paint check', critical: false, hint: 'Inspect new finish' }] }, 'PATCH');
  await request('qa-templates/' + template.id, { active: false }, 'PATCH');
  await page.goto('/quality/' + original.id);
  await page.getByRole('button', { name: 'Re-inspect', exact: true }).click();
  await expect(page.getByRole('dialog').getByText(/Repeat the original checklist/)).toBeVisible();
  await width(page, 1440);
  await page.screenshot({ path: info.outputPath('quality-start-1440.png'), animations: 'disabled' });
  await page.getByRole('button', { name: 'Start checklist' }).click();
  await expect(page).not.toHaveURL('/quality/' + original.id);
  await expect(page.getByText('Measure original cover')).toBeVisible();
  await expect(page.getByText('Verify each support')).toBeVisible();
  await expect(page.getByText('Replacement paint check')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Send for sign-off' })).toBeEnabled();
  await width(page, 390);
  await page.screenshot({ path: info.outputPath('quality-original-390.png'), animations: 'disabled' });
  const followup = await request('qa-inspections/' + new URL(page.url()).pathname.split('/').at(-1));
  expect(followup).toMatchObject({ status: 'draft', projectId, milestone, stage: 'rcc_slab', templateName: name, reinspectionOf: original.id,
    items: items.map(i => ({ ...i, result: null, remark: null })) });
  expect(await request('quality/gate?projectId=' + projectId + '&milestone=' + encodeURIComponent(milestone))).toMatchObject({ blocked: true });
});

for (const timing of ['before', 'after']) test('restores a new indent interrupted ' + timing + ' creation without submitting unseen lines', async ({ page, baseURL }, info) => {
  const { request, projectId, id } = await setup(page, baseURL);
  const item = await request('items', { code: 'NEW-' + id, name: 'Example gravel ' + id, category: 'material', uom: 'kg', hsnSac: '2517', gstBps: 0 });
  const attempts: unknown[] = [];
  let committed = '', submissions = 0;
  page.on('request', r => { if (r.method() === 'POST' && /\/indents\/[^/]+\/submit$/.test(r.url())) submissions++; });
  await page.route('**/api/indents', async r => {
    if (r.request().method() !== 'POST') return r.continue();
    attempts.push(r.request().postDataJSON());
    if (timing === 'before' && attempts.length === 1) return r.abort('failed');
    const response = await r.fetch({ maxRedirects: 0 });
    expect(response.status()).toBe(201);
    committed = (await response.json()).id;
    return timing === 'after' ? r.abort('failed') : r.fulfill({ response });
  });
  await page.goto('/indents/new');
  await page.getByRole('combobox', { name: 'Site', exact: true }).selectOption(projectId);
  await page.getByRole('combobox', { name: 'Item 1', exact: true }).selectOption(item.id);
  await page.getByLabel('Item 1 quantity').fill('21.25');
  await page.getByLabel('Note', { exact: true }).fill('Example first request');
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  const check = page.getByRole('button', { name: 'Check saved request' });
  await expect(check).toBeVisible();
  await page.reload();
  await expect(check).toBeVisible();
  await width(page, 390);
  await check.click();
  if (timing === 'before') {
    const retry = page.getByRole('button', { name: 'Retry as draft' });
    await expect(retry).toBeVisible();
    await page.screenshot({ path: info.outputPath('indent-retry-390.png'), animations: 'disabled' });
    await retry.click();
  }
  await expect(page.getByRole('button', { name: 'Edit draft' })).toBeVisible();
  expect(attempts).toHaveLength(timing === 'before' ? 2 : 1);
  if (attempts.length === 2) expect(attempts[1]).toEqual(attempts[0]);
  expect(submissions).toBe(0);
  await expect(page).toHaveURL('/indents/' + committed);
  expect(await request('indents?projectId=' + projectId)).toEqual([expect.objectContaining({ id: committed, status: 'draft' })]);
  expect(await request('indents/' + committed)).toMatchObject({ note: 'Example first request', lines: [{ qty: '21.250', itemId: item.id }] });
});
