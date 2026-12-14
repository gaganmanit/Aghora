import { expect, test } from '@playwright/test';
import { localCompany } from './local-company';

test.use({ serviceWorkers: 'block', actionTimeout: 12000 });
test.beforeEach(() => test.skip(process.env.E2E_P3_RECORDS !== 'disposable-company', 'Uses only a validated disposable local company.'));

const createdAt = '2026-12-13T00:00:00.000Z';
const examples = Array.from({ length: 65 }, (_, index) => ({
  id: `10000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
  kind: 'document_expiry', severity: 'info', title: `Example tied notification ${String(index + 1).padStart(3, '0')}`,
  body: 'Fictional inbox pagination example', link: null, entityType: null, entityId: null, readAt: null, createdAt,
}));
const page2 = 'tied_page_2-A', page3 = 'tied_page_3-B';

for (const width of [390, 1440]) test(`retains notification pages after a network interruption at ${width}px`, async ({ page, baseURL }, info) => {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
  await localCompany(page, baseURL); // Validates loopback origin, fictional company and owner identity.
  const origin = new URL(baseURL!).origin;
  const cursors: Array<string | null> = [];
  let interrupted = false;
  const writes: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.origin === origin && url.pathname.startsWith('/api/notifications') && request.method() !== 'GET') writes.push(url.pathname);
  });
  await page.route(url => url.origin === origin && url.pathname === '/api/notifications/unread-count', route => {
    expect(route.request().method()).toBe('GET');
    return route.fulfill({ json: { count: examples.length } });
  });
  // Fulfil only this exact local list endpoint. No fictional notification is written to the database.
  await page.route(url => url.origin === origin && url.pathname === '/api/notifications', route => {
    const request = route.request(), url = new URL(request.url());
    expect(request.method()).toBe('GET');
    expect(url.searchParams.get('filter')).toBe('all');
    expect(url.searchParams.get('limit')).toBe('30');
    expect(url.searchParams.has('before')).toBe(false);
    const cursor = url.searchParams.get('cursor');
    expect([null, page2, page3]).toContain(cursor);
    cursors.push(cursor);
    if (cursor === page2 && !interrupted) {
      interrupted = true;
      return route.abort('failed');
    }
    const start = cursor === page2 ? 30 : cursor === page3 ? 60 : 0;
    const nextCursor = start === 0 ? page2 : start === 30 ? page3 : null;
    return route.fulfill({ json: { items: examples.slice(start, start + 30), hasMore: nextCursor !== null, nextCursor, unreadCount: examples.length } });
  });

  await page.goto('/notifications');
  await expect(page.getByRole('heading', { name: 'Notifications', exact: true })).toBeVisible();
  const list = page.getByRole('region', { name: 'Notification list', exact: true });
  await expect(list.getByRole('listitem')).toHaveCount(30);
  await expect(list.getByText(examples[29]!.title, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Show older', exact: true }).click();
  const retry = page.getByRole('button', { name: 'Retry older notifications', exact: true });
  await expect(retry).toBeVisible();
  await expect(list.getByRole('listitem')).toHaveCount(30);
  await expect(list.getByText(examples[0]!.title, { exact: true })).toBeAttached();
  expect(cursors).toEqual([null, page2]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

  await retry.click();
  await expect(list.getByRole('listitem')).toHaveCount(60);
  await page.getByRole('button', { name: 'Show older', exact: true }).click();
  await expect(list.getByRole('listitem')).toHaveCount(65);
  await expect(page.getByRole('button', { name: 'Show older', exact: true })).toHaveCount(0);
  await expect(retry).toHaveCount(0);
  // Assert every retained item exactly once, rather than trusting the displayed row count alone.
  for (const example of examples) await expect(list.getByText(example.title, { exact: true })).toHaveCount(1);
  expect(new Set(await list.getByRole('listitem').allTextContents()).size).toBe(65);
  expect(cursors).toEqual([null, page2, page2, page3]);
  expect(writes).toEqual([]);
  expect(new URL(page.url()).origin).toBe(origin);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath(`inbox-pages-${width}.png`), animations: 'disabled' });
});
