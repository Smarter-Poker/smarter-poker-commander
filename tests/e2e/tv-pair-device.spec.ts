import { test, expect, type BrowserContext } from '@playwright/test';

test.use({ video: 'off' });
// Each explicit context uses the mocked backend; a service worker can bypass
// context.route and send these synthetic sessions to the real API.

const VENUE = { id: 101, name: 'Test Poker Club', city: 'Austin', state: 'TX' };

/**
 * Shared stateful in-memory pairing & display backend across BOTH browser
 * contexts (unauthenticated TV browser + authenticated Staff Console) so the
 * test exercises the exact live wire protocol without external dependencies.
 */
function createPairBackend() {
  const pending = new Map<string, {
    code: string;
    formatted_code: string;
    poll_secret: string;
    tv_brand: string;
    screen_resolution: string;
    orientation: string;
    claimed: boolean;
    handoff: Record<string, unknown> | null;
  }>();
  const invites = new Map<string, { device_id: string; venue_id: number; device_name: string }>();
  const devices: Array<Record<string, unknown>> = [];
  const heartbeats: Array<{ headers: Record<string, string>; body: Record<string, unknown> }> = [];
  const announces: Array<Record<string, unknown>> = [];
  const configPatches: Array<{ deviceId: string; body: Record<string, unknown> }> = [];
  const claims: Array<Record<string, unknown>> = [];
  const takeoverPosts: Array<Record<string, unknown>> = [];
  const slides: Array<Record<string, unknown>> = [];
  const impressionsBySlide: Record<string, number> = {};
  let tvAutomation: Record<string, unknown> = {
    auto_dim_when_room_closed: false,
    auto_high_hand_takeover: false,
    high_hand_takeover_zone: '',
  };

  async function installOn(context: BrowserContext, origin: string) {
    await context.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();

      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      const method = req.method();
      const body = method === 'GET' ? {} : (req.postDataJSON() || {});
      const headers = req.headers();

      if (path === '/health') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'ok', service: 'smarter-poker-commander', version: 'testsha1' }),
        });
      }

      if (path === '/displays/pair') {
        if (method === 'GET') {
          if (url.searchParams.has('code') || url.searchParams.has('device_id')) {
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({ success: true, data: { paired: false } }),
            });
          }
          const discovered = Array.from(pending.values())
            .filter((p) => !p.claimed)
            .map((p) => ({
              code: p.code,
              formatted_code: p.formatted_code,
              tv_brand: p.tv_brand,
              screen_resolution: p.screen_resolution,
              orientation: p.orientation,
              match_reason: 'same_network',
              last_seen_seconds_ago: 0,
              expires_at: new Date(Date.now() + 900_000).toISOString(),
            }));
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ success: true, data: { discovered, scanned_at: new Date().toISOString() } }),
          });
        }
        if (method === 'POST') {
          if (body.action === 'announce') {
            announces.push(body);
            const code = typeof body.preferred_code === 'string' && body.preferred_code.trim()
              ? body.preferred_code.trim().toUpperCase()
              : 'K7M4P2';
            const pollSecret = 'e2e-poll-secret-0123456789abcdef';
            const entry = {
              code,
              formatted_code: `${code.slice(0, 3)}-${code.slice(3)}`,
              poll_secret: pollSecret,
              tv_brand: body.tv_label || 'Smart TV Browser',
              screen_resolution: body.screen_resolution || '1920x1080',
              orientation: body.orientation || 'landscape',
              claimed: false,
              handoff: null,
            };
            pending.set(code, entry);
            return route.fulfill({
              status: 201,
              contentType: 'application/json',
              body: JSON.stringify({
                success: true,
                data: {
                  code: entry.code,
                  formatted_code: entry.formatted_code,
                  poll_secret: entry.poll_secret,
                  tv_brand: entry.tv_brand,
                  expires_at: new Date(Date.now() + 900_000).toISOString(),
                },
              }),
            });
          }
          if (body.action === 'poll') {
            const entry = pending.get(String(body.code || '').toUpperCase());
            if (!entry || entry.poll_secret !== body.poll_secret) {
              return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ success: false, error: 'Expired' }) });
            }
            if (entry.claimed && entry.handoff) {
              const out = entry.handoff;
              pending.delete(entry.code);
              return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: out }) });
            }
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({ success: true, data: { status: 'waiting', code: entry.code, formatted_code: entry.formatted_code } }),
            });
          }
          if (body.action === 'claim') {
            claims.push(body);
            const code = String(body.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
            const entry = pending.get(code);
            if (!entry) {
              return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ success: false, error: 'Not Found' }) });
            }
            const deviceId = 'tv-101-e2e1';
            const display = {
              device_id: deviceId,
              device_name: body.device_name || 'Main Wall TV',
              device_type: body.device_type || 'tv',
              display_mode: body.display_mode || 'waitlist',
              rotation_screens: body.rotation_screens || ['waitlist'],
              rotation_interval: 30,
              is_online: true,
              last_heartbeat: new Date().toISOString(),
              venue_id: VENUE.id,
              config: { telemetry: { viewport: entry.screen_resolution } },
            };
            devices.push(display);
            const redirectUrl = `/commander/displays/waitlist?device_id=${deviceId}&venue_id=${VENUE.id}`;
            entry.claimed = true;
            entry.handoff = {
              status: 'paired',
              device_credential: 'e2e-signed-tv-credential-token',
              device_id: deviceId,
              venue_id: VENUE.id,
              venue_name: VENUE.name,
              device_name: display.device_name,
              display_mode: display.display_mode,
              expires_at: new Date(Date.now() + 86400_000).toISOString(),
              redirect_url: redirectUrl,
            };
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({ success: true, data: { paired: true, code, formatted_code: entry.formatted_code, display, redirect_url: redirectUrl } }),
            });
          }
          if (body.action === 'create_invite') {
            const token = 'inv-e2e-token-123456';
            const deviceId = body.device_id || 'tv-101-cast1';
            const display = {
              device_id: deviceId,
              device_name: body.device_name || 'Cast TV',
              device_type: 'tv',
              display_mode: body.display_mode || 'rotation',
              rotation_screens: ['waitlist', 'promotions'],
              rotation_interval: 30,
              is_online: false,
              last_heartbeat: null,
              venue_id: VENUE.id,
              config: {},
            };
            if (!devices.some((d) => d.device_id === deviceId)) devices.push(display);
            invites.set(token, { device_id: deviceId, venue_id: VENUE.id, device_name: display.device_name });
            return route.fulfill({
              status: 201,
              contentType: 'application/json',
              body: JSON.stringify({
                success: true,
                data: {
                  display,
                  invite_token: token,
                  invite_path: `/commander/displays/pair?invite=${token}`,
                  expires_at: new Date(Date.now() + 900_000).toISOString(),
                },
              }),
            });
          }
        }
      }

      if (path === '/displays/heartbeat' && method === 'POST') {
        heartbeats.push({ headers, body });
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, timestamp: new Date().toISOString() }) });
      }
      if (path === '/displays') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { displays: devices } }) });
      }
      if (path === '/displays/status') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: devices }) });
      }
      if (path === '/displays/takeover') {
        if (method === 'POST') {
          takeoverPosts.push(body);
          if (body.action === 'set_tv_automation') {
            tvAutomation = {
              auto_dim_when_room_closed: Boolean(body.auto_dim_when_room_closed),
              auto_high_hand_takeover: Boolean(body.auto_high_hand_takeover),
              high_hand_takeover_zone: String(body.high_hand_takeover_zone || ''),
            };
          }
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                active_takeover: body.action === 'trigger'
                  ? { id: 'tk-e2e', kind: body.kind, headline: body.headline, target_zone: body.target_zone || null, expires_at: new Date(Date.now() + 20_000).toISOString() }
                  : null,
                reload_nonce: String(Date.now()),
                tv_automation: tvAutomation,
                devices: [],
              },
            }),
          });
        }
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { active_takeover: null, active_emergency: null, display_slides: slides, tv_automation: tvAutomation } }) });
      }
      if (path === '/displays/slides') {
        const total = Object.values(impressionsBySlide).reduce((s, n) => s + Number(n || 0), 0);
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: { slides, active_slides: slides, impressions_by_slide: impressionsBySlide, total_impressions: total },
          }),
        });
      }
      const cfgMatch = path.match(/^\/displays\/([^/]+)\/config$/);
      if (cfgMatch) {
        const targetId = decodeURIComponent(cfgMatch[1]);
        const dev = devices.find((d) => d.device_id === targetId);
        if (method === 'PATCH' && dev) {
          configPatches.push({ deviceId: targetId, body });
          const nextCfg = { ...((dev.config as Record<string, unknown>) || {}) };
          if (body.text_scale !== undefined) nextCfg.text_scale = body.text_scale;
          if (body.rotation_deg !== undefined) nextCfg.rotation_deg = body.rotation_deg;
          if (body.overscan_pct !== undefined) nextCfg.overscan_pct = body.overscan_pct;
          if (body.zone !== undefined) nextCfg.zone = body.zone || undefined;
          if (body.is_canary !== undefined) nextCfg.is_canary = Boolean(body.is_canary);
          if (body.sync_playlist !== undefined) nextCfg.sync_playlist = Boolean(body.sync_playlist);
          if (body.playlist_offset !== undefined) nextCfg.playlist_offset = Number(body.playlist_offset);
          if (body.dim_mode !== undefined) nextCfg.dim_mode = String(body.dim_mode);
          if (body.action === 'calibration_grid') nextCfg.calibration_until = Date.now() + 20_000;
          if (body.action === 'test_audio') nextCfg.audio_test_nonce = Date.now();
          if (body.action === 'hard_repair') nextCfg.hard_repair_nonce = Date.now();
          if (body.action === 'unpair_stick' || body.unpair_stick === true) {
            dev.is_online = false;
            delete nextCfg.pairing_id;
          }
          dev.config = nextCfg;
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ success: true, data: { display: dev, ...(body.action === 'unpair_stick' ? { unpaired: true } : {}) } }),
          });
        }
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { display: dev || null } }) });
      }

      // Default clean empty responses for waitlist/tables/settings/tournaments/promotions/announcements
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { tables: [], tournaments: [], promotions: [], high_hands: [], displays: devices } }),
      });
    });
  }

  return { installOn, heartbeats, devices, announces, configPatches, claims, takeoverPosts, slides, impressionsBySlide };
}

