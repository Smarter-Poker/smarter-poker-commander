/**
 * Tournament Clock Builder Phase 5 (2026-12-13): sponsor scheduling and the
 * Sponsor Report on Displays, and screen time recorded by a paired room TV.
 * Every /api request is answered here; nothing leaves the browser.
 */
import { test, expect, type BrowserContext } from '@playwright/test';
import fs from 'node:fs';
import { TV_VENUE_ID, installTvRoom, screenUrl } from './tvFixtures';

test.use({ serviceWorkers: 'block', video: 'off' });
test.describe.configure({ timeout: 120_000 });

const REPORT = {
  from: '2026-12-07', to: '2026-12-13', totalSeconds: 5400, totalAppearances: 210, screenCount: 2, time_zone: 'America/Chicago',
  sponsors: [
    { name: 'Prime Grill', seconds: 3600, appearances: 150, share: 66.7, days: 5, clockSeconds: 3000, slideSeconds: 600,
      screens: [{ name: 'Bar TV', seconds: 2400, appearances: 100 }, { name: 'Main TV', seconds: 1200, appearances: 50 }] },
    { name: 'Rail Bar', seconds: 1800, appearances: 60, share: 33.3, days: 3, clockSeconds: 1800, slideSeconds: 0,
      screens: [{ name: 'Main TV', seconds: 1800, appearances: 60 }] },
  ],
};

async function installDisplaysHub(context: BrowserContext, baseURL: string | undefined, role = 'owner') {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Synthetic fixtures require a local server.');
  let savedSlides: Array<Record<string, unknown>> = [];
  const writes: Array<{ method: string; path: string; body: unknown }> = [];
  const reportQueries: string[] = [];
  await context.routeWebSocket(url => !url.pathname.startsWith('/_next/'), s => s.close());
  await context.addInitScript(({ venueId, staffRole }) => {
    const venue = { id: venueId, name: 'Riverside Card Room', timezone: 'America/Chicago' };
    localStorage.setItem('commander_staff', JSON.stringify({ id: 'p5-staff', role: staffRole, venue_id: venueId, venue_name: venue.name, auth_type: 'pin',
      pin_verified: true, sig: 'synthetic', session_ts: Date.now(), expires_at: new Date(Date.now() + 864e5).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify(venue));
    localStorage.setItem('commander_venue_timezone', JSON.stringify({ venue_id: venueId, time_zone: 'America/Chicago' }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venueId, status: 'active', tier: 'enterprise' }));
  }, { venueId: TV_VENUE_ID, staffRole: role });
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.fulfill({ status: 204, body: '' });
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
    const body = req.method() === 'GET' || req.method() === 'DELETE' ? null : req.postDataJSON();
    if (req.method() !== 'GET') writes.push({ method: req.method(), path, body });
    let data: unknown = {};
    if (path === '/health') return route.fulfill({ status: 200, json: { status: 'ok', service: 'smarter-poker-commander', version: 'p5' } });
    if (path === '/displays') data = { displays: [] };
    if (path === '/settings') data = { venue_name: 'Riverside Card Room', desk_customization: {} };
    if (path === '/displays/slides') {
      if (req.method() === 'PUT') savedSlides = ((body as { slides?: Array<Record<string, unknown>> })?.slides) || [];
      data = { slides: savedSlides };
    }
    if (path === '/displays/sponsor-airtime') {
      reportQueries.push(url.search);
      data = REPORT;
    }
    const json = Array.isArray(data) ? { success: true, data } : { success: true, ...(data as object), data };
    return route.fulfill({ status: 200, json });
  });
  return { writes, reportQueries, slides: () => savedSlides };
}

