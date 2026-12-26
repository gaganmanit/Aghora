import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { jsPDF } from '../apps/web/node_modules/jspdf/dist/jspdf.node.min.js';
import { readFile } from 'node:fs/promises';
import { getDocument } from '../apps/web/node_modules/pdfjs-dist/legacy/build/pdf.mjs';

test.use({ actionTimeout: 20000 });

// Creates fictional negotiation, quotation and booking records only in the isolated local ERP.
test.beforeEach(({ baseURL }) => {
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname)) {
    throw new Error('Use an isolated local ERP for the agreement tests.');
  }
});

async function mobileWidth(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
}

test('negotiates products, services and sections and records a checked copy after an unsigned mobile booking', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const run = Date.now().toString(36);
  const client = 'Agreement client ' + run;
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const errors: string[] = [];
  const agreementWrites: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', request => {
    if (request.method() === 'PUT' && /\/api\/quotations\/[^/]+\/agreement$/.test(new URL(request.url()).pathname)) agreementWrites.push(request.method());
  });
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(process.env.E2E_OWNER_PHONE ?? '9800000001');
  await page.getByLabel('Password').fill(process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123');
  await button('Sign in').click();
  await expect(page).not.toHaveURL(/login/);
  await page.goto('/leads');
  await button('New lead').first().click();
  await page.getByLabel(/^Name/).fill(client);
  await page.getByLabel(/^Phone/).fill('98' + Date.now().toString().slice(-8));
  await page.getByLabel('Location').fill('Fictional test site, Bhopal');
  await page.getByLabel('Tier of interest').selectOption('premium');
  await button('Add lead').click();
  await page.getByRole('link', { name: 'New quotation' }).first().click();
  await page.getByLabel('Floor 1 area').fill('1200');
  await page.getByLabel('Floor 2 area').fill('800');
  await page.getByLabel('Premium rate per sq ft').fill('1700');
  await page.getByRole('radio', { name: 'Premium', exact: true }).check();
  await expect(page.getByLabel('Selected tier total')).toContainText('₹40,12,000.00');
  await button('Save draft').click();
  await button('Send for approval').waitFor();
  const quotationPath = new URL(page.url()).pathname;
  const loadingAgreement = page.waitForResponse(response => response.url().endsWith(quotationPath + '/agreement') && response.request().method() === 'GET');
  await page.getByRole('link', { name: 'Agreement', exact: true }).click();
  const agreementSource = await (await loadingAgreement).json();
  const premiumWording = agreementSource.currentQuote.tiers.find((tier: { tier: string }) => tier.tier === 'premium').specs as { label: string; value: string }[];
  const checkWording = async (width = 390) => {
    const comparison = page.getByRole('region', { name: 'Package wording for upgrade 1', exact: true });
    await expect(comparison.getByText('Premium', { exact: true })).toBeVisible();
    await expect(comparison.getByText('₹80.00 per sq ft before GST', { exact: true })).toBeVisible();
    const rows = comparison.locator('dl').last().locator(':scope > div');
    await expect(rows).toHaveCount(premiumWording.length);
    for (let i = 0; i < premiumWording.length; i++) {
      await expect(rows.nth(i).locator('dt')).toHaveText(premiumWording[i]!.label);
      await expect(rows.nth(i).locator('dd')).toHaveText(premiumWording[i]!.value);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  };
  await expect(page).toHaveURL(new RegExp(quotationPath + '/agreement$'));
  await button('Add upgrade').click();
  const upgrade = page.getByRole('region', { name: 'Upgrade 1', exact: true });
  await upgrade.getByLabel('Description').fill('Imported flooring');
  await upgrade.getByLabel('Quantity').fill('200');
  await upgrade.getByLabel('Unit price', { exact: true }).fill('150');
  await upgrade.getByLabel('Included per unit').fill('80');
  await upgrade.getByText('Compare package wording', { exact: true }).click();
  await checkWording();
  const wording = page.getByRole('region', { name: 'Package wording for upgrade 1', exact: true });
  await wording.evaluate(el => { el.scrollIntoView(); window.scrollBy(0, -110); });
  await page.screenshot({ path: info.outputPath('upgrade-wording-mobile.png') });
  await expect(upgrade.getByLabel('Included per unit')).toHaveValue('80.00');
  expect(agreementWrites).toEqual([]);
  await button('Add service').click();
  const service = page.getByRole('region', { name: 'Service 2', exact: true });
  await service.getByLabel('Description').fill('Landscape design');
  await service.getByLabel('Unit price', { exact: true }).fill('5000');
  await expect(service.getByText('₹5,000.00', { exact: true })).toBeVisible();
  await button('Add product').click();
  await expect(service.getByLabel('Unit price', { exact: true })).toHaveValue('5000.00');
  const product = page.getByRole('region', { name: 'Product 3', exact: true });
  await product.getByLabel('Description').fill('Additional kitchen fixture');
  await product.getByLabel('Unit price', { exact: true }).fill('2000');
  await expect(product.getByText('₹2,000.00', { exact: true })).toBeVisible();
  await button('Add credit').click();
  await expect(service.getByLabel('Unit price', { exact: true })).toHaveValue('5000.00');
  const credit = page.getByRole('region', { name: 'Credit 4', exact: true });
  await credit.getByLabel('Description').fill('Client supplied fittings');
  await credit.getByLabel('Unit price', { exact: true }).fill('1000');
  // ₹34,00,000 base + ₹14,000 upgrade difference + ₹5,000 service + ₹2,000 product − ₹1,000 credit.
  await expect(page.getByLabel('Agreement total')).toContainText('₹40,35,600.00');
  await mobileWidth(page);
  await page.screenshot({ path: info.outputPath('agreement-pricing-mobile.png'), fullPage: true });
  await page.getByRole('tab', { name: 'Sections', exact: true }).click();
  await button('Add section').click();
  await page.getByLabel('Section title').fill('Kitchen design');
  await page.getByLabel('Section text').fill('Provide a granite worktop and the additional fixture listed in the agreed price.');
  await button('Done').click();
  const kitchenSection = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: /Kitchen design/ }) });
  await kitchenSection.getByRole('button', { name: /^Move section \d+ up$/ }).click();
  const sectionTitles = await page.getByRole('listitem').getByRole('heading', { level: 3 }).allTextContents();
  expect(sectionTitles.at(-2)).toContain('Kitchen design');
  await page.getByRole('button', { name: 'Edit section 1', exact: true }).click();
  await page.getByLabel('Section title').fill('Project and negotiated scope');
  await page
    .getByLabel('Section text')
    .fill(
      'The Client appoints Aghora Buildcon to construct the home under the selected Premium package and the additions listed in this agreement.',
    );
  await button('Done').click();
  await mobileWidth(page);
  await page.screenshot({ path: info.outputPath('agreement-sections-mobile.png'), fullPage: true });
  await page.getByRole('tab', { name: 'Details', exact: true }).click();
  await page.getByLabel('Client address', { exact: true }).fill('Fictional client address, Bhopal');
  await page.getByLabel('Site and plot number').fill('Fictional plot 12, Bhopal');
  await page.getByLabel('Authorised partner').fill('Authorised test partner');
  await page.getByLabel('Duration in months').fill('12');
  const saved = page.waitForResponse(
    (response) => response.url().endsWith(quotationPath + '/agreement') && response.request().method() === 'PUT',
  );
  await button('Save agreement').click();
  const saveResponse = await saved;
  expect(saveResponse.ok(), await saveResponse.text()).toBe(true);
  expect(await saveResponse.json()).toMatchObject({
    revision: 1,
    stale: false,
    draft: {
      tier: 'premium',
      items: [
        { kind: 'upgrade', qty: '200', ratePaise: 15000, allowancePaise: 8000 },
        { kind: 'service', ratePaise: 500000 },
        { kind: 'product', ratePaise: 200000 },
        { kind: 'credit', ratePaise: 100000 },
      ],
    },
  });
  await page.reload();
  await expect(page.getByLabel('Agreement total')).toContainText('₹40,35,600.00');
  const restoredUpgrade = page.getByRole('region', { name: 'Upgrade 1', exact: true });
  await restoredUpgrade.getByText('Compare package wording', { exact: true }).click();
  await checkWording();
  await expect(button('Save agreement')).toBeDisabled();
  expect(agreementWrites).toEqual(['PUT']);
  await page.getByRole('tab', { name: 'History', exact: true }).click();
  await button('View revision 1').click();
  await page.getByText('Compare package wording', { exact: true }).click();
  await page.setViewportSize({ width: 1440, height: 960 });
  await checkWording(1440);
  await wording.evaluate(el => { el.scrollIntoView(); window.scrollBy(0, -145); });
  await page.screenshot({ path: info.outputPath('upgrade-wording-history.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByLabel('Included per unit')).toHaveCount(0);
  expect(agreementWrites).toEqual(['PUT']);
  await button('Back to latest revision').click();
  await page.getByRole('tab', { name: 'Sections', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Project and negotiated scope/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Kitchen design/ })).toBeVisible();
  await page.getByRole('link', { name: 'Back to quotation', exact: true }).click();
  await button('Send for approval').click();
  await button('Approve').click();
  await button('Mark sent').click();
  await button('Record acceptance').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: 'Premium', exact: true }).check();
  await dialog.getByRole('button', { name: 'Record acceptance', exact: true }).click();
  await expect(page.getByText('Client accepted the Premium tier')).toBeVisible();
  await page.getByRole('link', { name: 'Agreement', exact: true }).click();
  const downloading = page.waitForEvent('download', { timeout: 30000 });
  await button('PDF for signing').click();
  const download = await downloading;
  const filename = info.outputPath('negotiated-agreement.pdf');
  await download.saveAs(filename);
  const bytes = await readFile(filename);
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  const pdfTask = getDocument({ data: new Uint8Array(bytes) });
  const pdf = await pdfTask.promise;
  let pdfText = '';
  for (let i = 1; i <= pdf.numPages; i++) {
    const contents = await (await pdf.getPage(i)).getTextContent();
    pdfText += contents.items.map((item) => ('str' in item ? item.str : '')).join(' ') + '\n';
  }
  await pdfTask.destroy();
  for (const text of [
    client,
    'Imported flooring',
    'Landscape design',
    'Additional kitchen fixture',
    'Client supplied fittings',
    'Kitchen design',
    'Project and negotiated scope',
    '40,35,600',
  ]) {
    expect(pdfText).toContain(text);
  }
  expect(pdfText).not.toContain('DRAFT');
  expect(pdfText).not.toContain('Compare package wording');
  expect(pdfText).not.toContain('The allowance is entered separately');
  expect(pdfText).not.toContain('Negotiated included allowance');
  await page.getByRole('link', { name: 'Back to quotation', exact: true }).click();
  await button('Convert to booking').click();
  const booking = page.getByRole('dialog');
  await expect(booking.getByLabel(/Contract value \(before GST\)/)).toHaveValue('3420000.00');
  await expect(booking.getByLabel(/Contract value \(before GST\)/)).toHaveJSProperty('readOnly', true);
  await expect(booking.getByLabel('Construction agreement signed')).toHaveCount(0);
  await expect(booking.getByLabel('Site address')).toHaveValue('Fictional plot 12, Bhopal');
  await expect(booking.getByRole('textbox', { name: 'Address', exact: true })).toHaveValue('Fictional client address, Bhopal');
  await booking.getByLabel(/Project code/).fill('AGR-' + run.toUpperCase());
  await mobileWidth(page);
  await booking.getByLabel(/Contract value \(before GST\)/).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('agreement-booking-mobile.png') });
  await booking.getByRole('button', { name: 'Create booking', exact: true }).click();
  // Pass 11, 2.4: the drawer shows the new booking and its setup list; the booking is one click on.
  await expect(page.getByRole('dialog', { name: /Booking .+ created/ })).toBeVisible();
  await page.getByRole('button', { name: 'Go to the booking' }).click();
  await expect(page.getByText('Turnkey house, Premium')).toBeVisible();
  await page.getByRole('link', { name: 'View agreement', exact: true }).click();
  await expect(page.getByLabel('Agreement total')).toContainText('₹40,35,600.00');
  await expect(button('Save agreement')).toHaveCount(0);
  await expect(button('Add product')).toHaveCount(0);
  await expect(button('PDF for signing')).toBeEnabled();
  await mobileWidth(page);
  await page.screenshot({ path: info.outputPath('agreement-booked-mobile.png') });
  // Test-only paper-copy stand-in. No signature is created, and no upload leaves this local ERP.
  await page.getByRole('link', { name: /^View booking BK/ }).click();
  await button('Record signed agreement').click();
  const proof = page.getByRole('dialog', { name: 'Record signed agreement' });
  const record = proof.getByRole('button', { name: 'Record signed agreement' });
  await expect(record).toBeDisabled();
  const fixture = new jsPDF();
  fixture.text(['LOCAL TEST ONLY', client, 'Premium revision 1', 'Client test field', 'Aghora test field'], 15, 20);
  // A scanned page must pass the upload-specific proxy limit, even above the normal 2 MB JSON cap.
  fixture.addImage({ data: new Uint8ClampedArray(1024 * 1024 * 4).fill(255), width: 1024, height: 1024 }, 'RGBA', 15, 60, 170, 170);
  const proofBytes = Buffer.from(fixture.output('arraybuffer'));
  expect(proofBytes.length).toBeGreaterThan(2 * 1024 * 1024);
  const day = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  await proof.getByLabel('Client signed on').fill(day);
  await proof.getByLabel('Aghora signatory').fill('Fictional partner');
  await proof.getByLabel('Aghora signed on').fill(day);
  await proof.getByLabel('Signed agreement PDF').setInputFiles({ name: 'synthetic-copy.pdf', mimeType: 'application/pdf', buffer: proofBytes });
  await proof.getByLabel(/I checked the Client/).check();
  await expect(record).toBeDisabled();
  await proof.getByLabel(/I checked Aghora/).check();
  await expect(record).toBeEnabled();
  await record.scrollIntoViewIfNeeded();
  await expect(record).toBeInViewport({ ratio: 0.99 });
  await page.screenshot({ path: info.outputPath('signing-review-mobile.png') });
  const uploaded = page.waitForResponse((r) => r.url().endsWith('/signed-agreement') && r.request().method() === 'POST');
  await record.click();
  expect((await uploaded).status()).toBe(200);
  await expect(button('Download signed PDF')).toBeVisible();
  await page.reload();
  await expect(button('Record signed agreement')).toHaveCount(0);
  await page.getByText('File fingerprint').click();
  await expect(page.getByText(createHash('sha256').update(proofBytes).digest('hex'), { exact: false })).toBeVisible();
  await mobileWidth(page);
  await page.getByRole('link', { name: 'View agreement', exact: true }).click();
  await expect(button('PDF for signing')).toHaveCount(0);
  const [original] = await Promise.all([page.waitForEvent('download'), button('Download signed PDF').click()]);
  const copyPath = info.outputPath('retained-fixture.pdf');
  await original.saveAs(copyPath);
  expect((await readFile(copyPath)).equals(proofBytes)).toBe(true);
  await page.screenshot({ path: info.outputPath('recorded-agreement-mobile.png') });

  // The owner finds the upload was the wrong file: withdraw it, then record the correct copy.
  await page.getByRole('link', { name: /^View booking BK/ }).click();
  await button('Withdraw wrong upload').click();
  const withdraw = page.getByRole('dialog', { name: 'Withdraw wrong upload?' });
  const confirmWithdraw = withdraw.getByRole('button', { name: 'Withdraw this copy' });
  await withdraw.getByLabel('Why is this the wrong file?').fill('Bad');
  await expect(confirmWithdraw).toBeDisabled();
  await withdraw.getByLabel('Why is this the wrong file?').fill('Uploaded the unsigned draft by mistake');
  await expect(confirmWithdraw).toBeEnabled();
  await page.screenshot({ path: info.outputPath('withdraw-signed-copy-mobile.png'), animations: 'disabled' });
  await confirmWithdraw.click();
  await expect(page.getByText('Waiting for the signed agreement')).toBeVisible();
  await expect(button('Download signed PDF')).toHaveCount(0);
  await mobileWidth(page);
  await page.screenshot({ path: info.outputPath('withdrawn-signed-copy-mobile.png') });
  await button('Record signed copy').click();
  const correct = page.getByRole('dialog', { name: 'Record signed agreement' });
  const corrected = new jsPDF();
  corrected.text(['LOCAL TEST ONLY', client, 'Corrected signed copy'], 15, 20);
  const correctedBytes = Buffer.from(corrected.output('arraybuffer'));
  await correct.getByLabel('Client signed on').fill(day);
  await correct.getByLabel('Aghora signatory').fill('Fictional partner');
  await correct.getByLabel('Aghora signed on').fill(day);
  await correct.getByLabel('Signed agreement PDF').setInputFiles({ name: 'synthetic-corrected.pdf', mimeType: 'application/pdf', buffer: correctedBytes });
  await correct.getByLabel(/I checked the Client/).check();
  await correct.getByLabel(/I checked Aghora/).check();
  const replaced = page.waitForResponse((r) => r.url().endsWith('/signed-agreement') && r.request().method() === 'POST');
  await correct.getByRole('button', { name: 'Record signed agreement' }).click();
  expect((await replaced).status()).toBe(200);
  await expect(button('Download signed PDF')).toBeVisible();
  await page.reload();
  await page.getByText('Withdrawn uploads (1)').click();
  await expect(page.getByText('Uploaded the unsigned draft by mistake')).toBeVisible();
  await page.getByText('File fingerprint').click();
  await expect(page.getByText(createHash('sha256').update(correctedBytes).digest('hex'), { exact: false })).toBeVisible();
  await mobileWidth(page);
  await page.getByText('Withdrawn uploads (1)').scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('corrected-signed-copy-mobile.png'), animations: 'disabled' });
  expect(errors).toEqual([]);
});
