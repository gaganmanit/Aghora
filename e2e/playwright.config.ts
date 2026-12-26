import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end smoke test against the running compose stack (deploy/docker-compose.yml with
 * DOMAIN=localhost; Caddy's local certificate is not trusted, hence ignoreHTTPSErrors).
 * E2E_BASE_URL overrides the address; E2E_CHROMIUM_PATH points at a local Chrome/Chromium
 * when Playwright's own browser download is not available.
 */
export default defineConfig({
  testDir: '.',
  outputDir: './test-results',
  timeout: 180_000,
  expect: { timeout: 15_000 },
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: process.env.E2E_BASE_URL ?? 'https://localhost',
    ignoreHTTPSErrors: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: {
      // Lets the PWA's service worker register despite the untrusted local certificate, so it
      // runs under the production CSP too (ignoreHTTPSErrors alone does not allow that).
      args: ['--ignore-certificate-errors'],
      ...(process.env.E2E_CHROMIUM_PATH ? { executablePath: process.env.E2E_CHROMIUM_PATH } : {}),
    },
  },
});
