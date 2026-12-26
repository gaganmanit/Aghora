import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

// Test data only. These scenarios create leads, approved quotes and bookings.
test.beforeEach(({ baseURL }) => {
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname)) {
    throw new Error('Use an isolated local ERP for the quotation tests.');
  }
});

for (const [choice, total, contract, width] of [
  ['Smart', '₹36,58,000.00', '3100000.00', 1440],
  ['Premium', '₹40,12,000.00', '3500000.00', 390],
] as const) {
  test(`${choice} from a draft through acceptance and booking at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width < 600 ? 844 : 950 });
    const run = Date.now().toString(36);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const radio = (name: string) => page.getByRole('radio', { name, exact: true });
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto('/login');
    await page.getByLabel('Phone number').fill(process.env.E2E_OWNER_PHONE ?? '9800000001');
    await page.getByLabel('Password').fill(process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123');
    await button('Sign in').click();
    await expect(page).not.toHaveURL(/login/);
    await page.goto('/leads');
    await button('New lead').first().click();
    await page.getByLabel(/^Name/).fill('Sample client ' + run);
    await page.getByLabel(/^Phone/).fill('98' + Date.now().toString().slice(-8));
    await page.getByLabel('Location').fill('Kolar Road, Bhopal');
    await page.getByLabel('Tier of interest').selectOption('essential');
    await button('Add lead').click();
    await page.getByRole('link', { name: 'New quotation' }).first().click();
    await page.getByLabel('Floor 1 area').fill('1200');
    await page.getByLabel('Floor 2 area').fill('800');
    await expect(radio('Essential')).toBeChecked();
    await page.getByText(choice, { exact: true }).first().click();
    await expect(radio(choice)).toBeChecked();
    await expect(page.getByLabel('Selected tier total')).toContainText(total);
    await page.getByRole('region', { name: 'Tier prices' }).screenshot({ path: info.outputPath('pricing.png') });
    await button('Save draft').click();
    await button('Send for approval').waitFor();
    await page.reload();
    await expect(radio(choice)).toBeChecked();
    await radio('Essential').check();
    await expect(page.getByText('Amounts for the Essential tier, before GST.')).toBeVisible();
    await radio(choice).check();
    await expect(page.getByText(`Amounts for the ${choice} tier, before GST.`)).toBeVisible();
    if (choice === 'Premium') {
      await button('Edit draft').click();
      await expect(radio('Premium')).toBeChecked();
      await radio('Smart').check();
      await page.getByLabel('Premium rate per sq ft').fill('1750');
      await expect(radio('Smart')).toBeChecked();
      await expect(page.getByText('₹50.00/sq ft above list')).toBeVisible();
      await page.getByText('Premium', { exact: true }).first().click();
      await expect(page.getByLabel('Selected tier total')).toContainText('₹41,30,000.00');
      const advance = page.getByRole('listitem').filter({ has: page.getByLabel('Stage 1 name') });
      await expect(advance.getByText('₹3,50,000.00', { exact: true })).toBeVisible();
      // The stage name and rate have to be readable alongside the mobile controls.
      const stageName = page.getByLabel('Stage 1 name');
      expect(await stageName.evaluate(input => input.clientWidth)).toBeGreaterThanOrEqual(120);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await advance.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath('premium-stages.png') });
      await button('Save draft').click();
      await button('Send for approval').waitFor();
      await page.reload();
      await expect(radio('Premium')).toBeChecked();
      await expect(page.getByText('Amounts for the Premium tier, before GST.')).toBeVisible();
    }
    await button('Send for approval').click();
    await button('Approve').click();
    await button('Mark sent').click();
    await button('Record acceptance').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('radio', { name: choice })).toBeChecked();
    // Earlier success messages must not cover the confirmation control on small screens.
    const confirm = dialog.getByRole('button', { name: 'Record acceptance' });
    await expect(confirm).toBeInViewport();
    expect(await confirm.evaluate(button => {
      const r = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    })).toBe(true);
    for (const name of ['Essential', 'Smart', 'Premium', choice]) {
      await dialog.getByText(name, { exact: true }).click();
      await expect(dialog.getByRole('radio', { name })).toBeChecked();
    }
    await page.screenshot({ path: info.outputPath('acceptance.png') });
    await dialog.getByRole('button', { name: 'Record acceptance' }).click();
    await expect(page.getByText(`Client accepted the ${choice} tier`)).toBeVisible();
    await page.reload();
    await expect(page.getByText(`Client accepted the ${choice} tier`)).toBeVisible();
    await expect(page.getByRole('radio')).toHaveCount(0);
    const download = page.waitForEvent('download', { timeout: 20000 });
    await button('Download PDF').click();
    const pdf = await download;
    expect(pdf.suggestedFilename()).toMatch(/\.pdf$/);
    const path = info.outputPath('proposal.pdf');
    await pdf.saveAs(path);
    expect((await readFile(path)).subarray(0, 5).toString()).toBe('%PDF-');
    await button('Convert to booking').click();
    await expect(dialog.getByLabel(/Contract value/)).toHaveValue(contract);
    await dialog.getByLabel(/Project code/).fill('QA-' + run.toUpperCase());
    await button('Create booking').click();
    // Pass 11, 2.4: the drawer shows the new booking and its setup list; the booking is one click on.
    await expect(page.getByRole('dialog', { name: /Booking .+ created/ })).toBeVisible();
    await page.getByRole('button', { name: 'Go to the booking' }).click();
    await expect(page.getByText('Turnkey house, ' + choice)).toBeVisible();
    expect(errors).toEqual([]);
  });
}
