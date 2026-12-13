/**
 * Settings, Exports, Downloads and Reputation: keyboard, screen readers,
 * contrast and Spanish (2026-12-11, round 3 lane `polish`).
 * Changelog: docs/changelog/2026-12-11-r3-polish.md
 * Local app only (every API answer is a fixture; nothing reaches a real room):
 *   CI=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:3204 npx playwright test tests/e2e/reports-systems-polish.spec.ts --project=chromium
 */
import { test, expect, type Page } from '@playwright/test';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

test.use({ serviceWorkers: 'block', video: 'off' });

const DICT: Record<string, string> = JSON.parse(fs.readFileSync(path.join(__dirname, '../../src/lib/commander/i18n/staff-es.json'), 'utf8'));
const PAGES = ['/commander/settings', '/commander/exports', '/commander/downloads', '/commander/reputation'];
const DAY = 864e5;
const iso = (d: number) => new Date(Date.now() + d * DAY).toISOString();

const settingsData = {
  venue_id: 990001, room_open: true, security_gate_enabled: true, default_game_type: 'nlh', default_stakes: '1/2',
  max_tables: 20, default_seats_per_table: 9, default_starting_chips: 20000, late_reg_levels: 6, house_rules: 'English Only At The Table.',
  hard_stop_enabled: true, hard_stop_time: '02:00', business_day_rollover_hour: 4, sms_notifications_enabled: true,
  push_notifications_enabled: false, owner_email_reports_enabled: true, owner_report_emails: ['partner@example.com'],
  email_configured: true, sms_configured: true, sms_cooldown_minutes: 5, max_waitlist_size: 50, call_timeout_minutes: 5,
  default_wait_time_per_player: 15, show_player_names_on_display: true, auto_refresh_interval: 30, has_kiosk_exit_pin: true,
  floor_call_types: ['Floor', 'Brush'], venue_type: 'texas', time_billing_rate: 12, auto_comp_rate: 1,
  game_rate_overrides: [{ id: 'o1', game: 'PLO', stakes: '2/5', time_rate: 15, comp_rate: 2 }], bulk_time_packages: [{ id: 'p1', name: 'Ten Hour Pass', hours: 10, price: 100, active: true }],
  dual_approval_thresholds: { cage_fill_usd: 1000, payout_usd: 5000, comp_award_usd: 250, void_adjustment_usd: 500, variance_tolerance_usd: 25 },
  venue_profile: { id: 990001, name: 'Club JAQK QA', city: 'Louisville', state: 'KY', timezone: 'America/Chicago' },
};
const job = (id: string, export_type: string, over: Record<string, unknown> = {}) => ({
  id, venue_id: 990001, export_type, format: 'csv', status: 'completed', row_count: 1204, file_size: 90213,
  date_from: null, date_to: null, error_message: null, created_at: iso(-1), expires_at: iso(6), ...over,
});
const EXPORTS = [job('job-ready', 'players'), job('job-failed', 'audit_logs', { status: 'failed', row_count: null, error_message: 'Fixture Timed Out' })];
const TOURNAMENTS = [{ id: 't1', name: 'Daily Deepstack NLH', status: 'completed', current_entries: 45, actual_prizepool: 4500, scheduled_start: iso(-1) }];
const RELEASE = {
  version: '4.5', publishedAt: '2026-11-28T12:00:00Z', macArches: ['arm64', 'x64'], notes: 'Faster Start.',
  platforms: {
    windows: [{ label: 'Windows Installer', kind: 'win-setup', arch: 'x64', fileName: 'fixture-setup.exe', sizeLabel: '98.1 MB', url: '/fixture-setup.exe' }],
    mac: [{ label: 'macOS Disk Image (Apple Silicon)', kind: 'mac-dmg', arch: 'arm64', fileName: 'fixture-arm64.dmg', sizeLabel: '108.5 MB', url: '/fixture-arm64.dmg' }],
    linux: [{ label: 'Linux AppImage', kind: 'linux-appimage', arch: 'x64', fileName: 'fixture.AppImage', sizeLabel: '101.0 MB', url: '/fixture.AppImage' }],
  },
};
const MEMBER = '11111111-1111-4111-8111-111111111111';
const SCORES = [{ player_id: MEMBER, member_id: MEMBER, player_name: 'Derek Fields', member_number: '1042', overall_score: 4.63, reliability_avg: 5, sportsmanship_avg: 4.5, etiquette_avg: 4.5, communication_avg: 4.5, total_reviews: 4, venue_review_count: 4, contexts: ['cash_game'], latest_review_at: '2026-12-09T20:00:00Z' }];
const SEARCH = [{ id: MEMBER, first_name: 'Derek', last_name: 'Fields', member_number: '1042', phone: '(502) 555-0101' }];

