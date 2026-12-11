/**
 * Data Exports and Downloads (2026-12-11, Reports & Systems lane E).
 * Changelog: docs/changelog/2026-12-11-reports-and-systems.md
 *
 * Run only against a local app:
 *   CI=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:3199 npx playwright test tests/e2e/reports-systems-lane-e.spec.ts --project=chromium
 */
import { test, expect, type Page, type Route } from '@playwright/test';
import { createHmac } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

test.use({ serviceWorkers: 'block', video: 'off' });

const SHOTS = process.env.LANE_E_SHOTS || '';
const DAY = 864e5;
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString();

const job = (id: string, export_type: string, over: Record<string, unknown> = {}) => ({
  id, venue_id: 990001, export_type, format: 'csv', status: 'completed', row_count: 1204, file_size: 90213,
  date_from: null, date_to: null, error_message: null, created_at: iso(-1), expires_at: iso(6), ...over,
});
const EXPORTS = [
  job('job-ready', 'players'),
  job('job-capped', 'cashier_ledger', { row_count: 250000, row_limit_reached: true, file_size: 60000000, date_from: '2026-01-01', date_to: '2026-12-11' }),
  job('job-empty', 'promotions', { row_count: 0, file_size: 0 }),
  job('job-expired', 'tax_w2g', { format: 'json', row_count: 12, created_at: iso(-9), expires_at: iso(-2), date_from: '2026-11-01', date_to: '2026-11-30' }),
  job('job-failed', 'audit_logs', { status: 'failed', row_count: null, file_size: null, error_message: 'Fixture Table Timed Out' }),
  job('job-6', 'member_roster', { row_count: 114 }),
  job('job-7', 'sessions', { row_count: 388 }),
  job('job-8', 'waitlist_history', { row_count: 52 }),
];
const TOURNAMENTS = [
  ['t1', 'Daily Deepstack NLH', 45, 4500], ['t2', 'Ladies Night Turbo', 40, 1400], ['t3', 'Thursday PLO Turbo', 25, 2625],
  ['t4', 'Wednesday Bounty Brawl', 31, 4800], ['t5', 'Sunday Major', 120, 30000], ['t6', 'Monday Mixer', 18, 900],
  ['t7', 'Friday Freezeout', 60, 9000], ['t8', 'Seniors Championship', 72, 14400],
].map(([id, name, entries, pool], i) => ({
  id, name, status: 'completed', current_entries: entries, actual_prizepool: pool, scheduled_start: iso(-(i + 1)),
}));
const CLOSE_ACTIVE = {
  today_key: '2026-12-11', closes: [],
  summary: {
    cage: { buy_ins_only: 5200, total_buy_ins: 6100, total_cash_outs: 3100, total_time_sales: 640, total_memberships: 260 },
    revenue: { time_revenue: 640, membership_revenue: 260, tournament_fees: 415, comps_awarded: 55 },
  },
};
const CLOSE_QUIET = { today_key: '2026-12-11', closes: [], summary: { cage: {}, revenue: {} } };
const SHA = 'ab12'.repeat(16);
const RELEASE = {
  version: '4.5', publishedAt: '2026-11-28T12:00:00Z', macArches: ['arm64', 'x64'],
  notes: 'Faster Start.\nReceipt Printing Fixes.',
  platforms: {
    windows: [
      { label: 'Windows Installer', kind: 'win-setup', arch: 'x64', fileName: 'fixture-setup.exe', sizeLabel: '98.1 MB', url: '/fixture-setup.exe' },
      { label: 'Windows Portable', kind: 'win-portable', arch: 'x64', fileName: 'fixture-portable.exe', sizeLabel: '97.0 MB', url: '/fixture-portable.exe' },
    ],
    mac: [
      { label: 'macOS Disk Image (Apple Silicon)', kind: 'mac-dmg', arch: 'arm64', fileName: 'fixture-arm64.dmg', sizeLabel: '108.5 MB', sha256: SHA, url: '/fixture-arm64.dmg' },
      { label: 'macOS Disk Image (Intel)', kind: 'mac-dmg', arch: 'x64', fileName: 'fixture-x64.dmg', sizeLabel: '114.1 MB', url: '/fixture-x64.dmg' },
      { label: 'macOS ZIP Archive (Apple Silicon)', kind: 'mac-zip', arch: 'arm64', fileName: 'fixture-arm64.zip', sizeLabel: '113.5 MB', url: '/fixture-arm64.zip' },
      { label: 'macOS ZIP Archive (Intel)', kind: 'mac-zip', arch: 'x64', fileName: 'fixture-x64.zip', sizeLabel: '120.3 MB', url: '/fixture-x64.zip' },
    ],
    linux: [{ label: 'Linux AppImage', kind: 'linux-appimage', arch: 'x64', fileName: 'fixture.AppImage', sizeLabel: '101.0 MB', url: '/fixture.AppImage' }],
  },
};