test('Pair TV Device discovers a live waiting TV, pairs it, and auto-launches with x-device-credential (zero staff login on TV)', async ({ browser, baseURL }) => {
  const origin = new URL(baseURL || 'http://127.0.0.1:3001').origin;
  const backend = createPairBackend();

  // Context 1: Unauthenticated Wall TV browser (NO staff session in localStorage!)
  const tvContext = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 720 } });
  await backend.installOn(tvContext, origin);
  const tvPage = await tvContext.newPage();

  // Context 2: Authenticated Staff Console
  const staffContext = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 800 } });
  await staffContext.addInitScript((venue) => {
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'owner-e2e',
      role: 'owner',
      venue_id: venue.id,
      venue_name: venue.name,
      auth_type: 'pin',
      pin_verified: true,
      sig: 'synthetic',
      session_ts: Date.now(),
      expires_at: new Date(Date.now() + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_venue', JSON.stringify(venue));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venue.id, status: 'active', tier: 'enterprise' }));
  }, VENUE);
  await backend.installOn(staffContext, origin);
  const staffPage = await staffContext.newPage();

  // Step 1: Open TV Pairing Receiver on the unauthenticated TV
  await tvPage.goto(`${origin}/commander/displays/pair?venue=${VENUE.id}`);
  await expect(tvPage.getByTestId('tv-pair-code')).toHaveText('K7M-4P2', { timeout: 60000 });
  await expect(tvPage.getByTestId('tv-pair-status-badge')).toContainText('Discoverable');
  // TV receiver must never render the World Hub global header
  await expect(tvPage.locator('.sp-global-header, [data-testid="global-header"]')).toHaveCount(0);

  // Step 2: Staff opens /commander/displays, clicks "Pair TV Device", sees live discovered TV!
  await staffPage.goto(`${origin}/commander/displays?advanced=1`);
  await staffPage.getByRole('button', { name: /Pair TV Device/i }).click();
  await expect(staffPage.getByTestId('tv-pair-panel')).toBeVisible({ timeout: 30000 });
  await expect(staffPage.getByTestId('discovered-tv-card')).toContainText('K7M-4P2', { timeout: 15000 });

  await staffPage.getByLabel('TV / Display Name').fill('Main Wall TV');
  await staffPage.getByLabel('Assigned Display Mode').selectOption('waitlist');
  await staffPage.getByTestId('connect-discovered-tv-btn').click();

  await expect(staffPage.getByTestId('tv-pair-success-banner')).toContainText('Main Wall TV Connected', { timeout: 15000 });

  // Step 3: TV automatically receives credential and navigates to live waitlist screen!
  await expect(tvPage).toHaveURL(/\/commander\/displays\/waitlist\?device_id=tv-101-e2e1&venue_id=101/, { timeout: 15000 });

  // Step 4: Verify TV stored its signed credential and sends x-device-credential on heartbeat (no staff session!)
  const storedCred = await tvPage.evaluate(() => JSON.parse(localStorage.getItem('commander_tv_credential_v1') || '{}'));
  expect(storedCred?.byId?.['tv-101-e2e1']?.token).toBe('e2e-signed-tv-credential-token');

  await expect.poll(() => backend.heartbeats.length, { timeout: 15000 }).toBeGreaterThan(0);
  expect(backend.heartbeats[0].headers['x-device-credential']).toBe('e2e-signed-tv-credential-token');
  expect(backend.heartbeats[0].headers['x-staff-session']).toBeUndefined();

  await tvContext.close();
  await staffContext.close();
});

