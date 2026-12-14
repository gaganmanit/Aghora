import { expect, test } from '@playwright/test';
import { withAsset } from './asset-fixture';

test.use({ serviceWorkers: 'block', viewport: { width: 390, height: 844 }, actionTimeout: 15_000 });

test('keeps the condition report while correcting dates that would overwrite the register', async ({ page, request, playwright }, info) => {
  await withAsset({ page, request, playwright }, info, async ({ path, today, detail }) => {
    await page.goto(path);
    await page.getByRole('main').getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Report condition', exact: true }).click();
    const dialog = page.getByRole('dialog');
    const note = dialog.getByLabel('What happened');
    const date = dialog.getByLabel('Date', { exact: true });
    const save = dialog.getByRole('button', { name: 'Save', exact: true });
    const shift = (delta: number) => new Date(Date.parse(today) + delta * 86400000).toISOString().slice(0, 10);
    const changes: string[] = [];
    page.on('request', req => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/api' + path + '/condition') changes.push(req.postDataJSON().date);
    });
    await note.fill('Fictional repair inspection');
    await date.fill(shift(-1));
    await expect(date).toHaveAttribute('min', today);
    await expect(save).toBeDisabled();
    await date.fill(shift(1));
    await expect(save).toBeDisabled();
    await expect(note).toHaveValue('Fictional repair inspection');
    await expect(date).toHaveAttribute('max', today);
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath('equipment-date-' + width + '.png'), animations: 'disabled' });
    }
    expect(changes).toEqual([]);
    expect(await detail()).toMatchObject({ condition: 'active' });
    await date.fill(today);
    await save.click();
    await expect(dialog).toHaveCount(0);
    expect(changes).toEqual([today]);
    expect(await detail()).toMatchObject({ condition: 'under_repair' });
  });
});