type Fixture = {
  exports: unknown[];
  close: unknown;
  createStatus: number;
  createBody: (body: Record<string, unknown>) => unknown;
  created: Record<string, unknown>[];
  downloads: string[];
  release: { status: number; json: unknown };
};

async function fixture(page: Page, baseURL: string | undefined): Promise<Fixture> {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) throw Error('Fixtures require loopback');
  const payload = Buffer.from(JSON.stringify({ userId: 'local-lane-e-qa', exp: Math.floor(Date.now() / 1000) + 600 })).toString('base64url');
  const signature = createHmac('sha256', 'local-commander-metrics-test-only').update(payload).digest('base64url');
  await page.context().addCookies([{ name: 'commander_admin_session', value: payload + '.' + signature, url: origin, httpOnly: true }]);
  await page.context().routeWebSocket('**/*', socket => socket.close());
  await page.addInitScript(() => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'fixture', role: 'owner', venue_id: 990001, venue_name: 'Club JAQK QA', display_name: 'QA Staff',
      auth_type: 'pin', pin_verified: true, sig: 'invalid-local-fixture', session_ts: now,
      expires_at: new Date(now + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: 990001, tier: 'enterprise', status: 'active', created_at: new Date(now).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: 990001, name: 'Club JAQK QA', timezone: 'America/Chicago' }));
  });
  const fx: Fixture = {
    exports: EXPORTS, close: CLOSE_ACTIVE, createStatus: 201, created: [], downloads: [],
    createBody: body => {
      const created = job('job-new', String(body.export_type), { row_count: 42, format: body.format, date_from: body.date_from ?? null, date_to: body.date_to ?? null, created_at: iso(0), expires_at: iso(7) });
      return { success: true, data: { export: created }, export: created };
    },
    release: { status: 200, json: { available: true, stale: false, release: RELEASE } },
  };
  await page.route('**/*', async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/desktop-release') return route.fulfill({ status: fx.release.status, headers, json: fx.release.json });
      if (path === '/staff/verify-pin') return route.fulfill({ headers, json: { success: true, data: { staff: { role: 'owner' } } } });
      if (path === '/exports' && req.method() === 'POST') {
        const body = req.postDataJSON();
        fx.created.push(body);
        return route.fulfill({ status: fx.createStatus, headers, json: fx.createBody(body) });
      }
      if (path === '/exports') return route.fulfill({ headers, json: { success: true, data: { exports: fx.exports }, exports: fx.exports } });
      const download = path.match(/^\/exports\/([^/]+)\/download$/);
      if (download) {
        fx.downloads.push(download[1]);
        if (download[1] === 'job-expired') return route.fulfill({ status: 410, headers, json: { success: false, error: 'Export Link Has Expired' } });
        return route.fulfill({ headers: { ...headers, 'content-type': 'text/csv; charset=utf-8' }, body: 'id,name\n1,Fixture\n' });
      }
      if (path === '/exports/hendon-mob') {
        fx.downloads.push('hendon:' + url.searchParams.get('tournament_id') + ':' + url.searchParams.get('format'));
        await new Promise(r => setTimeout(r, 250));
        return route.fulfill({ headers: { ...headers, 'content-type': 'text/csv; charset=utf-8' }, body: 'Place,Name\n1,Fixture\n' });
      }
      if (path === '/tournaments') return route.fulfill({ headers, json: { success: true, data: { tournaments: TOURNAMENTS } } });
      if (path === '/close-day') return route.fulfill({ headers, json: { success: true, data: fx.close } });
      if (path === '/tables') return route.fulfill({ headers, json: { success: true, data: { tables: [{ id: 't', table_number: 1, status: 'in_use', max_seats: 9 }] } } });
      if (path === '/members') return route.fulfill({ headers, json: { success: true, data: { members: [{ id: 'm', member_number: '100', total_visits: 3 }], total: 1 } } });
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });
  return fx;
}

