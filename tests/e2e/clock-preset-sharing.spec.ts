import { test, expect, type BrowserContext } from '@playwright/test';
import { readFileSync } from 'node:fs';
// The fixture answers imports with the same parser the share route uses.
import { parseClockPresetImport } from '../../src/lib/commander/clockPresetSharing';

// Tournament Clocks: preset locking, Export then Import, Copy To Another Room
// and Last Used (2026-12-13). Server rules: tests/unit/clockPresetSharing.test.js.
test.use({ serviceWorkers: 'block', video: 'off' });

const VENUE = 990001;
const HOUR = 60 * 60 * 1000;

async function room(context: BrowserContext, baseURL: string | undefined, role: string) {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Synthetic fixtures require a local server.');
  const presets: any[] = [
    { id: 'p-friday', venue_id: VENUE, name: 'Friday Main', is_default: true, theme: { background: '#000000', text: '#FFFFFF', accent: '#1054AE' },
      display_options: { show_payouts: true, usage: { saves: 2, loads: 5, last_loaded_at: new Date(Date.now() - 3 * HOUR).toISOString() },
        layout: { version: 1, zones: { left: ['rebuys', 'total_entries'], center: ['next_level'], right: ['prize_pool'], bottom: [] } } } },
    { id: 'p-new', venue_id: VENUE, name: 'Sunday Fresh', is_default: false, theme: {}, display_options: {} },
  ];
  const writes: { path: string; method: string; body: any }[] = [];
  await context.routeWebSocket('**/*', socket => socket.close());
  await context.addInitScript(({ origin, role, venueId }) => {
    if (location.origin !== origin) return;
    const venue = { id: venueId, name: 'Share Test Room', timezone: 'America/Chicago' };
    localStorage.setItem('commander_staff', JSON.stringify({ id: 'share-fixture', role, venue_id: venue.id, venue_name: venue.name, auth_type: 'pin', pin_verified: true, sig: 'synthetic', session_ts: Date.now(), expires_at: new Date(Date.now() + 864e5).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify(venue));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venue.id, status: 'active', tier: 'enterprise' }));
  }, { origin, role, venueId: VENUE });
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,PUT,POST,OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (!url.pathname.startsWith('/api/')) return url.origin === origin ? route.continue() : route.fulfill({ headers, json: [] });
    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
    const body = req.method() === 'GET' ? null : req.postDataJSON();
    if (req.method() !== 'GET') writes.push({ path, method: req.method(), body });
    let data: unknown = {};
    let status = 200;
    if (path === '/clock-presets') {
      if (req.method() === 'PUT') {
        const preset = presets.find(p => p.id === url.searchParams.get('id'));
        if (typeof body.locked === 'boolean') {
          const options = { ...preset.display_options };
          if (body.locked) options.lock = { locked: true, by_role: role, at: new Date().toISOString() }; else delete options.lock;
          preset.display_options = options;
        }
        data = preset;
      } else data = presets;
    }
    if (path === '/clock-preset-share') {
      if (req.method() === 'GET') data = { rooms: [{ venue_id: 990002, name: 'North Room', role: 'manager' }] };
      else if (body.action === 'import') {
        const parsed = parseClockPresetImport(body.file, VENUE);
        if (!parsed.ok) { status = 400; data = null; return route.fulfill({ status, headers, json: { success: false, error: { message: parsed.error } } }); }
        const made = { id: 'p-imported', venue_id: VENUE, is_default: false, ...parsed.preset, name: `${parsed.preset.name} Imported`,
          display_options: { ...parsed.preset.display_options, usage: { saves: 1, loads: 0, last_saved_at: new Date().toISOString() } } };
        presets.push(made);
        status = 201;
        data = made;
      } else if (body.action === 'copy') { status = 201; data = { id: 'p-copy', venue_id: body.target_venue_id, name: 'Friday Main' }; }
    }
    if (path === '/clock-preset-usage') data = { presets: presets.length, loads: 5, tiles: [{ id: 'rebuys', label: 'Rebuys', presets: 1, loads: 5 }], preset_usage: [] };
    if (path === '/settings') data = { venue_profile: { id: VENUE, name: 'Share Test Room' } };
    return route.fulfill({ status, headers, json: { success: true, data } });
  });
  return { presets, writes };
}

async function openGallery(page: import('@playwright/test').Page) {
  await page.setViewportSize({ width: 1100, height: 1400 });
  await page.goto('/commander/displays?filter=clock&advanced=1');
  const gallery = page.getByRole('region', { name: 'Preset Gallery' });
  await gallery.getByRole('button', { name: /My Presets/ }).click();
  return gallery;
}

test('a manager locks a preset, the card shows it, and unlocks it again', async ({ page, context, baseURL }) => {
  const { presets, writes } = await room(context, baseURL, 'manager');
  const gallery = await openGallery(page);
  const card = gallery.getByRole('button', { name: 'Friday Main', exact: true });
  await card.click();
  await expect(card.getByText('Locked', { exact: true })).toHaveCount(0);
  await gallery.getByTestId('clock-preset-lock').click();
  await expect(page.getByText('Preset Locked.', { exact: true })).toBeVisible();
  expect(writes.at(-1)).toMatchObject({ path: '/clock-presets', method: 'PUT', body: { id: 'p-friday', locked: true } });
  await expect(card.getByText('Locked', { exact: true })).toBeVisible();
  // Owner and manager still edit a locked preset.
  await expect(gallery.getByRole('button', { name: 'Customize Preset' })).toBeVisible();
  await expect(gallery.getByTestId('clock-preset-lock')).toHaveText(/Unlock Preset/);
  await page.screenshot({ path: 'test-results/clock-preset-locked.png', fullPage: true });
  await gallery.getByTestId('clock-preset-lock').click();
  await expect(page.getByText('Preset Unlocked.', { exact: true })).toBeVisible();
  await expect(card.getByText('Locked', { exact: true })).toHaveCount(0);
  expect(presets[0].display_options.lock).toBeUndefined();
});

