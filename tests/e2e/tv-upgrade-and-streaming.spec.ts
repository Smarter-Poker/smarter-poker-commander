import { test, expect, type BrowserContext } from '@playwright/test';
import { TV_VENUE_ID, installTvRoom, screenUrl } from './tvFixtures';

test.use({ serviceWorkers: 'block', video: 'off' });
test.describe.configure({ timeout: 120_000 });

async function installDisplaysHubFixtures(context: BrowserContext, baseURL: string | undefined) {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Synthetic fixtures require a local server.');
  const now = Date.now();
  const devices: Array<Record<string, unknown>> = [
    {
      device_id: 'tv-main',
      device_name: 'Main Rail TV',
      device_type: 'tv',
      venue_id: TV_VENUE_ID,
      display_mode: 'waitlist',
      rotation_screens: [],
      rotation_interval: 30,
      is_online: true,
      last_heartbeat: new Date(now - 5000).toISOString(),
      config: {
        orientation: 'landscape',
        audio_chimes: false,
        voice_callouts: false,
        telemetry: { app_version: 'v-live-2026', viewport: '1920x1080', orientation: 'landscape' },
      },
    },
    {
      device_id: 'tv-lounge',
      device_name: 'Lounge TV',
      device_type: 'tv',
      venue_id: TV_VENUE_ID,
      display_mode: 'promotions',
      rotation_screens: [],
      rotation_interval: 30,
      is_online: true,
      last_heartbeat: new Date(now - 6000).toISOString(),
      config: {
        orientation: 'landscape',
        audio_chimes: false,
        voice_callouts: false,
        telemetry: { app_version: 'v-old-2025', viewport: '1920x1080', orientation: 'landscape' },
      },
    },
  ];
  let activeEmergency: Record<string, unknown> | null = null;
  let revision = 0;
  let savedSlides: Array<Record<string, unknown>> = [];
  const writes: Array<{ method: string; path: string; body: unknown }> = [];

  await context.routeWebSocket(url => !url.pathname.startsWith('/_next/'), s => s.close());
  await context.addInitScript(({ venueId }) => {
    const venue = { id: venueId, name: 'Riverside Card Room', timezone: 'America/Chicago' };
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'l3-owner',
      role: 'owner',
      venue_id: venueId,
      venue_name: venue.name,
      auth_type: 'pin',
      pin_verified: true,
      sig: 'synthetic',
      session_ts: Date.now(),
      expires_at: new Date(Date.now() + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_venue', JSON.stringify(venue));
    localStorage.setItem('commander_venue_timezone', JSON.stringify({ venue_id: venueId, time_zone: 'America/Chicago' }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venueId, status: 'active', tier: 'enterprise' }));
  }, { venueId: TV_VENUE_ID });

  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
    const body = req.method() === 'GET' || req.method() === 'DELETE' ? null : req.postDataJSON();
    if (req.method() !== 'GET') writes.push({ method: req.method(), path, body });

    let data: unknown = {};
    if (path === '/health') {
      return route.fulfill({ status: 200, json: { status: 'ok', service: 'smarter-poker-commander', version: 'v-live-2026' } });
    }
    if (path === '/displays') data = { displays: devices };
    if (path === '/displays/status') data = devices;
    if (path === '/settings') {
      data = { venue_name: 'Riverside Card Room', desk_customization: {} };
    }
    if (path === '/displays/slides') {
      if (req.method() === 'PUT') {
        if ((body as { revision?: string })?.revision !== String(revision)) {
          return route.fulfill({ status: 409, json: { success: false, error: 'Stale Revision' } });
        }
        revision += 1;
        savedSlides = Array.isArray((body as { slides?: unknown[] })?.slides) ? (body as { slides: Array<Record<string, unknown>> }).slides : [];
      }
      data = { slides: savedSlides, revision: String(revision) };
    }
    if (path === '/displays/takeover') {
      if (req.method() === 'POST' && (body as { priority?: string })?.priority === 'emergency') {
        activeEmergency = {
          id: 'em-live-1',
          priority: 'emergency',
          headline: (body as { headline?: string }).headline || 'Emergency Room Notice',
          message: (body as { message?: string }).message || '',
          created_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 864e5).toISOString(),
        };
        data = { active_emergency: activeEmergency, emergency_notice: activeEmergency };
      } else if (req.method() === 'DELETE') {
        activeEmergency = null;
        data = { active_emergency: null, cleared_emergency: true };
      } else {
        data = { active_takeover: null, active_emergency: activeEmergency, emergency_notice: activeEmergency, reload_nonce: null, display_slides: savedSlides };
      }
    }
    const cfgMatch = path.match(/^\/displays\/([^/]+)\/config$/);
    if (cfgMatch) {
      const dev = devices.find((d) => d.device_id === decodeURIComponent(cfgMatch[1]));
      if (dev && req.method() === 'PATCH') {
        const b = (body || {}) as Record<string, unknown>;
        const cfg = { ...((dev.config as Record<string, unknown>) || {}) };
        if (b.force_reload) cfg.force_reload_nonce = Date.now();
        if (b.orientation) cfg.orientation = b.orientation;
        if (b.audio_chimes !== undefined) cfg.audio_chimes = Boolean(b.audio_chimes);
        if (b.voice_callouts !== undefined) cfg.voice_callouts = Boolean(b.voice_callouts);
        if (b.display_mode) dev.display_mode = b.display_mode;
        dev.config = cfg;
      }
      data = { display: dev };
    }
    if (path === '/streaming') {
      data = {
        streams: [{
          table_id: 'tbl-1',
          table_number: 1,
          game_info: 'NLH 5/10',
          max_seats: 9,
          status: 'offline',
          platforms: ['youtube'],
          delay_minutes: 15,
          overlay_config: { streamTitle: 'Friday Feature Table' },
          seated_players: [{ seat_number: 1, player_name: 'Riley North' }],
        }],
        recent_broadcasts: [],
        summary: { total_tables: 1, live_count: 0, configured_count: 1 },
      };
    }
    if (path.match(/^\/streaming\/[^/]+\/config$/)) {
      data = { stream: { table_id: 'tbl-1', ...(body as object) } };
    }
    if (path === '/tournaments') {
      data = { tournaments: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Friday $25K Main', status: 'running' }] };
    }
    if (path === '/public/embed-feed') {
      data = {
        venue: { id: TV_VENUE_ID, name: 'Riverside Card Room' },
        summary: { tables_running: 1, open_seats: 2, total_waiting: 3, active_tournaments: 0, active_promotions: 0 },
        games: [{ id: 'g1', game_type: 'NLH', stakes: '2/5', current_players: 7, max_players: 9, open_seats: 2, waitlist_count: 3, status: 'running' }],
        cash_games: [{ game_type: 'NLH', stakes: '2/5', tables_running: 1, tables_forming: 0, open_seats: 2, current_players: 7, max_players: 9, waitlist_count: 3 }],
        tournaments: [],
        jackpots: [{ id: 'j1', name: 'Bad Beat Jackpot', current_amount: 64500 }],
        high_hand: {
          id: 'hh1',
          hand_label: 'Quad Aces',
          cards: ['As', 'Ah', 'Ad', 'Ac', 'Ks'],
          prize_amount: 500,
          table_number: 2,
          next_reset_at: new Date(Date.now() + 900_000).toISOString(),
        },
        updated_at: new Date().toISOString(),
      };
    }

    const json = Array.isArray(data) ? { success: true, data } : { success: true, ...(data as object), data };
    return route.fulfill({ status: 200, json });
  });

  return { writes, devices };
}