test('One-Time QR gives an authenticated invite link, and no casting option is offered for Fire Sticks', async ({ browser, baseURL }) => {
  const origin = new URL(baseURL || 'http://127.0.0.1:3001').origin;
  const backend = createPairBackend();

  const staffContext = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 800 } });
  await staffContext.addInitScript((venue) => {
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'owner-e2e',
      role: 'owner',
      venue_id: venue.id,
      venue_name: venue.name,
      auth_type: 'pin',
      pin_verified: true,
      sig: 'synthetic',
      session_ts: Date.now(),
      expires_at: new Date(Date.now() + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_venue', JSON.stringify(venue));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venue.id, status: 'active', tier: 'enterprise' }));
  }, VENUE);
  await backend.installOn(staffContext, origin);

  const page = await staffContext.newPage();
  await page.goto(`${origin}/commander/displays?advanced=1`);
  await page.getByRole('button', { name: /Pair TV Device/i }).click();
  await expect(page.getByTestId('tv-pair-panel')).not.toContainText(/cast|chromecast|google tv/i);
  await page.getByRole('tab', { name: 'One-Time QR' }).click();
  await page.getByTestId('tv-generate-qr-btn').click();
  await expect(page.getByTestId('tv-invite-qr-card')).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('tv-pair-panel')).not.toContainText(/cast|chromecast|google tv/i);

  await staffContext.close();
});