type Room = { puts: unknown[] };

async function fixture(page: Page, baseURL: string | undefined, lang: 'en' | 'es' = 'en'): Promise<Room> {
  const origin = new URL(baseURL || 'http://127.0.0.1:3204').origin;
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) throw Error('Fixtures require loopback');
  const payload = Buffer.from(JSON.stringify({ userId: 'local-polish-qa', exp: Math.floor(Date.now() / 1000) + 600 })).toString('base64url');
  const signature = createHmac('sha256', 'local-commander-metrics-test-only').update(payload).digest('base64url');
  await page.context().addCookies([{ name: 'commander_admin_session', value: payload + '.' + signature, url: origin, httpOnly: true }]);
  await page.context().routeWebSocket('**/*', socket => socket.close());
  await page.addInitScript((l) => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'fixture', role: 'owner', venue_id: 990001, venue_name: 'Club JAQK QA', display_name: 'QA Staff',
      auth_type: 'pin', pin_verified: true, sig: 'invalid-local-fixture', session_ts: now, expires_at: new Date(now + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: 990001, tier: 'enterprise', status: 'active', created_at: new Date(now).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: 990001, name: 'Club JAQK QA', timezone: 'America/Chicago' }));
    localStorage.setItem('commander_staff_lang', l);
  }, lang);
  const room: Room = { puts: [] };
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, PUT, POST, OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const p = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (p === '/staff/verify-pin') return route.fulfill({ headers, json: { success: true, data: { valid: true, staff: { id: 'fixture', role: 'owner' } } } });
      if (p === '/settings' && req.method() !== 'GET') {
        const body = req.postDataJSON?.() || {};
        room.puts.push(body);
        return route.fulfill({ headers, json: { success: true, data: { ...settingsData, ...body } } });
      }
      if (p === '/settings') return route.fulfill({ headers, json: { success: true, data: settingsData } });
      if (p === '/billing') return route.fulfill({ headers, json: { success: true, data: { status: 'active', tier: 'club', plans: [] } } });
      if (p === '/exports') return route.fulfill({ headers, json: { success: true, data: { exports: EXPORTS }, exports: EXPORTS } });
      if (p === '/tournaments') return route.fulfill({ headers, json: { success: true, data: { tournaments: TOURNAMENTS } } });
      if (p === '/desktop-release') return route.fulfill({ headers, json: { available: true, stale: false, release: RELEASE } });
      if (p === '/reputation') return route.fulfill({ headers, json: { success: true, data: { scores: SCORES, truncated: false } } });
      if (p === '/members/search') return route.fulfill({ headers, json: { success: true, data: SEARCH } });
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });
  return room;
}

async function visit(page: Page, url: string) {
  await page.goto(url);
  await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
  const pin = page.getByPlaceholder('• • • •');
  if (await pin.isVisible({ timeout: 3000 }).catch(() => false)) {
    await pin.fill('0000');
    await page.getByRole('button', { name: /^(Unlock|Desbloquear)$/ }).click();
  }
  await expect(page.locator('main').first()).toBeVisible({ timeout: 15000 });
}

/** The focused element shows a ring: an outline of 2px or more, or a box shadow. */
async function focusIsVisible(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return false;
    const cs = getComputedStyle(el);
    return (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2) || (cs.boxShadow !== 'none' && cs.boxShadow !== '');
  });
}

const activeInside = (page: Page, selector: string) => page.evaluate((s) => Boolean(document.activeElement && document.activeElement.closest(s)), selector);

