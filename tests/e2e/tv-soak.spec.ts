/**
 * Room TV 24-hour soak - Shard A (screens 0..1: waitlist, promotions).
 * Sharded across 4 balanced browser specs (`tv-soak.spec.ts`, `tv-soak-b.spec.ts`,
 * `tv-soak-c.spec.ts`, `tv-soak-d.spec.ts`) so CI shards finish in parallel.
 */
import { test } from '@playwright/test';
import { TV_SCREENS } from './tvFixtures';
import { runTvSoakSlice } from './tvSoakRunner';

test.use({
  serviceWorkers: 'block', video: 'off', trace: 'off', viewport: { width: 1920, height: 1080 },
  launchOptions: { args: ['--disable-dev-shm-usage'], ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) },
});

runTvSoakSlice(TV_SCREENS.slice(0, 2));
