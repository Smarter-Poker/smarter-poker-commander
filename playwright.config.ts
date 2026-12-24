/**
 * Playwright Configuration — Commander
 * Phase 3.2 scaffold completion (2026-04-27)
 *
 * Specs live in `tests/e2e/`. The PIN-gate flow is the priority spec —
 * everything else routes through it. Run locally against `npm run dev`
 * (port 3001), CI runs against `commander.smarter.poker` preview deploys.
 */
import { defineConfig, devices } from '@playwright/test';

const PORT = 3001;
const LOCAL = `http://127.0.0.1:${PORT}`;

// A trace or a video of a signed-in run holds that account's session (every
// request header, every value handed to the page), and these runs upload their
// failures to a public repository. So a run that was given the probe's
// credentials records neither; screenshots stay. Pinned by
// tests/unit/probePasswordIsNeverRecorded.law.test.js.
const SIGNED_IN = !!process.env.PLAYWRIGHT_TEST_PASSWORD;

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',

  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL || LOCAL,
    trace: SIGNED_IN ? 'off' : 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: SIGNED_IN ? 'off' : 'retain-on-failure',
  },

  // Three browsers on purpose (2026-09-04). The first report of the 2026-09-03
  // login outage said "issues with mobile, desktop loads but does not work";
  // a Chromium-only suite would have called that green. WebKit is Safari's
  // engine, and Safari partitions storage per site in ways Chromium does not,
  // which is exactly where a cross-subdomain login goes wrong first.
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // The required build check already uses the runner's installed Chrome
        // for API resilience. Reuse that browser for the isolated entry cases.
        ...(process.env.CHROME_PATH ? { launchOptions: { executablePath: process.env.CHROME_PATH } } : {}),
      },
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
    },
    {
      name: 'mobile-safari',
      use: { ...devices['iPhone 13'] },
    },
  ],

  // Local dev server boot — only when running locally, not in CI.
  webServer: process.env.CI
    ? undefined
    : {
        command: `npm run dev`,
        port: PORT,
        reuseExistingServer: true,
        timeout: 120_000,
      },
});
