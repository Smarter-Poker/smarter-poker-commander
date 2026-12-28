/**
 * Room TV 24-hour soak - Shard D (screens 6..7: announcements, tables).
 */
import { test } from '@playwright/test';
import { TV_SCREENS } from './tvFixtures';
import { runTvSoakSlice } from './tvSoakRunner';

test.use({
  serviceWorkers: 'block', video: 'off', trace: 'off', viewport: { width: 1920, height: 1080 },
  launchOptions: { args: ['--disable-dev-shm-usage'], ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) },
});

runTvSoakSlice(TV_SCREENS.slice(6, 8));