for (const source of ['tv_pair', 'tv_short', 'old_migrated']) {
test(source === 'tv_pair' ? 'revoked TV credential clears itself and returns the wall TV to /commander/displays/pair ready to reconnect' : source === 'tv_short' ? 'revoked renewed legacy TV credential returns to its zero-typing pairing flow' : 'revoked previously migrated legacy TV credential retains its zero-typing pairing flow', async ({ browser, baseURL }) => {
  const origin = new URL(baseURL || 'http://127.0.0.1:3001').origin;
  const backend = createPairBackend();

  const tvContext = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 720 } });
  await tvContext.addInitScript((source) => {
    localStorage.setItem('commander_tv_credential_v1', JSON.stringify({
      active: 'tv-101-revoked',
      byId: {
        'tv-101-revoked': {
          token: 'revoked-tv-token-xyz',
          ...(source === 'tv_short' ? { source } : {}),
          device_id: 'tv-101-revoked',
          venue_id: '101',
          device_name: 'Old Bar TV',
          expires_at: new Date(Date.now() + 86400_000).toISOString(),
        },
      },
    }));
    if (source === 'old_migrated') {
      localStorage.setItem('commander_paired_tv_v1', JSON.stringify({ device_id: 'tv-101-revoked', venue_id: 101 }));
      localStorage.setItem('commander_device_credentials_v1', JSON.stringify({ '101:room': { token: 'revoked-tv-token-xyz', expires_at: new Date(Date.now() + 86400_000).toISOString() } }));
    }
  }, source);
  await backend.installOn(tvContext, origin);
  // Override heartbeat/config to return 401 DEVICE_CREDENTIAL_REVOKED as production does after staff removes the TV
  await tvContext.route('**/api/**/displays/heartbeat', (route) => route.fulfill({
    status: 401,
    contentType: 'application/json',
    body: JSON.stringify({ success: false, error: { code: 'DEVICE_CREDENTIAL_REVOKED', message: 'This Device Was Unpaired By The Room' } }),
  }));

  const tvPage = await tvContext.newPage();
  await tvPage.goto(`${origin}/commander/displays/waitlist?device_id=tv-101-revoked&venue_id=101`);

  if (source === 'tv_pair') {
    await expect(tvPage).toHaveURL(/\/commander\/displays\/pair\?unpaired=1&venue=101/, { timeout: 15000 });
    await expect(tvPage.getByTestId('tv-pair-code')).toHaveText('K7M-4P2', { timeout: 15000 });
    await expect(tvPage.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText('This TV Was Unpaired By Staff');
  } else {
    await expect(tvPage).toHaveURL(/\/tv\?reset=1/, { timeout: 15000 });
    await expect(tvPage.getByRole('heading', { name: 'Wall TV Quick Pairing' })).toBeVisible();
  }

  const cleared = await tvPage.evaluate(() => JSON.parse(localStorage.getItem('commander_tv_credential_v1') || '{}'));
  expect(cleared?.byId?.['tv-101-revoked']).toBeUndefined();

  await tvContext.close();
});
}

test('Connect QR on an existing TV survives parent fetchData refreshes without being wiped', async ({ browser, baseURL }) => {
  const origin = new URL(baseURL || 'http://127.0.0.1:3001').origin;
  const backend = createPairBackend();
  backend.devices.push({
    device_id: 'tv-101-existing',
    device_name: 'Lobby Main TV',
    device_type: 'tv',
    display_mode: 'waitlist',
    rotation_screens: ['waitlist'],
    rotation_interval: 30,
    is_online: false,
    last_heartbeat: null,
    venue_id: VENUE.id,
    config: {},
  });

  const staffContext = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 800 } });
  await staffContext.addInitScript((venue) => {
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'owner-e2e',
      role: 'owner',
      venue_id: venue.id,
      venue_name: venue.name,
      auth_type: 'pin',
      pin_verified: true,
      sig: 'synthetic',
      session_ts: Date.now(),
      expires_at: new Date(Date.now() + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_venue', JSON.stringify(venue));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venue.id, status: 'active', tier: 'enterprise' }));
  }, VENUE);
  await backend.installOn(staffContext, origin);

  const page = await staffContext.newPage();
  await page.goto(`${origin}/commander/displays?advanced=1`);
  await expect(page.locator('#tv-card-tv-101-existing')).toContainText('Lobby Main TV', { timeout: 30000 });

  // Open the Connect panel for the existing TV and generate a 1-time QR (triggers parent fetchData!)
  await page.getByRole('button', { name: 'Connect Lobby Main TV', exact: true }).click();
  await expect(page.getByTestId('tv-pair-panel')).toContainText('Connect: Lobby Main TV');
  await page.getByTestId('tv-generate-qr-btn').click();
  await expect(page.getByTestId('tv-invite-qr-card')).toBeVisible({ timeout: 15000 });

  // Explicitly trigger another parent refresh and prove the QR card stays visible (regression guard)
  await page.getByRole('button', { name: /Refresh Devices/i }).click();
  await page.waitForTimeout(400);
  await expect(page.getByTestId('tv-invite-qr-card')).toBeVisible();

  await staffContext.close();
});

