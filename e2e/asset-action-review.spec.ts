import { expect, test } from '@playwright/test';
import { call, withAsset } from './asset-fixture';

test.use({ serviceWorkers: 'block', actionTimeout: 12000 });

test('reviews a moved asset before applying a retained condition report', async ({ page, request, playwright }, info) => {
  test.skip(process.env.E2E_P5_RECORDS !== 'disposable-company', 'Requires the isolated Pass 5 company fixture.');
  await page.setViewportSize({ width: 390, height: 844 });
  await withAsset({ page, request, playwright }, info, async ({ api, path, detail, holder, to, today }) => {
    const operator = await call(api, '/api/me');
    expect(operator).toMatchObject({ role: 'owner', active: true });
    const opening = await detail();
    expect(opening.updatedAt).toEqual(expect.any(String));
    const conditionPath = '/api' + path + '/condition';
    const writes: Array<{ revision?: string; operator?: string; body: unknown }> = [];
    page.on('request', (req) => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === conditionPath) {
        writes.push({ revision: req.headers()['if-match'], operator: req.headers()['x-expected-operator-id'], body: req.postDataJSON() });
      }
    });

    await page.goto(path);
    await page.getByRole('main').getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Report condition', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Condition of ' + opening.tag });
    const note = dialog.getByRole('textbox', {name:'What happened',exact:true});
    const text = 'Fictional motor fault recorded before the site move';
    await note.fill(text);

    // A second operator tab changes the actual source context while this instruction stays open.
    const moveResponse = await api.post('/api' + path + '/transfer', {
      headers: { 'if-match': JSON.stringify(opening.updatedAt), 'x-expected-operator-id': operator.id },
      data: { date: today, toProjectId: to.id, note: 'Fictional concurrent site handover', ...holder },
    });
    expect(moveResponse.status(), await moveResponse.text()).toBe(200);
    const moved = await moveResponse.json();
    expect(moved).toMatchObject({ id: opening.id, projectId: to.id, condition: 'active' });
    expect(moved.updatedAt).not.toBe(opening.updatedAt);

    // Exercise the real stale precondition, with no request interception or mocked responses.
    const rejectedResponse = page.waitForResponse(
      (res) => res.request().method() === 'POST' && new URL(res.url()).pathname === conditionPath,
    );
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    const rejected = await rejectedResponse;
    expect(rejected.status()).toBe(409);
    expect(await rejected.json()).toMatchObject({ code: 'ASSET_CHANGED' });
    await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
    await expect(note).toHaveValue(text);
    expect(writes).toEqual([
      { revision: JSON.stringify(opening.updatedAt), operator: operator.id, body: { condition: 'under_repair', date: today, note: text } },
    ]);
    const held = await detail();
    expect(held).toMatchObject({ projectId: to.id, condition: 'active' });
    expect(held.events.filter((event: { event: string }) => event.event === 'condition')).toHaveLength(0);

    await dialog.getByRole('button', { name: 'Check current asset', exact: true }).click();
    const current = dialog.getByRole('region', { name: 'Current asset state' });
    await expect(current.getByText('Site: ' + moved.projectCode + ' ' + moved.projectName, { exact: true })).toBeVisible();
    await expect(current.getByText('Condition: Active', { exact: true })).toBeVisible();
    await expect(note).toHaveValue(text);
    await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
    expect(writes).toHaveLength(1);
    await current.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: info.outputPath('asset-current-390.png'), animations: 'disabled' });

    // Only this deliberate review enables the retained report against the current asset version.
    await current.getByRole('button', { name: 'Review this state', exact: true }).click();
    const save = dialog.getByRole('button', { name: 'Save', exact: true });
    await expect(save).toBeEnabled();
    await expect(note).toHaveValue(text);
    expect(writes).toHaveLength(1);
    const acceptedResponse = page.waitForResponse(
      (res) => res.request().method() === 'POST' && new URL(res.url()).pathname === conditionPath,
    );
    await save.click();
    expect((await acceptedResponse).status()).toBe(200);
    await expect(dialog).toHaveCount(0);
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual({
      revision: JSON.stringify(moved.updatedAt),
      operator: operator.id,
      body: { condition: 'under_repair', date: today, note: text },
    });
    const final = await detail();
    expect(final).toMatchObject({ id: opening.id, projectId: to.id, condition: 'under_repair' });
    expect(final.events.filter((event: { event: string }) => event.event === 'transfer')).toHaveLength(1);
    expect(final.events.filter((event: { event: string }) => event.event === 'condition')).toMatchObject([
      { note: text, fromCondition: 'active', toCondition: 'under_repair' },
    ]);
  });
});