test('sponsor share of rotation, active dates and time windows save, edit and show on Displays', async ({ page, context, baseURL }) => {
  const hub = await installDisplaysHub(context, baseURL);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/commander/displays?advanced=1');
  const panel = page.getByTestId('tv-sponsor-manager-panel');
  await expect(panel).toBeVisible({ timeout: 60000 });
  await expect(panel.getByText('No Sponsors Yet')).toBeVisible();

  await panel.getByTestId('open-sponsor-ad-form').click();
  const form = panel.getByTestId('sponsor-ad-form');
  await form.getByLabel('Ad Headline').fill('Steak Night');
  await form.getByLabel('Sponsor Name').fill('Prime Grill');
  await form.getByLabel('Share Of Rotation').selectOption('3');
  await form.getByLabel('Start Date').fill('2026-12-15');
  await form.getByLabel('End Date').fill('2026-12-31');
  await form.getByTestId('add-sponsor-window').click();
  const row = form.getByTestId('sponsor-window-row').first();
  await row.getByRole('button', { name: 'Fri', exact: true }).click();
  await row.getByRole('button', { name: 'Sat', exact: true }).click();
  await row.getByLabel('Window 1 Start').fill('18:00');
  await row.getByLabel('Window 1 End').fill('02:00');
  await form.screenshot({ path: test.info().outputPath('sponsor-form-1440.png') });
  await form.getByTestId('save-sponsor-ad-btn').click();

  await expect.poll(() => hub.slides().length).toBe(1);
  expect(hub.slides()[0]).toMatchObject({ sponsor_name: 'Prime Grill', weight: 3, start_date: '2026-12-15', end_date: '2026-12-31',
    time_windows: [{ days: [5, 6], start: '18:00', end: '02:00' }] });
  const saved = panel.getByTestId('sponsor-ad-row').first();
  await expect(saved.getByTestId('sponsor-share')).toHaveText('3x · 100% Of Rotation');
  await expect(saved.getByTestId('sponsor-dates')).toHaveText('2026-12-15 To 2026-12-31');
  await expect(saved.getByTestId('sponsor-window-label')).toHaveText('Fri Sat 18:00 To 02:00');

  // A refused window: the end equals the start.
  await saved.getByTestId('edit-sponsor-btn').click();
  await expect(form).toHaveAttribute('data-editing', 'true');
  await expect(form.getByLabel('Share Of Rotation')).toHaveValue('3');
  await form.getByLabel('Window 1 End').fill('18:00');
  await form.getByTestId('save-sponsor-ad-btn').click();
  await expect(form.getByRole('alert')).toHaveText('A Time Window Must End After It Starts');
  await form.getByLabel('Window 1 End').fill('23:30');
  await form.getByLabel('Share Of Rotation').selectOption('1');
  await form.getByTestId('save-sponsor-ad-btn').click();
  await expect.poll(() => (hub.slides()[0] as { time_windows?: Array<{ end: string }> })?.time_windows?.[0]?.end).toBe('23:30');
  expect(hub.slides()).toHaveLength(1);
  expect(hub.slides()[0].weight).toBe(1);
  await expect(saved.getByTestId('sponsor-share')).toHaveText('1x · 100% Of Rotation');

  // Second sponsor at 3x: the shares split 25 / 75.
  await panel.getByTestId('open-sponsor-ad-form').click();
  await form.getByLabel('Ad Headline').fill('Happy Hour');
  await form.getByLabel('Sponsor Name').fill('Rail Bar');
  await form.getByLabel('Share Of Rotation').selectOption('3');
  await form.getByTestId('save-sponsor-ad-btn').click();
  await expect(panel.getByTestId('sponsor-ad-row')).toHaveCount(2);
  await expect(panel.getByTestId('sponsor-share')).toHaveText(['1x · 25% Of Rotation', '3x · 75% Of Rotation']);
  await panel.screenshot({ path: test.info().outputPath('sponsor-list-1440.png') });
});