test('/commander/displays/pair renders with zero hydration errors and /tv announces itself for Search For TVs discovery', async ({ browser, baseURL }) => {
  const origin = new URL(baseURL || 'http://127.0.0.1:3001').origin;
  const backend = createPairBackend();

  const tvContext = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 720 } });
  await backend.installOn(tvContext, origin);
  const tvPage = await tvContext.newPage();
  const hydrationErrors: string[] = [];
  tvPage.on('console', (msg) => {
    if (msg.type() === 'error' && /hydrat/i.test(msg.text())) {
      hydrationErrors.push(msg.text());
    }
  });
  tvPage.on('pageerror', (err) => {
    if (/hydrat/i.test(err.message)) hydrationErrors.push(err.message);
  });

  await tvPage.goto(`${origin}/commander/displays/pair?venue=${VENUE.id}`);
  await expect(tvPage.getByTestId('tv-pair-code')).toHaveText('K7M-4P2', { timeout: 30000 });
  expect(hydrationErrors).toEqual([]);

  // Opening /tv?v=101 announces with venue_id for cross-VLAN discovery and displays Room Link badge
  await tvPage.goto(`${origin}/tv?v=${VENUE.id}`);
  await expect(tvPage.locator('[data-tv-pairing-screen="1"]')).toBeVisible({ timeout: 20000 });
  await expect(tvPage.getByTestId('tv-room-link-badge')).toContainText('Room Link Active');
  await expect.poll(
    () => backend.announces.some((a) => a.source === 'tv_short' && Number(a.venue_id) === VENUE.id),
    { timeout: 10000 }
  ).toBe(true);

  await tvContext.close();
});


test('delayed old TV refusal preserves a replacement active assignment without opening pairing', async ({ browser, baseURL }) => {
  const origin = new URL(baseURL || 'http://127.0.0.1:3001').origin;
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 720 } });
  await context.addInitScript(() => {
    localStorage.setItem('commander_tv_credential_v1', JSON.stringify({ active: 'tv-old', byId: { 'tv-old': { token: 'old-token', device_id: 'tv-old', venue_id: '101', expires_at: new Date(Date.now() + 86400000).toISOString() } } }));
    (window as unknown as Record<string, unknown>).__revocationEvents = 0;
    window.addEventListener('commander:tv-credential-revoked', () => { (window as unknown as Record<string, number>).__revocationEvents += 1; });
  });
  await createPairBackend().installOn(context, origin);
  let releaseRefusal: () => void = () => {};
  let reportStarted: () => void = () => {};
  const started = new Promise<void>(resolve => { reportStarted = resolve; });
  const released = new Promise<void>(resolve => { releaseRefusal = resolve; });
  await context.route('**/api/**/displays/heartbeat', async route => {
    reportStarted();
    await released;
    await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'DEVICE_CREDENTIAL_REVOKED' } }) });
  });
  const page = await context.newPage();
  await page.goto(`${origin}/commander/displays/waitlist?device_id=tv-old&venue_id=101`);
  await started;
  await page.evaluate(() => {
    const fresh = { token: 'fresh-token', device_id: 'tv-fresh', venue_id: '101', expires_at: new Date(Date.now() + 86400000).toISOString() };
    localStorage.setItem('commander_tv_credential_v1', JSON.stringify({ active: 'tv-fresh', byId: { 'tv-fresh': fresh } }));
    localStorage.setItem('commander_device_credentials_v1', JSON.stringify({ '101:room': fresh }));
  });
  const configAfterRefusal = page.waitForRequest(request => request.url().includes('/displays/tv-old/config'));
  releaseRefusal();
  await configAfterRefusal;
  await expect(page).toHaveURL(/\/commander\/displays\/waitlist/);
  expect(await page.evaluate(() => (window as unknown as Record<string, number>).__revocationEvents)).toBe(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('commander_tv_credential_v1') || '{}').active)).toBe('tv-fresh');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('commander_device_credentials_v1') || '{}')['101:room']?.token)).toBe('fresh-token');
  await context.close();

});