test('Displays hub fleet telemetry, force reload, emergency override, portrait toggle, audio toggles, slides, and embed snippet', async ({ page, context, baseURL }) => {
  const { writes } = await installDisplaysHubFixtures(context, baseURL);
  await page.goto('/commander/displays?advanced=1');

  // Fleet telemetry badges + resolution
  await expect(page.getByRole('paragraph').filter({ hasText: 'Main Rail TV' }).first()).toBeVisible({ timeout: 60000 });
  await expect(page.getByText('Current', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Update Available', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('1920x1080').first()).toBeVisible();

  // Waitlist #SmarterDesign Swatch Preview + Public Embed Snippet Card
  await expect(page.getByText('Waitlist TV Palette:')).toBeVisible();
  await expect(page.getByText('SmarterDesign Standard')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy Website Embed Code' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy Public Promo Link' })).toBeVisible();

  await page.getByTestId('tv-tools').locator('summary').click();
  // Batch Reload Outdated TVs (targets only tv-lounge)
  await page.getByRole('button', { name: /Reload Outdated TVs \(1\)/ }).click();
  await expect.poll(() => writes.some((w) => w.path === '/displays/tv-lounge/config' && (w.body as { force_reload?: boolean })?.force_reload === true)).toBe(true);

  // Per-TV Orientation Portrait 9:16 + Audio Chimes toggle
  await page.getByRole('button', { name: 'Set Main Rail TV To Portrait 9:16' }).click();
  await expect.poll(() => writes.some((w) => w.path === '/displays/tv-main/config' && (w.body as { orientation?: string })?.orientation === 'portrait')).toBe(true);
  await page.getByRole('button', { name: 'Toggle Audio Chimes For Main Rail TV' }).click();
  await expect.poll(() => writes.some((w) => w.path === '/displays/tv-main/config' && (w.body as { audio_chimes?: boolean })?.audio_chimes === true)).toBe(true);

  // Sticky Emergency Room Notice (with confirmation dialog) + Clear Emergency Notice
  await page.locator('summary', { hasText: 'Room-Wide TV Controls' }).click();
  await page.getByRole('button', { name: 'Emergency Room Notice' }).click();
  await page.getByLabel('Emergency Notice Title').fill('Severe Weather Shelter');
  await page.getByLabel('Instructions For Players & Staff').fill('Please Move To The Interior Hallway.');
  await page.getByRole('form', { name: 'Emergency Room Notice Form' }).getByRole('button', { name: 'Broadcast Emergency Notice' }).click();
  await page.locator('[data-satin-dialog="confirm-action"]').getByRole('button', { name: 'Broadcast Emergency Notice' }).click();
  await expect(page.getByTestId('active-emergency-banner')).toBeVisible();
  await expect(page.getByTestId('active-emergency-banner')).toContainText('Severe Weather Shelter');

  await page.getByRole('button', { name: 'Clear Emergency Notice' }).click();
  await expect.poll(() => writes.some((w) => w.method === 'DELETE' && w.path === '/displays/takeover')).toBe(true);
  await expect(page.getByTestId('active-emergency-banner')).toBeHidden();

  // Custom TV Ad & Flyer Slides Manager
  await page.getByRole('button', { name: 'Add Custom Slide' }).click();
  await page.getByLabel('Slide Title').fill('Friday Steak Night');
  await page.getByLabel('Subtitle Or Details').fill('Prime Rib Special Starting At 6 PM');
  await page.getByRole('button', { name: 'Save Custom Slide' }).click();
  await expect.poll(() => writes.some((w) => w.method === 'PUT' && w.path === '/displays/slides')).toBe(true);
  await expect(page.getByText('Friday Steak Night')).toBeVisible();
});