test('a floor supervisor can use a locked preset but not change, delete or unlock it', async ({ page, context, baseURL }) => {
  const { presets } = await room(context, baseURL, 'floor');
  presets[0].display_options.lock = { locked: true, by_role: 'manager', at: new Date().toISOString() };
  const gallery = await openGallery(page);
  await gallery.getByRole('button', { name: 'Friday Main', exact: true }).click();
  await expect(gallery.getByRole('button', { name: 'Friday Main', exact: true }).getByText('Locked', { exact: true })).toBeVisible();
  await expect(gallery.getByRole('button', { name: 'Customize Preset' })).toHaveCount(0);
  await expect(gallery.getByRole('button', { name: /Delete Preset/ })).toHaveCount(0);
  await expect(gallery.getByTestId('clock-preset-lock')).toHaveCount(0);
  await expect(gallery.getByRole('button', { name: /Duplicate/ })).toBeEnabled();
  await expect(gallery.getByTestId('clock-preset-export')).toBeEnabled();
  // An unlocked preset is unchanged for the same supervisor.
  await gallery.getByRole('button', { name: 'Sunday Fresh', exact: true }).click();
  await expect(gallery.getByRole('button', { name: 'Customize Preset' })).toBeVisible();
  await expect(gallery.getByRole('button', { name: /Delete Preset/ })).toBeVisible();
  await expect(page.getByTestId('clock-tile-usage')).toHaveCount(0);
});

test('Export then Import brings the same layout back as a new preset, and Last Used shows on every card', async ({ page, context, baseURL }) => {
  const { presets, writes } = await room(context, baseURL, 'owner');
  const gallery = await openGallery(page);
  const friday = gallery.getByRole('button', { name: 'Friday Main', exact: true });
  await expect(friday.getByTestId('clock-preset-last-used')).toHaveText('Last Used 3 Hr Ago');
  await expect(gallery.getByRole('button', { name: 'Sunday Fresh', exact: true }).getByTestId('clock-preset-last-used')).toHaveText('Last Used Never');
  await friday.click();
  const [download] = await Promise.all([page.waitForEvent('download'), gallery.getByTestId('clock-preset-export').click()]);
  expect(download.suggestedFilename()).toBe('friday-main.clock.json');
  const file = readFileSync((await download.path())!, 'utf8');
  const exported = JSON.parse(file);
  expect(exported).toMatchObject({ format: 'smarter-poker-clock-preset', version: 1, preset: { name: 'Friday Main' } });
  expect(exported.preset.display_options.usage).toBeUndefined();
  expect(exported.preset.display_options.layout).toEqual(presets[0].display_options.layout);

  await gallery.getByTestId('clock-preset-import-file').setInputFiles({ name: 'friday-main.clock.json', mimeType: 'application/json', buffer: Buffer.from(file) });
  await expect(page.getByText('Preset Imported.', { exact: true })).toBeVisible();
  expect(writes.find(w => w.path === '/clock-preset-share')?.body).toEqual({ action: 'import', file });
  const imported = gallery.getByRole('button', { name: 'Friday Main Imported', exact: true });
  await expect(imported).toBeVisible();
  await expect(imported.getByTestId('clock-preset-last-used')).toHaveText('Last Used Just Now');
  expect(presets.at(-1).display_options.layout).toEqual(presets[0].display_options.layout);

  // A file that is not a preset is refused with its reason.
  await gallery.getByTestId('clock-preset-import-file').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"format":"other"}') });
  await expect(page.getByText('This File Is Not A Clock Preset', { exact: true })).toBeVisible();

  // Copy To Another Room for a multi-room account, and the owner tile summary.
  await friday.click();
  await gallery.getByTestId('clock-preset-copy').click();
  await expect(page.getByText('Copied To North Room.', { exact: true })).toBeVisible();
  expect(writes.at(-1)?.body).toEqual({ action: 'copy', preset_id: 'p-friday', target_venue_id: 990002 });
  await page.getByTestId('clock-tile-usage').click();
  await expect(page.getByRole('region', { name: 'Tile Usage' })).toContainText('Rebuys');
  await page.screenshot({ path: 'test-results/clock-preset-sharing.png', fullPage: true });
});

test('a clock screen counts one load per preset, and a rehearsal preview counts none', async ({ page, context, baseURL }) => {
  const { writes } = await room(context, baseURL, 'floor');
  const loads = () => writes.filter(w => w.path === '/clock-preset-usage');
  const event = 'a0000000-0000-4000-8000-000000000001';
  await page.goto(`/commander/tournaments/${event}/clock-display?preset=p-friday&muted=1`);
  await expect.poll(() => loads().length).toBe(1);
  expect(loads()[0].body).toEqual({ preset_id: 'p-friday' });
  await page.waitForTimeout(1500);
  expect(loads()).toHaveLength(1);
  await page.goto(`/commander/tournaments/${event}/clock-display?preset=p-friday&preview=1&scene=level&muted=1`);
  await page.waitForTimeout(2000);
  expect(loads()).toHaveLength(1);
});