/** Every control in main has an accessible name. */
async function unnamedControls(page: Page) {
  return page.evaluate(() => {
    const name = (el: Element) => {
      const aria = el.getAttribute('aria-label');
      if (aria && aria.trim()) return aria;
      const by = el.getAttribute('aria-labelledby');
      if (by) { const t = by.split(/\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' ').trim(); if (t) return t; }
      const input = el as HTMLInputElement;
      if (input.labels && input.labels.length) { const t = Array.from(input.labels).map((l) => l.textContent || '').join(' ').trim(); if (t) return t; }
      const text = (el.textContent || '').trim();
      if (text && !['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName)) return text;
      return el.getAttribute('title') || (el.querySelector('img[alt]')?.getAttribute('alt') || '');
    };
    const bad: string[] = [];
    for (const el of Array.from(document.querySelectorAll('main :is(button, a[href], input:not([type="hidden"]), select, textarea, [role="switch"], [role="tab"], [role="radio"])'))) {
      const r = (el as HTMLElement).getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (!String(name(el)).trim()) bad.push(el.outerHTML.slice(0, 120));
    }
    return bad;
  });
}

/**
 * Text whose contrast against what it sits on is under 4.5:1. A gradient is
 * judged by its average colour; text on a picture (the page image header) and
 * chrome text whose colour IS a gradient are judged by eye, not here.
 */
async function lowContrast(page: Page) {
  return page.evaluate(() => {
    const parse = (c: string) => { const m = /rgba?\(([^)]+)\)/.exec(c || ''); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]; };
    const blend = (t: number[], u: number[]) => [t[0] * t[3] + u[0] * (1 - t[3]), t[1] * t[3] + u[1] * (1 - t[3]), t[2] * t[3] + u[2] * (1 - t[3]), 1];
    const lum = (c: number[]) => { const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
    const ratio = (a: number[], b: number[]) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    const avg = (cols: number[][]) => cols.reduce((a, c) => [a[0] + c[0] / cols.length, a[1] + c[1] / cols.length, a[2] + c[2] / cols.length, a[3] + c[3] / cols.length], [0, 0, 0, 0]);
    // A gradient's average colour, each stretch weighted by how much of the box it covers.
    const gradientAverage = (img: string) => {
      const stops = [...img.matchAll(/(rgba?\([^)]+\))\s*(?:([\d.]+)%)?/g)].map((m) => ({ c: parse(m[1]) as number[], p: m[2] === undefined ? NaN : Number(m[2]) }));
      if (stops.length === 1) return stops[0].c;
      stops.forEach((s, i) => { if (Number.isNaN(s.p)) s.p = (i / (stops.length - 1)) * 100; });
      const sum = [0, 0, 0, 0];
      const add = (c: number[], w: number) => { for (let k = 0; k < 4; k += 1) sum[k] += c[k] * w; };
      add(stops[0].c, stops[0].p);
      for (let i = 0; i < stops.length - 1; i += 1) {
        const w = Math.max(0, stops[i + 1].p - stops[i].p);
        add(stops[i].c, w / 2);
        add(stops[i + 1].c, w / 2);
      }
      add(stops[stops.length - 1].c, Math.max(0, 100 - stops[stops.length - 1].p));
      return sum.map((v) => v / 100);
    };
    const clipsText = (cs: CSSStyleDeclaration) => /text/.test(cs.backgroundClip || '') || /text/.test((cs as any).webkitBackgroundClip || '');
    const layersFor = (el: Element) => {
      const layers: number[][] = [];
      for (let e: Element | null = el; e; e = e.parentElement) {
        const cs = getComputedStyle(e);
        if (e === el && clipsText(cs)) continue;
        const img = cs.backgroundImage;
        if (img && img.includes('url(')) return null;
        const cols = img && img !== 'none' ? [...img.matchAll(/rgba?\([^)]+\)/g)].map((m) => parse(m[0]) as number[]) : [];
        const bc = parse(cs.backgroundColor);
        // several gradients: the first one listed is painted on top
        if (cols.length) for (const g of img.match(/(?:repeating-)?(?:linear|radial|conic)-gradient\((?:[^()]|\([^()]*\))*\)/g) || [img]) layers.push(gradientAverage(g));
        if (bc && bc[3] > 0) layers.push(bc);
        if ((bc && bc[3] >= 1) || layers.some((l) => l[3] >= 0.999)) return layers;
      }
      layers.push([4, 13, 24, 1]);
      return layers;
    };
    const out: string[] = [];
    const seen = new Set<Element>();
    for (const root of Array.from(document.querySelectorAll('main'))) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const t = (n.nodeValue || '').trim();
        const el = n.parentElement;
        if (t.length < 2 || !/[A-Za-z0-9]/.test(t) || !el || seen.has(el)) continue;
        seen.add(el);
        if (el.closest('.cmd-sd-header, [aria-hidden="true"], [hidden], :disabled, [aria-disabled="true"]')) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) continue;
        let op = 1;
        for (let e: Element | null = el; e; e = e.parentElement) op *= Number(getComputedStyle(e).opacity);
        if (op < 0.98) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden') continue;
        const layers = layersFor(el);
        if (!layers) continue;
        const bg = layers.reverse().reduce((under, l) => blend(l, under), [0, 0, 0, 1]);
        const fgRaw = clipsText(cs) ? avg([...cs.backgroundImage.matchAll(/rgba?\([^)]+\)/g)].map((m) => parse(m[0]) as number[])) : parse(cs.color);
        if (!fgRaw) continue;
        const value = ratio(blend(fgRaw, bg), bg);
        if (value < 4.5) out.push(`${t.slice(0, 40)} (${value.toFixed(2)}:1)`);
      }
    }
    return out;
  });
}