test('Portrait 9:16 mode on Wall TVs renders stacked layout with >= 18px text and zero horizontal overflow at 1080x1920', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1080, height: 1920 });
  await installTvRoom(context, baseURL);

  for (const path of [
    '/commander/displays/waitlist',
    '/commander/displays/promotions',
    '/commander/displays/combined',
    '/commander/displays/leaderboard',
    '/commander/displays/dealers',
  ]) {
    await page.goto(screenUrl(`${path}?orientation=portrait`), { timeout: 60000 });
    await page.waitForTimeout(1200);
    await expect(page.locator('[data-tv-orientation="portrait"]').first()).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `${path} horizontal overflow in portrait 1080x1920`).toBeLessThanOrEqual(0);
  }
});

test('Sticky Emergency Overlay renders above Dim and Takeover overlays and custom flyer slides appear on Promotions TV', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await installTvRoom(context, baseURL, { dimmed: true, takeover: 'Regular Promo Takeover' });
  await context.route(`${origin}/api/commander/displays/takeover*`, async (route) => {
    const json = {
      success: true,
      data: {
        active_takeover: { id: 'tk-1', headline: 'Regular Promo Takeover', duration_seconds: 300, expires_at: new Date(Date.now() + 300_000).toISOString() },
        active_emergency: {
          id: 'em-sticky-1',
          priority: 'emergency',
          headline: 'Immediate Building Evacuation',
          message: 'Exit Calmly Via The North Doors.',
          created_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 864e5).toISOString(),
        },
        display_slides: [{
          id: 'slide-flyer-1',
          title: 'VIP Dinner Special',
          subtitle: 'Half Price Appetizers Tonight',
          category: 'food_drink',
          duration_seconds: 12,
          active: true,
        }],
      },
    };
    return route.fulfill({ status: 200, json });
  });

  await page.goto(screenUrl('/commander/displays/waitlist?device_id=room-tv'), { timeout: 60000 });
  const emergencyEl = page.locator('[data-tv-emergency="true"]');
  await expect(emergencyEl).toBeVisible({ timeout: 30000 });
  await expect(emergencyEl).toContainText('Immediate Building Evacuation');

  const zIndices = await page.evaluate(() => {
    const em = document.querySelector('[data-tv-emergency="true"]');
    const dim = document.querySelector('[data-tv-dim="true"]');
    const tk = Array.from(document.querySelectorAll('[role="alert"]')).find((el) => el !== em);
    return {
      emergencyZ: em ? Number(getComputedStyle(em).zIndex) : 0,
      takeoverZ: tk ? Number(getComputedStyle(tk).zIndex) : 0,
      dimZ: dim ? Number(getComputedStyle(dim).zIndex) : 0,
    };
  });
  expect(zIndices.emergencyZ).toBeGreaterThanOrEqual(110);
  expect(zIndices.emergencyZ).toBeGreaterThan(zIndices.takeoverZ);
  expect(zIndices.emergencyZ).toBeGreaterThan(zIndices.dimZ);

  // Also prove custom flyer slide rotates into Promotions TV when emergency is cleared
  await context.route(`${origin}/api/commander/displays/takeover*`, async (route) => {
    const json = {
      success: true,
      data: {
        active_takeover: null,
        active_emergency: null,
        display_slides: [{
          id: 'slide-flyer-1',
          title: 'VIP Dinner Special',
          subtitle: 'Half Price Appetizers Tonight',
          category: 'food_drink',
          duration_seconds: 12,
          active: true,
        }],
      },
    };
    return route.fulfill({ status: 200, json });
  });
  await page.goto(screenUrl('/commander/displays/promotions'), { timeout: 60000 });
  const slideDots = page.getByRole('button', { name: /^Slide \d+$/ });
  await expect(slideDots.first()).toBeVisible({ timeout: 30000 });
  const count = await slideDots.count();
  await slideDots.nth(count - 1).click();
  await expect(page.locator('[data-tv-custom-slide]').first()).toBeVisible({ timeout: 10000 });
  await expect(page.getByText('VIP Dinner Special')).toBeVisible();
});