test('owners open the Sponsor Report by date range and export it as CSV', async ({ page, context, baseURL }) => {
  const hub = await installDisplaysHub(context, baseURL);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/commander/displays?advanced=1');
  const panel = page.getByTestId('tv-sponsor-manager-panel');
  await expect(panel).toBeVisible({ timeout: 60000 });
  await panel.getByTestId('open-sponsor-report').click();
  const report = panel.getByTestId('sponsor-report');
  await expect(report.getByTestId('sponsor-report-row')).toHaveCount(2, { timeout: 20000 });
  await expect(report.getByTestId('sponsor-report-total-time')).toContainText('1h 30m 00s');
  await expect(report.getByTestId('sponsor-report-total-appearances')).toContainText('210');
  await expect(report.getByTestId('sponsor-report-total-screens')).toContainText('2');
  await expect(report.getByTestId('sponsor-report-row').first()).toContainText('Prime Grill');
  await expect(report.getByTestId('sponsor-report-row').first()).toContainText('Bar TV · 40m 00s');

  await report.getByLabel('Report From').fill('2026-12-01');
  await report.getByLabel('Report To').fill('2026-12-13');
  await report.getByTestId('load-sponsor-report').click();
  await expect.poll(() => hub.reportQueries.some(q => q.includes('from=2026-12-01') && q.includes('to=2026-12-13'))).toBe(true);

  const download = page.waitForEvent('download');
  await report.getByTestId('export-sponsor-report').click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('sponsor-report-2026-12-07-to-2026-12-13.csv');
  const csv = fs.readFileSync(await file.path(), 'utf8');
  expect(csv).toContain('Sponsor,Screen,Screen Time (Seconds)');
  expect(csv).toContain('Prime Grill,All Screens,3600,1h 00m 00s,150,66.7,5');
  expect(csv).toContain('Rail Bar,Main TV,1800');
  await report.screenshot({ path: test.info().outputPath('sponsor-report-1440.png') });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(report.getByTestId('sponsor-report-card')).toHaveCount(2);
  await expect(report.getByTestId('sponsor-report-card').first()).toBeVisible();
  await expect(report.getByTestId('sponsor-report-table')).toBeHidden();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await report.screenshot({ path: test.info().outputPath('sponsor-report-390.png') });
});

test('a floor supervisor does not see the Sponsor Report key', async ({ page, context, baseURL }) => {
  await installDisplaysHub(context, baseURL, 'floor');
  await page.goto('/commander/displays?advanced=1');
  const panel = page.getByTestId('tv-sponsor-manager-panel');
  await expect(panel).toBeVisible({ timeout: 60000 });
  await expect(panel.getByTestId('open-sponsor-report')).toHaveCount(0);
});

test('a paired Promotions TV records sponsor screen time; a preview records none', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await installTvRoom(context, baseURL);
  const posts: Array<{ headers: Record<string, string>; body: { surface: string; sponsors: Record<string, [number, number]> } }> = [];
  await context.route(`${origin}/api/commander/displays/sponsor-airtime`, async (route) => {
    posts.push({ headers: route.request().headers(), body: route.request().postDataJSON() });
    return route.fulfill({ status: 201, json: { success: true } });
  });
  await context.route(`${origin}/api/commander/displays/takeover*`, route => route.fulfill({ status: 200, json: { success: true, data: {
    active_takeover: null, active_emergency: null,
    display_slides: [{ id: 'sp-grill', title: 'Steak Night', sponsor_name: 'Prime Grill', category: 'sponsor', schedule_mode: 'always', duration_seconds: 30, active: true }],
  } } }));
  await context.addInitScript(({ venueId }) => {
    localStorage.setItem('commander_tv_credential_v1', JSON.stringify({ active: 'tv-bar', byId: { 'tv-bar': { token: 'synthetic-tv', source: 'tv_pair', device_id: 'tv-bar', venue_id: String(venueId) } } }));
  }, { venueId: TV_VENUE_ID });

  // The sponsor slide is the last card of the Promotions deck: go straight to it.
  const showSponsor = async () => {
    const dots = page.getByRole('button', { name: /^Slide \d+$/ });
    await expect(dots.first()).toBeVisible({ timeout: 30000 });
    await dots.nth((await dots.count()) - 1).click();
    await expect(page.locator('[data-tv-custom-slide="sp-grill"]')).toBeVisible({ timeout: 10000 });
  };
  const hide = () => page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });

  await page.goto(screenUrl('/commander/displays/promotions?preview=1'), { timeout: 60000 });
  await showSponsor();
  await page.waitForTimeout(2500);
  await hide();
  await page.waitForTimeout(500);
  expect(posts).toHaveLength(0);

  await page.goto(screenUrl('/commander/displays/promotions'), { timeout: 60000 });
  await showSponsor();
  await page.waitForTimeout(3500);
  await hide();
  await expect.poll(() => posts.length).toBeGreaterThan(0);
  expect(posts[0].headers['x-device-credential']).toBe('synthetic-tv');
  expect(posts[0].headers['x-staff-session']).toBeUndefined();
  expect(posts[0].body.surface).toBe('slides');
  const [seconds, appearances] = posts[0].body.sponsors['sp-grill'];
  expect(seconds).toBeGreaterThanOrEqual(2);
  expect(appearances).toBe(1);
});