test('Phase A hub UX: 1-tap room presets, URL query cleanup after pairing, Text Scale chips, and Unpair Stick (Keep Settings)', async ({ browser, baseURL }) => {
  const origin = new URL(baseURL || 'http://127.0.0.1:3001').origin;
  const backend = createPairBackend();
  backend.devices.push({
    device_id: 'tv-101-hub1',
    device_name: 'Lobby Main TV',
    device_type: 'tv',
    display_mode: 'waitlist',
    rotation_screens: ['waitlist'],
    rotation_interval: 30,
    is_online: true,
    last_heartbeat: new Date().toISOString(),
    venue_id: VENUE.id,
    config: { rotation_deg: 0, overscan_pct: 0, text_scale: 100 },
  });

  // Pre-announce a waiting TV on the TV context so staff can claim via ?pair_code=
  const tvContext = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 720 } });
  await backend.installOn(tvContext, origin);
  const tvPage = await tvContext.newPage();
  await tvPage.goto(`${origin}/commander/displays/pair?venue=${VENUE.id}`);
  await expect(tvPage.getByTestId('tv-pair-code')).toHaveText('K7M-4P2', { timeout: 30000 });

  const staffContext = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 900 } });
  await staffContext.addInitScript((venue) => {
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'owner-e2e',
      role: 'owner',
      venue_id: venue.id,
      venue_name: venue.name,
      auth_type: 'pin',
      pin_verified: true,
      sig: 'synthetic',
      session_ts: Date.now(),
      expires_at: new Date(Date.now() + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_venue', JSON.stringify(venue));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venue.id, status: 'active', tier: 'enterprise' }));
  }, VENUE);
  await backend.installOn(staffContext, origin);
  const page = await staffContext.newPage();

  // 1. Open /commander/displays?pair_code=K7M4P2 -> auto-opens panel, apply 1-Tap Portrait Waitlist 90 preset, claim -> URL cleans up!
  await page.goto(`${origin}/commander/displays?advanced=1&pair_code=K7M4P2`);
  await expect(page.getByTestId('tv-pair-panel')).toBeVisible({ timeout: 30000 });
  await page.getByTestId('tv-preset-portrait_waitlist').click();
  await expect(page.getByTestId('tv-pair-rotation-select')).toHaveValue('90');
  await expect(page.getByTestId('tv-pair-text-scale-select')).toHaveValue('112');

  await page.getByTestId('tv-claim-code-btn').click();
  await expect(page.getByTestId('tv-pair-success-banner')).toBeVisible({ timeout: 15000 });
  expect(backend.claims[0]).toMatchObject({ display_mode: 'waitlist', rotation_deg: 90, text_scale: 112 });
  await expect(page).toHaveURL(/\/commander\/displays$/);

  // Close panel so TV cards are clear
  await page.getByRole('button', { name: 'Close Pair TV Panel' }).click();

  // 2. Click Text Scale 125% chip on Lobby Main TV -> PATCH text_scale: 125
  await page.getByRole('button', { name: /Set Lobby Main TV Text Scale To 125%/i }).click();
  await expect.poll(() => backend.configPatches.some((p) => p.deviceId === 'tv-101-hub1' && p.body.text_scale === 125), { timeout: 10000 }).toBe(true);

  // 3. Click Unpair Stick -> confirm dialog -> PATCH action: unpair_stick -> card stays saved in hub!
  await page.getByTestId('unpair-stick-btn-tv-101-hub1').click();
  await page.getByRole('button', { name: 'Unpair Stick', exact: true }).click();
  await expect.poll(() => backend.configPatches.some((p) => p.deviceId === 'tv-101-hub1' && p.body.action === 'unpair_stick'), { timeout: 10000 }).toBe(true);
  await expect(page.locator('#tv-card-tv-101-hub1')).toContainText('Lobby Main TV');

  await staffContext.close();
  await tvContext.close();

});