for (const route of PAGES) {
  test(`${route} has one main region, named controls and text contrast of 4.5:1 or more`, async ({ page, baseURL }) => {
    await fixture(page, baseURL);
    await page.setViewportSize({ width: 1280, height: 900 });
    await visit(page, route);
    await page.waitForTimeout(800);
    await expect(page.locator('main')).toHaveCount(1);
    expect(await unnamedControls(page)).toEqual([]);
    expect(await lowContrast(page)).toEqual([]);
    if (route === '/commander/settings') {
      // every tab's panel, not only the one open on arrival
      const tabs = page.getByRole('tab');
      for (let i = 0; i < await tabs.count(); i += 1) {
        await tabs.nth(i).click();
        await page.waitForTimeout(300);
        const label = await tabs.nth(i).innerText();
        expect(await unnamedControls(page), label).toEqual([]);
        expect(await lowContrast(page), label).toEqual([]);
      }
    }
  });

  test(`${route} turns Spanish in a real browser and leaves no known phrase in English`, async ({ page, baseURL }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e)));
    await fixture(page, baseURL, 'es');
    await visit(page, route);
    await expect(page.locator('html')).toHaveAttribute('lang', 'es', { timeout: 15000 });
    await page.waitForTimeout(1000);
    const english = await page.evaluate((keys) => {
      const known = new Set(keys);
      const left: string[] = [];
      for (const root of Array.from(document.querySelectorAll('main'))) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const el = n.parentElement;
          if (!el || el.closest('[data-no-translate], script, style, code, pre, textarea, option')) continue;
          const core = (n.nodeValue || '').replace(/\s+/g, ' ').replace(/^[\s\-•·:*.,!?()[\]/|+#>"']+|[\s\-•·:*.,!?()[\]/|+#<"'…]+$/g, '');
          if (core.includes(' ') && known.has(core)) left.push(core);
        }
      }
      return left;
    }, Object.keys(DICT));
    expect(english).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test('Settings tabs: one Tab stop, arrow keys, Home and End open tabs, focus is visible', async ({ page, baseURL }) => {
  await fixture(page, baseURL);
  await page.setViewportSize({ width: 1280, height: 900 });
  await visit(page, '/commander/settings');
  const tabs = page.getByRole('tab');
  await expect(tabs.first()).toBeVisible();
  const count = await tabs.count();
  expect(count).toBeGreaterThan(3);
  await expect(page.locator('[role="tab"][tabindex="0"]')).toHaveCount(1);
  await expect(page.locator('[role="tab"][tabindex="-1"]')).toHaveCount(count - 1);

  await page.getByRole('tab', { selected: true }).focus();
  expect(await focusIsVisible(page)).toBe(true);
  await page.keyboard.press('ArrowDown');
  const second = tabs.nth(1);
  await expect(second).toHaveAttribute('aria-selected', 'true');
  await expect(second).toBeFocused();
  const panelId = await second.getAttribute('aria-controls');
  await expect(page.locator(`#${panelId}`)).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.nth(2)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('End');
  await expect(tabs.nth(count - 1)).toHaveAttribute('aria-selected', 'true');
  await expect(tabs.nth(count - 1)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowUp');
  await expect(tabs.nth(count - 1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Home');
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  // Tab leaves the row instead of walking every tab.
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.getAttribute('role'))).not.toBe('tab');
});

test('Settings switches are named switches with a visible focus ring and flip from the keyboard', async ({ page, baseURL, browserName }) => {
  const room = await fixture(page, baseURL);
  await page.setViewportSize({ width: 1280, height: 900 });
  await visit(page, '/commander/settings#alerts');
  const sw = page.locator('#settings-panel-alerts').getByRole('switch').first();
  await expect(sw).toBeVisible();
  expect((await sw.getAttribute('aria-label'))?.trim()).toBeTruthy();
  const before = await sw.getAttribute('aria-checked');
  // macOS WebKit uses Option-Tab to include buttons in keyboard navigation.
  // https://support.apple.com/guide/safari/keyboard-shortcuts-and-gestures-cpsh003/mac
  const optionTab = browserName === 'webkit' && process.platform === 'darwin';
  await sw.focus();
  await page.keyboard.press(optionTab ? 'Alt+Shift+Tab' : 'Shift+Tab');
  await page.keyboard.press(optionTab ? 'Alt+Tab' : 'Tab');
  await expect(sw).toBeFocused();
  expect(await focusIsVisible(page)).toBe(true);
  await page.keyboard.press('Space');
  await expect(sw).not.toHaveAttribute('aria-checked', String(before));
  await expect.poll(() => room.puts.length).toBeGreaterThan(0);
});

test('Exports options sheet: keyboard opens it, Tab stays inside, Escape closes and focus returns', async ({ page, baseURL }) => {
  await fixture(page, baseURL);
  await page.setViewportSize({ width: 1280, height: 900 });
  await visit(page, '/commander/exports');
  const tile = page.locator('[data-tour="exp-create"] button').first();
  await tile.focus();
  expect(await focusIsVisible(page)).toBe(true);
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect.poll(() => activeInside(page, '[role="dialog"]')).toBe(true);
  for (let i = 0; i < 14; i += 1) {
    await page.keyboard.press('Tab');
    expect(await activeInside(page, '[role="dialog"]')).toBe(true);
  }
  for (let i = 0; i < 4; i += 1) {
    await page.keyboard.press('Shift+Tab');
    expect(await activeInside(page, '[role="dialog"]')).toBe(true);
  }
  expect(await focusIsVisible(page)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(tile).toBeFocused();
});

test('Reputation review dialog: focus trap, keyboard star rating, Escape returns focus', async ({ page, baseURL }) => {
  await fixture(page, baseURL);
  await page.setViewportSize({ width: 1280, height: 900 });
  await visit(page, '/commander/reputation');
  const opener = page.getByRole('button', { name: 'New Review' }).first();
  await opener.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect.poll(() => activeInside(page, '[role="dialog"]')).toBe(true);

  const stars = dialog.getByRole('radiogroup', { name: 'Reliability' });
  await expect(stars).toBeVisible();
  await stars.getByRole('radio').first().focus();
  expect(await focusIsVisible(page)).toBe(true);
  await page.keyboard.press('ArrowRight');
  await expect(stars.getByRole('radio', { name: 'Reliability 1 Of 5' })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('ArrowRight');
  await expect(stars.getByRole('radio', { name: 'Reliability 2 Of 5' })).toHaveAttribute('aria-checked', 'true');
  await expect(stars.getByRole('radio', { name: 'Reliability 2 Of 5' })).toBeFocused();
  await page.keyboard.press('End');
  await expect(stars.getByRole('radio', { name: 'Reliability 5 Of 5' })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Home');
  await expect(stars.getByRole('radio', { name: 'Reliability 1 Of 5' })).toHaveAttribute('aria-checked', 'true');

  for (let i = 0; i < 25; i += 1) {
    await page.keyboard.press('Tab');
    expect(await activeInside(page, '[role="dialog"]')).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});

test('Downloads operating system choice is a keyboard group with pressed state', async ({ page, baseURL }) => {
  await fixture(page, baseURL);
  await page.setViewportSize({ width: 1280, height: 900 });
  await visit(page, '/commander/downloads');
  const group = page.getByRole('group', { name: 'Operating System' });
  await expect(group).toBeVisible();
  const buttons = group.getByRole('button');
  expect(await buttons.count()).toBeGreaterThan(1);
  await expect(group.locator('[aria-pressed="true"]')).toHaveCount(1);
  const otherName = (await group.locator('[aria-pressed="false"]').first().innerText()).trim();
  const other = group.getByRole('button', { name: otherName, exact: true });
  await other.focus();
  expect(await focusIsVisible(page)).toBe(true);
  await page.keyboard.press('Enter');
  await expect(other).toHaveAttribute('aria-pressed', 'true');
});

test('the contrast check catches low-contrast text (guards the guard)', async ({ page, baseURL }) => {
  await fixture(page, baseURL);
  await visit(page, '/commander/downloads');
  await page.evaluate(() => {
    const p = document.createElement('p');
    p.textContent = 'Faint Fixture Line';
    p.style.cssText = 'color:#4A6785;background:#0A1829';
    const q = document.createElement('p');
    q.textContent = 'Faint On Gradient';
    q.style.cssText = 'color:#F2F7FF;background-image:linear-gradient(180deg,#9DB2C8 0%,#B8C9DA 100%)';
    document.querySelector('main')?.append(p, q);
  });
  const low = await lowContrast(page);
  expect(low.some((l) => l.startsWith('Faint Fixture Line'))).toBe(true);
  expect(low.some((l) => l.startsWith('Faint On Gradient'))).toBe(true);
});