async function openExports(page: Page) {
  await page.goto('/commander/exports');
  const pin = page.getByPlaceholder('• • • •');
  await pin.fill('0000');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Export A Dataset' })).toBeVisible();
}

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  // Lazy artwork below the fold has to be on screen once before a full-page capture.
  await page.evaluate(async () => {
    for (const img of Array.from(document.images)) { img.loading = 'eager'; }
    await Promise.all(Array.from(document.images).map(img => img.complete ? null : new Promise(r => { img.onload = r; img.onerror = r; })));
  });
  await page.screenshot({ path: join(SHOTS, name + '.png'), fullPage: true, animations: 'disabled' });
}

const brokenImages = (page: Page, scope: string) => page.evaluate(async sel => {
  const imgs = Array.from(document.querySelectorAll<HTMLImageElement>(sel + ' img'));
  await Promise.all(imgs.map(img => { img.loading = 'eager'; return img.complete ? null : new Promise(r => { img.onload = r; img.onerror = r; }); }));
  return { total: imgs.length, broken: imgs.filter(img => !img.naturalWidth).map(img => img.getAttribute('src')) };
}, scope);

test('a dataset export is three taps: dataset, range, download', async ({ page, baseURL }) => {
  const fx = await fixture(page, baseURL);
  await openExports(page);

  const tiles = page.locator('[data-export-type]');
  await expect(tiles).toHaveCount(11);
  const art = await brokenImages(page, '[data-tour="exp-create"]');
  expect(art).toEqual({ total: 11, broken: [] });
  // Rendered artwork on every frame: no line-icon glyph stands in for it.
  await expect(page.locator('[data-tour="exp-create"] [data-export-type] svg.lucide:not(.lucide-chevron-right)')).toHaveCount(0);

  await tiles.filter({ hasText: 'Player Data' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export Player Data' });
  await expect(dialog.getByRole('button', { name: 'All Time' })).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.locator('[data-export-summary]')).toHaveText('Player Data • All Time • CSV');
  await dialog.getByRole('button', { name: 'Last 7 Days' }).click();
  await expect(dialog.getByRole('button', { name: 'Last 7 Days' })).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.getByRole('button', { name: 'All Time' })).toHaveAttribute('aria-pressed', 'false');
  await dialog.getByRole('button', { name: 'JSON (Raw Data)' }).click();
  await expect(dialog.locator('[data-export-summary]')).toContainText(' To ');
  await expect(dialog.locator('[data-export-summary]')).toContainText('JSON');

  const downloading = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Export And Download' }).click();
  const file = await downloading;
  expect(file.suggestedFilename()).toMatch(/^players_\d{4}-\d{2}-\d{2}\.json$/);
  expect(fx.created).toHaveLength(1);
  expect(fx.created[0]).toMatchObject({ venue_id: 990001, export_type: 'players', format: 'json' });
  expect(String(fx.created[0].date_from)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(fx.downloads).toEqual(['job-new']);
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('[data-export-message="success"]')).toHaveText('Player Data Export Downloaded (42 Rows)');
});