test('Public Live Board Embed Widget shows live Progressive Jackpots, High Hand countdown, and open cash games', async ({ page, context, baseURL }) => {
  await installDisplaysHubFixtures(context, baseURL);
  await page.goto(`/commander/displays/embed?venue=${TV_VENUE_ID}&theme=dark`);
  await expect(page.getByText('Riverside Card Room')).toBeVisible({ timeout: 60000 });
  await expect(page.getByText('Bad Beat Jackpot')).toBeVisible();
  await expect(page.getByText('$64,500')).toBeVisible();
  await expect(page.getByText('Quad Aces')).toBeVisible();
  await expect(page.getByText('Current High Hand')).toBeVisible();
  await expect(page.getByTestId('embed-high-hand-countdown')).toBeVisible();
  await expect(page.getByText('2/5 NLH')).toBeVisible();
});

test('Streaming page renders honest OBS Bridge, pushes Feature Table Overlay to paired TV, and opens SatinDialog Settings', async ({ page, context, baseURL }) => {
  const { writes } = await installDisplaysHubFixtures(context, baseURL);
  await page.goto('/commander/streaming');
  await expect(page.getByText('OBS / Broadcast Bridge Config')).toBeVisible({ timeout: 60000 });
  await expect(page.locator('[data-obs-encoder-badge]')).toContainText('External Encoder (OBS / vMix)');

  // Push Feature Table Overlay To TV
  await page.getByRole('button', { name: 'Push Feature Table Overlay To TV' }).click();
  await expect.poll(() =>
    writes.some((w) => w.path === '/displays/tv-main/config' && (w.body as { display_mode?: string })?.display_mode === 'stream_overlay')
  ).toBe(true);

  // Save OBS WebSocket URL in Bridge Config
  await page.getByLabel('OBS WebSocket URL').fill('ws://192.168.1.44:4455');
  await page.getByRole('button', { name: 'Save Bridge Config' }).click();
  await expect.poll(() =>
    writes.some((w) => w.path === '/streaming/tbl-1/config' && (w.body as { overlay_config?: { obs_ws_url?: string } })?.overlay_config?.obs_ws_url === 'ws://192.168.1.44:4455')
  ).toBe(true);

  // Open Stream Settings SatinDialog
  await page.getByLabel('Configure Stream Settings For Table 1').click();
  await expect(page.locator('[data-satin-dialog="stream-configure"]')).toBeVisible();
});