test('Phase B fleet command: Wall-Grid Overview, Degraded Health warnings, Zones, Canary/Rolling reloads, Calibration Grid & Audio Test overlays', async ({ browser, baseURL }) => {
  const origin = new URL(baseURL || 'http://127.0.0.1:3001').origin;
  const backend = createPairBackend();
  backend.devices.push(
    {
      device_id: 'tv-101-cash',
      device_name: 'Cash Floor TV',
      device_type: 'tv',
      display_mode: 'rotation',
      rotation_screens: ['waitlist', 'high_hand'],
      rotation_interval: 30,
      is_online: true,
      last_heartbeat: new Date().toISOString(),
      venue_id: VENUE.id,
      config: {
        zone: 'cash_floor',
        is_canary: true,
        telemetry: { build_sha: 'testsha1', is_fire_tv: true, is_fullscreen: false, data_age_sec: 185 },
      },
    },
    {
      device_id: 'tv-101-tourn',
      device_name: 'Tournament Wall TV',
      device_type: 'tv',
      display_mode: 'live_clock',
      rotation_screens: ['live_clock'],
      rotation_interval: 30,
      is_online: true,
      last_heartbeat: new Date().toISOString(),
      venue_id: VENUE.id,
      config: {
        zone: 'tournament_wall',
        telemetry: { build_sha: 'testsha1', is_fullscreen: true, wake_lock: 'screen+video', data_age_sec: 12 },
      },
    }
  );

  const staffContext = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 900 } });
  await staffContext.addInitScript((venue) => {
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'owner-e2e',
      role: 'owner',
      venue_id: venue.id,
      venue_name: venue.name,
      auth_type: 'pin',
      pin_verified: true,
      sig: 'synthetic',
      session_ts: Date.now(),
      expires_at: new Date(Date.now() + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_venue', JSON.stringify(venue));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venue.id, status: 'active', tier: 'enterprise' }));
  }, VENUE);
  await backend.installOn(staffContext, origin);
  const page = await staffContext.newPage();

  await page.goto(`${origin}/commander/displays?advanced=1`);
  await page.getByTestId('tv-tools').locator('summary').click();
  await expect(page.getByTestId('tv-wall-overview')).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId('tv-fleet-degraded-count')).toContainText('1 Degraded');
  await expect(page.getByTestId('tv-degraded-badge-tv-101-cash')).toBeVisible();

  // Filter by Cash Floor zone -> hides Tournament Wall TV card
  await page.getByTestId('tv-zone-filter-cash_floor').click();
  await expect(page.getByTestId('tv-wall-tile-tv-101-cash')).toBeVisible();
  await expect(page.getByTestId('tv-wall-tile-tv-101-tourn')).toBeHidden();
  await page.getByTestId('tv-zone-filter-all').click();

  // Trigger Canary-First reload & Rolling Reload (3s)
  await page.getByTestId('tv-reload-canary-btn').click();
  await expect.poll(() => backend.takeoverPosts.some((p) => p.action === 'reload_all' && p.canary_only === true), { timeout: 10000 }).toBe(true);

  await page.getByTestId('tv-staggered-reload-btn').click();
  await expect.poll(() => backend.takeoverPosts.some((p) => p.action === 'reload_all' && p.stagger_seconds === 3), { timeout: 10000 }).toBe(true);

  // Trigger Alignment Grid, Test Audio, and Clone Settings on Cash Floor TV
  await page.getByTestId('tv-calibrate-btn-tv-101-cash').click();
  await expect.poll(() => backend.configPatches.some((p) => p.deviceId === 'tv-101-cash' && p.body.action === 'calibration_grid'), { timeout: 10000 }).toBe(true);

  await page.getByTestId('tv-test-audio-btn-tv-101-cash').click();
  await expect.poll(() => backend.configPatches.some((p) => p.deviceId === 'tv-101-cash' && p.body.action === 'test_audio'), { timeout: 10000 }).toBe(true);

  await page.getByTestId('tv-clone-from-select-tv-101-cash').selectOption('tv-101-tourn');
  await expect.poll(() => backend.configPatches.some((p) => p.deviceId === 'tv-101-cash' && p.body.action === 'clone_from' && p.body.source_device_id === 'tv-101-tourn'), { timeout: 10000 }).toBe(true);

  // Verify TvViewportFitController renders Calibration Grid & Audio Test overlays on a live TV screen
  const tvContext = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 720 } });
  await backend.installOn(tvContext, origin);
  const tvPage = await tvContext.newPage();
  await tvPage.goto(`${origin}/commander/displays/waitlist?device_id=tv-101-cash&venue_id=${VENUE.id}`);
  await tvPage.waitForSelector('[data-tv-stage-viewport]', { timeout: 30000 });
  await tvPage.evaluate(() => {
    window.dispatchEvent(new CustomEvent('commander-tv-calibrate', { detail: { device_id: 'tv-101-cash', device_name: 'Cash Floor TV', duration_ms: 10000 } }));
    window.dispatchEvent(new CustomEvent('commander-tv-audio-test', { detail: { device_id: 'tv-101-cash', device_name: 'Cash Floor TV', ts: Date.now() } }));
  });
  await expect(tvPage.locator('[data-tv-calibration-grid="1"]')).toBeVisible({ timeout: 10000 });
  await expect(tvPage.locator('[data-tv-audio-test-banner="1"]')).toBeVisible({ timeout: 10000 });

  await tvContext.close();
  await staffContext.close();
});