test('an export with no rows, a refused request and a failed job each say so', async ({ page, baseURL }) => {
  const fx = await fixture(page, baseURL);
  await openExports(page);
  const downloads: string[] = [];
  page.on('download', f => downloads.push(f.suggestedFilename()));

  fx.createBody = body => {
    const created = job('job-none', String(body.export_type), { row_count: 0, file_size: 0 });
    return { success: true, data: { export: created }, export: created };
  };
  await page.locator('[data-export-type="comps"]').click();
  await page.getByRole('button', { name: 'Export And Download' }).click();
  await expect(page.locator('[data-export-message="error"]')).toHaveText('No Comp Transactions Rows Found For That Range. Nothing To Download.');
  expect(fx.downloads).toEqual([]);

  fx.createStatus = 400;
  fx.createBody = () => ({ success: false, error: 'Fixture Refused The Range' });
  await page.locator('[data-export-type="comps"]').click();
  const dialog = page.getByRole('dialog', { name: 'Export Comp Transactions' });
  await dialog.getByRole('button', { name: 'Export And Download' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Fixture Refused The Range');
  await expect(dialog.getByRole('button', { name: 'Export And Download' })).toBeEnabled();

  fx.createStatus = 500;
  fx.createBody = body => {
    const failed = job('job-broke', String(body.export_type), { status: 'failed', error_message: 'Fixture Processor Crashed' });
    return { success: false, error: 'Export Processing Failed', data: { export: failed }, export: failed };
  };
  await dialog.getByRole('button', { name: 'Export And Download' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('[data-export-message="error"]')).toHaveText('Fixture Processor Crashed');
  await page.keyboard.press('Escape');
  expect(downloads).toEqual([]);
});

test('recent exports show what each file can still do', async ({ page, baseURL }) => {
  const fx = await fixture(page, baseURL);
  await openExports(page);
  const recent = page.locator('[data-tour="exp-recent"]');
  await expect(page.getByRole('status').filter({ hasText: 'Ready To Download' })).toHaveText('5 Ready To Download - Kept For 7 Days');
  await expect(recent.locator('[data-export-row]')).toHaveCount(6);

  const capped = recent.locator('[data-export-row]').filter({ hasText: 'Cashier Ledger' });
  await expect(capped).toContainText('250,000 Rows');
  await expect(capped).toContainText('Row Limit Reached (250,000). Export A Shorter Date Range To Get The Rest.');
  await expect(capped).toContainText('Jan 1, 2026 To Dec 11, 2026');

  const empty = recent.locator('[data-export-row="empty"]');
  await expect(empty).toContainText('No Rows');
  await expect(empty.getByRole('button')).toHaveCount(0);

  const expired = recent.locator('[data-export-row="expired"]');
  await expect(expired).toContainText('Expired');
  await expect(expired.getByRole('button', { name: /Download/ })).toHaveCount(0);

  const failed = recent.locator('[data-export-row="failed"]');
  await expect(failed).toContainText('Fixture Table Timed Out');

  // Expired: one tap rebuilds the same dataset, range and format, then downloads it.
  const downloading = page.waitForEvent('download');
  await expired.getByRole('button', { name: 'Export Again Tax & W-2G Forms' }).click();
  await downloading;
  expect(fx.created[0]).toMatchObject({ export_type: 'tax_w2g', format: 'json', date_from: '2026-11-01', date_to: '2026-11-30' });

  const again = page.waitForEvent('download');
  await recent.getByRole('button', { name: 'Download Player Data' }).click();
  expect((await again).suggestedFilename()).toMatch(/^players_.*\.csv$/);

  await recent.getByRole('button', { name: 'Show All 8 Exports' }).click();
  await expect(recent.locator('[data-export-row]')).toHaveCount(8);
});

test('accounting journals balance, and an empty or unreadable day downloads nothing', async ({ page, baseURL }) => {
  const fx = await fixture(page, baseURL);
  await openExports(page);
  const downloads: string[] = [];
  page.on('download', f => downloads.push(f.suggestedFilename()));

  fx.close = CLOSE_QUIET;
  await page.getByRole('button', { name: /QuickBooks Online GL Journal/ }).click();
  await expect(page.locator('[data-export-message="error"]')).toHaveText('No Money Activity To Journal For Dec 11, 2026. Nothing To Download.');

  fx.close = { today_key: '2026-12-11', closes: [] };
  await page.getByRole('button', { name: /Xero Manual Journal/ }).click();
  await expect(page.locator('[data-export-message="error"]')).toContainText('Close Day Figures Are Unavailable');
  expect(downloads).toEqual([]);

  fx.close = CLOSE_ACTIVE;
  const qb = page.waitForEvent('download');
  await page.getByRole('button', { name: /QuickBooks Online GL Journal/ }).click();
  const file = await qb;
  expect(file.suggestedFilename()).toBe('quickbooks-gl-journal-2026-12-11.csv');
  const chunks: Buffer[] = [];
  for await (const chunk of await file.createReadStream()) chunks.push(chunk as Buffer);
  const rows = Buffer.concat(chunks).toString('utf8').replace(/^﻿/, '').trim().split('\n').slice(1).map(r => r.split(','));
  expect(rows.length).toBeGreaterThan(4);
  const cents = (v: string) => Math.round(Number(v || 0) * 100);
  const debits = rows.reduce((sum, r) => sum + cents(r[3]), 0);
  const credits = rows.reduce((sum, r) => sum + cents(r[4]), 0);
  expect(debits).toBe(credits);
  // Chip buy-ins only reach the vault line; time and membership sales are revenue.
  expect(rows.some(r => r[2] === 'Cage Cash Vault' && r[3] === '5200.00')).toBe(true);
  await expect(page.locator('[data-export-message="success"]')).toHaveText('QuickBooks Online GL Journal For Dec 11, 2026 Downloaded');

  const snap = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download Daily Room Snapshot (JSON)', exact: true }).click();
  expect((await snap).suggestedFilename()).toMatch(/^daily-room-snapshot-990001-2026-12-11-\d+\.json$/);
});

test('Hendon Mob search reaches every tournament and one file downloads at a time', async ({ page, baseURL }) => {
  const fx = await fixture(page, baseURL);
  await openExports(page);
  const hendon = page.locator('[data-tour="exp-hendon"]');
  await expect(hendon.locator('[data-hendon-row]')).toHaveCount(6);
  await expect(hendon.getByText('Seniors Championship')).toHaveCount(0);
  await hendon.getByRole('searchbox', { name: 'Filter Completed Tournaments' }).fill('seniors');
  await expect(hendon.locator('[data-hendon-row]')).toHaveCount(1);
  await expect(hendon.getByText('Seniors Championship')).toBeVisible();
  await hendon.getByRole('searchbox').fill('zzz');
  await expect(hendon.getByText('No Completed Tournaments Match That Filter')).toBeVisible();
  await hendon.getByRole('searchbox').fill('');
  await hendon.getByRole('button', { name: 'Show All 8 Tournaments' }).click();
  await expect(hendon.locator('[data-hendon-row]')).toHaveCount(8);

  const downloading = page.waitForEvent('download');
  await hendon.getByRole('button', { name: 'Download Sunday Major Hendon Mob CSV' }).click();
  await expect(hendon.getByRole('button', { name: 'Download Sunday Major Hendon Mob JSON' })).toBeDisabled();
  expect((await downloading).suggestedFilename()).toBe('hendon_mob_t5.csv');
  expect(fx.downloads).toEqual(['hendon:t5:csv']);
  await expect(hendon.getByRole('button', { name: 'Download Sunday Major Hendon Mob JSON' })).toBeEnabled();
});

test.describe('Downloads on a Mac', () => {
  test.use({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15' });

  test('leads with this computer, folds the rest, and tells the truth when the release cannot load', async ({ page, baseURL }) => {
    const fx = await fixture(page, baseURL);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    fx.release = { status: 503, json: { available: false, error: 'Fixture GitHub Offline' } };
    await page.goto('/commander/downloads');
    await expect(page.getByRole('alert').filter({ hasText: 'Downloads Unavailable, Try Again' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open Releases Page' })).toHaveAttribute('href', /club-commander-desktop\/releases$/);
    await expect(page.locator('[data-desktop-download]')).toHaveCount(0);

    fx.release = { status: 200, json: { available: true, stale: true, release: RELEASE } };
    await page.getByRole('button', { name: 'Try Again' }).click();
    await expect(page.locator('[data-desktop-release-stale]')).toBeVisible();
    await expect(page.getByRole('button', { name: 'macOS', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-desktop-detected="mac"]')).toHaveText('This Computer Runs macOS.');
    await expect(page.locator('[data-desktop-release-version]')).toContainText('Version 4.5 - Released November 28, 2026');

    const primary = page.getByRole('link', { name: 'Download macOS Disk Image (Apple Silicon)' });
    await expect(primary).toHaveAttribute('href', '/fixture-arm64.dmg');
    // The Intel build of the same installer is one visible tap away, never buried.
    await expect(page.getByRole('link', { name: 'Intel Mac? Download macOS Disk Image (Intel)' })).toHaveAttribute('href', '/fixture-x64.dmg');
    const others = page.locator('details').filter({ hasText: 'Other macOS Downloads (2)' });
    await expect(others).not.toHaveAttribute('open', '');
    await expect(page.getByRole('link', { name: 'Download macOS ZIP Archive (Intel)' })).toBeHidden();
    await others.locator('summary').click();
    await expect(page.getByRole('link', { name: 'Download macOS ZIP Archive (Intel)' })).toHaveAttribute('href', '/fixture-x64.zip');

    await page.locator('details').filter({ hasText: 'Verify This Download' }).locator('summary').click();
    await page.getByRole('button', { name: 'Copy Checksum' }).click();
    await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(SHA);

    await page.locator('details').filter({ hasText: 'What Is New In Version 4.5' }).locator('summary').click();
    await expect(page.locator('[data-desktop-release-notes]')).toHaveText('Faster Start.\nReceipt Printing Fixes.');

    await page.getByRole('button', { name: 'Windows', exact: true }).click();
    await expect(page.locator('[data-desktop-detected="mac"]')).toHaveText('This Computer Runs macOS. You Are Viewing Windows.');
    await expect(page.getByRole('link', { name: 'Download Windows Installer' })).toHaveAttribute('href', '/fixture-setup.exe');
    await expect(page.getByText('macOS Says The App Cannot Be Opened?')).toHaveCount(0);

    // The emblem and every station frame carry loaded artwork, not a glyph.
    expect(await brokenImages(page, '[data-commander-desktop-emblem]')).toEqual({ total: 1, broken: [] });
    expect(await brokenImages(page, '[data-floor-station]')).toEqual({ total: 5, broken: [] });
    await expect(page.locator('img[src*="club-commander-logo"], img[src*="desktop-mark"]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Copy URL For Waitlist Desk' }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/\/commander\/waitlist\/desk$/);
    await expect(page.getByRole('link', { name: 'Open TV Displays' })).toHaveAttribute('href', '/commander/displays');
  });
});

test.describe('Downloads on a tablet', () => {
  test.use({ userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' });

  test('puts the tablet install guide ahead of the desktop installers', async ({ page, baseURL }) => {
    await fixture(page, baseURL);
    await page.goto('/commander/downloads');
    await expect(page.locator('[data-desktop-downloads-state="ready"]')).toBeVisible();
    const order = await page.evaluate(() => {
      const tablet = document.querySelector('[aria-label="Tablet And Phone Install"]')!;
      const desktop = document.querySelector('[aria-label="Desktop Download"]')!;
      return Boolean(tablet.compareDocumentPosition(desktop) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(order).toBe(true);
    await expect(page.locator('[data-desktop-detected]')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'View iPad & Android Install Guide' })).toHaveAttribute('href', '/commander/install');
  });
});

for (const width of [1440, 390]) {
  test('photograph Exports and Downloads at ' + width, async ({ page, baseURL }) => {
    test.skip(!SHOTS, 'Set LANE_E_SHOTS to a folder to write the screenshots');
    await fixture(page, baseURL);
    await page.setViewportSize({ width, height: width > 400 ? 1000 : 844 });
    await openExports(page);
    await shot(page, 'exports-' + width);
    await page.locator('[data-export-type="cashier_ledger"]').click();
    await page.getByRole('button', { name: 'Last 30 Days' }).click();
    await page.screenshot({ path: join(SHOTS, 'exports-options-' + width + '.png'), animations: 'disabled' });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'userAgent', { get: () => 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131 Safari/537.36' });
    });
    await page.goto('/commander/downloads');
    await expect(page.locator('[data-desktop-downloads-state="ready"]')).toBeVisible();
    await shot(page, 'downloads-' + width);
  });
}