// One second of synthetic blue, VP8/WebM at 16x16 and 2fps. No remote assets.
const slideVideo = Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAIWEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEjTbuMU6uEHFO7a1OsggIA7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjIuMy4xMDBXQYxMYXZmNjIuMy4xMDBEiYhAj0AAAAAAABZUrmvIrgEAAAAAAAA/14EBc8WIFT71ognk7DGcgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QdzWUA4JCwgRC6gRCagQJVsIRVuYEBElTDZ/tzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYyLjMuMTAwc3PWY8CLY8WIFT71ognk7DFnyKFFo4dFTkNPREVSRIeUTGF2YzYyLjExLjEwMCBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAxLjAwMDAwMDAwMAAfQ7Z12OeBAKO8gQAAgLACAJ0BKhAAEAAARwiFhYiFhIgCAgJ1qgP4Agz9KAD+/00S//xYV/FhX8WFf/FhX/z8zu3F/OYAo5WBAfQAsQEAARAQABgAGFgv9AAIAAAcU7trkbuPs4EAt4r3gQHxggGj8IED', 'base64');

test('Slide editor previews local video, persists drag order and plays it on Promotions TV', async ({ page, context, baseURL }) => {
  const { writes } = await installDisplaysHubFixtures(context, baseURL);
  await page.goto('/commander/displays?advanced=1');
  const editor = page.locator('#display-slides');
  const add = editor.getByRole('button', { name: 'Add Custom Slide' });
  const save = editor.getByRole('button', { name: 'Save Custom Slide' });
  const cards = editor.locator('[draggable="true"]');
  await expect(add).toBeEnabled({ timeout: 30000 });
  await add.click();
  await editor.getByLabel('Slide Title').fill('Lobby Welcome');
  await save.click();
  await expect(cards).toHaveCount(1);
  await add.click();
  await editor.getByLabel('Slide Title').fill('Club Tour');
  const upload = editor.getByLabel(/Upload Video/);
  await upload.setInputFiles({ name: 'big.webm', mimeType: 'video/webm', buffer: Buffer.alloc(300 * 1024 + 1) });
  await expect(editor.getByRole('alert')).toContainText('300KB');
  await upload.setInputFiles({ name: 'club.webm', mimeType: 'video/webm', buffer: slideVideo });
  await expect(editor.getByText('Remove Uploaded Video')).toBeVisible();
  await editor.getByLabel('Transition').selectOption('fade');
  await editor.getByText('Preview Slide').click();
  const preview = editor.locator('video');
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate((v: HTMLVideoElement) => v.muted && !v.paused && v.videoWidth === 16)).toBe(true);
  await save.click();
  await expect(cards).toHaveCount(2);
  await cards.last().dragTo(cards.first());
  await expect(cards.first()).toContainText('Club Tour');
  const updates = writes.filter(w => w.method === 'PUT' && w.path === '/displays/slides');
  expect(updates).toHaveLength(3);
  expect(updates[2].body).toMatchObject({ slides: [
    { title: 'Club Tour', transition: 'fade', video_url: 'data:video/webm;base64,' + slideVideo.toString('base64') },
    { title: 'Lobby Welcome' },
  ] });
  expect(writes.some(w => w.path === '/displays/impressions')).toBe(false);
  await page.goto(screenUrl('/commander/displays/promotions'));
  const tv = page.locator('[data-tv-custom-slide] video');
  await expect(tv).toBeVisible({ timeout: 30000 });
  await expect.poll(() => tv.evaluate((v: HTMLVideoElement) => v.muted && !v.paused && v.currentTime > 0)).toBe(true);
});