test('Phase C fleet hardware, automation, OLED saver, Proof-of-Play & AV Rack focus deep-link', async ({ browser, baseURL }) => {
  const origin = new URL(baseURL || 'http://127.0.0.1:3001').origin;
  const backend = createPairBackend();
  backend.devices.push({
    device_id: 'tv-101-rack1',
    device_name: 'High Limit Wall TV',
    device_type: 'tv',
    display_mode: 'waitlist',
    rotation_screens: ['waitlist'],
    rotation_interval: 30,
    is_online: true,
    last_heartbeat: new Date().toISOString(),
    venue_id: VENUE.id,
    config: {
      zone: 'high_limit',
      dim_mode: 'branded',
      telemetry: { lan_ip: '192.168.10.55', wifi_rssi: -52, native_app_version: '1.2.0', is_fire_tv: true, is_fullscreen: true },
    },
  });
  backend.slides.push({
    id: 'slide-sponsor-1',
    title: 'Weekend $25K Series',
    subtitle: 'Friday 6 PM',
    active: true,
    duration_seconds: 12,
  });
  backend.impressionsBySlide['slide-sponsor-1'] = 42;

  const staffContext = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 900 } });
  await staffContext.addInitScript((venue) => {
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'owner-e2e',
      role: 'owner',
      venue_id: venue.id,
      venue_name: venue.name,
      auth_type: 'pin',
      pin_verified: true,
      sig: 'synthetic',
      session_ts: Date.now(),
      expires_at: new Date(Date.now() + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_venue', JSON.stringify(venue));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venue.id, status: 'active', tier: 'enterprise' }));
  }, VENUE);
  await backend.installOn(staffContext, origin);
  const page = await staffContext.newPage();

  // Open via AV Rack QR deep link (?focus_device=tv-101-rack1)
  await page.goto(`${origin}/commander/displays?advanced=1&focus_device=tv-101-rack1`);
  const card = page.locator('#tv-card-tv-101-rack1');
  await expect(card).toBeVisible({ timeout: 30000 });
  await expect(card).toContainText('192.168.10.55');

  // Switch Dim Saver mode to OLED True Black -> PATCH dim_mode: 'oled_black'
  await page.getByTestId('tv-dim-mode-select-tv-101-rack1').selectOption('oled_black');
  await expect.poll(
    () => backend.configPatches.some((p) => p.deviceId === 'tv-101-rack1' && p.body.dim_mode === 'oled_black'),
    { timeout: 10000 }
  ).toBe(true);

  // Expand Room-Wide TV Controls drawer and enable Room-Close Auto-Dim automation -> POST /displays/takeover action: 'set_tv_automation'
  await page.getByText('Room-Wide TV Controls').click();
  await page.getByTestId('tv-auto-dim-closed-chip').click();
  await expect.poll(
    () => backend.takeoverPosts.some((p) => p.action === 'set_tv_automation' && p.auto_dim_when_room_closed === true),
    { timeout: 10000 }
  ).toBe(true);

  // Verify Proof-of-Play impressions badge & Export CSV button render in Ad Slides manager
  await expect(page.getByTestId('tv-slide-impressions-slide-sponsor-1')).toContainText(/42/i, { timeout: 10000 });
  await expect(page.getByTestId('tv-slides-export-csv-btn')).toBeVisible();

  // Verify Fire TV Setup drawer displays Print AV Rack Labels button
  await page.getByText('Fire TV Stick Pro Setup, Kiosk APK & Never-Sleep Guide').click();
  await expect(page.getByTestId('tv-print-av-labels-btn')).toBeVisible({ timeout: 10000 });

  await staffContext.close();
});

// Nobody stands at a wall TV with a remote: each of these used to wait for someone to press OK.
test('the TV code screen renews an expired code and gets past a failed start by itself', async ({ browser, baseURL }) => {
  const origin = new URL(baseURL || 'http://127.0.0.1:3001').origin;
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 960, height: 540 }, userAgent: 'Mozilla/5.0 (Linux; Android 11; AFTT) AppleWebKit/537.36 Silk/130.4 Safari/537.36' });
  const backend = createPairBackend();
  await backend.installOn(context, origin);
  let down = true;
  // A stick that starts before the Wi-Fi: its saved pairing cannot be checked, then its code cannot be registered.
  await context.route('**/api/commander/displays/reconnect', (route) => (down ? route.abort('internetdisconnected') : route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'RECONNECT_UNAVAILABLE' } }) })));
  await context.route('**/api/commander/displays/pair', (route) => (down ? route.fulfill({ status: 503, body: '{}' }) : route.fallback()));
  const page = await context.newPage();
  await page.clock.install();
  await page.goto(`${origin}/commander/tv`);
  await expect(page.locator('[data-tv-pairing-screen="1"]')).toBeVisible({ timeout: 20000 });
  await page.clock.runFor(20_000);
  down = false;
  const code = () => page.evaluate(() => sessionStorage.getItem('commander_pending_pair_code_v1'));
  const announced = () => backend.announces.map((a) => a.preferred_code);
  for (let i = 0; i < 20 && !announced().length; i += 1) { await page.clock.runFor(5_000); await page.waitForTimeout(100); }
  const first = await code();
  expect(announced()).toEqual([first]);
  await expect(page.getByText(`${first!.slice(0, 3)} ${first!.slice(3)}`)).toBeVisible();

  await page.clock.fastForward(15 * 60_000 + 1_000);
  await expect.poll(code).not.toBe(first);
  const second = await code();
  await expect(page.getByText(`${second!.slice(0, 3)} ${second!.slice(3)}`)).toBeVisible();
  await expect.poll(async () => { await page.clock.runFor(3_000); return announced(); }).toEqual([first, second]);
  await expect(page.getByText('Pairing Code Expired')).toHaveCount(0);
  await context.close();
});

