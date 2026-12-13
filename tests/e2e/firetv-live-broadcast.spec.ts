/**
 * Zero-Login Fire TV Instant Broadcast — Real Two-Browser E2E Proof
 *
 * Opens TWO completely isolated Chromium contexts side-by-side:
 *   - Staff Context: signed into /commander/displays as a Floor Manager.
 *   - Fire TV Context: brand-new Amazon Fire TV Stick (960x540 Silk UA) with
 *     ZERO staff session (no commander_staff, no auth token), opening /tv.
 *
 * Proves the complete end-to-end live broadcast flow:
 *  1. Staff pairs the unlogged-in Fire TV by its 6-char code -> Fire TV wakes
 *     up, receives its signed x-device-credential, and auto-launches Waitlist
 *     with ZERO HTTP 401/403s (every TV GET strictly requires x-device-credential!).
 *  2. Waitlist renders live game ($1/$3 NLH) + locked bottom Dealer Rotation bar
 *     + "Powered By Smarter.Poker" with zero global header and exact 960x540 fit.
 *  3. Staff clicks "Identify" -> Fire TV immediately flashes Identify overlay.
 *  4. Staff triggers a Room-Wide Takeover -> Fire TV immediately renders full-screen
 *     Takeover card.
 *  5. Staff switches the TV screen to Live Tournament Clock -> Fire TV switches
 *     live to the active tournament clock-display with locked bottom bar and 0 errors.
 */
import { test, expect } from '@playwright/test';

test.use({ video: 'off' });

const VENUE_ID = '9042';
const FIRE_TV_UA =
  'Mozilla/5.0 (Linux; Android 11; AFTMM) AppleWebKit/537.36 (KHTML, like Gecko) Silk/120.1.0 like Chrome/120.0.0.0 Safari/537.36';
const ISSUED_CRED = 'eyJ2IjoxLCJrIjoia2lvc2siLCJ2biI6IjkwNDIiLCJ0IjpudWxsLCJyIjowLCJpIjoxNzk3MTIwMDAwMDAwLCJkIjoidHYtdGVzdCJ9.e2esig';

test.describe('Zero-Login Fire TV Instant Broadcast (Staff -> TV)', () => {
  test('pairs an unlogged-in Fire TV at /tv and broadcasts Identify, Takeover, and Live Clock switch instantaneously', async ({ browser, baseURL }) => {
    // Shared stateful room backend simulated across BOTH isolated browser contexts
    let pairedDevice: any = null;
    let activeTakeover: any = null;
    let activeEmergency: any = null;
    const tvAuthAudit: Array<{ path: string; hasDeviceCred: boolean; hasStaffSession: boolean; status: number }> = [];

    const staffContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const tvContext = await browser.newContext({
      viewport: { width: 960, height: 540 },
      userAgent: FIRE_TV_UA,
    });

    // Staff context has a valid staff session; TV context has ZERO staff session!
    await staffContext.addInitScript((vid) => {
      localStorage.setItem('commander_staff', JSON.stringify({
        id: 'mgr-e2e-1',
        venue_id: Number(vid),
        venue_name: 'Ace High Card Club',
        role: 'manager',
        display_name: 'Floor Manager',
      }));
    }, VENUE_ID);

    const staffPage = await staffContext.newPage();
    const tvPage = await tvContext.newPage();

    // Helper: relay Realtime broadcast signals from Staff -> TV just like Supabase Realtime does across devices
    const relayToTv = async (event: string, payload: Record<string, any> = {}) => {
      await tvPage.evaluate(({ evt, data, vid }) => {
        try {
          if (evt === 'paired') {
            const bc = new BroadcastChannel('commander-tv-pair-realtime');
            bc.postMessage({ pair_code: data.pair_code, ts: Date.now() });
            bc.close();
          } else {
            const bc = new BroadcastChannel('commander-tv-realtime');
            bc.postMessage({ ...data, venue_id: String(vid), event: evt, ts: Date.now() });
            bc.close();
          }
        } catch { /* ignore */ }
      }, { evt: event, data: payload, vid: VENUE_ID });
    };

    // Staff API routes
    await staffPage.route('**/api/commander/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const path = url.pathname;
      const method = req.method();

      if (path === '/api/commander/displays/pair' && method === 'POST') {
        const body = req.postDataJSON() || {};
        const code = String(body.code || '').toUpperCase();
        const deviceId = body.device_id || `tv-${code.toLowerCase()}`;
        pairedDevice = {
          id: 'dev-row-1',
          venue_id: Number(VENUE_ID),
          device_id: deviceId,
          device_name: body.device_name || 'Lobby Fire TV',
          device_type: 'tv',
          display_mode: body.display_mode || 'waitlist',
          rotation_screens: ['waitlist', 'high_hand', 'promotions'],
          rotation_interval: 30,
          is_online: true,
          last_heartbeat: new Date().toISOString(),
          config: {
            pair_code: code,
            paired_at: new Date().toISOString(),
            rotation_deg: Number(body.rotation_deg) || 0,
            overscan_pct: Number(body.overscan_pct) || 0,
          },
        };
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: { display: pairedDevice, pair_code: code, device_id: deviceId } }),
        });
        await relayToTv('paired', { pair_code: code });
        return;
      }

      if (path.match(/^\/api\/commander\/displays\/[^/]+\/config$/) && method === 'PATCH') {
        const body = req.postDataJSON() || {};
        if (pairedDevice) {
          if (body.display_mode) pairedDevice.display_mode = body.display_mode;
          if (body.clock_tournament_id !== undefined) pairedDevice.clock_tournament_id = body.clock_tournament_id;
          if (body.rotation_deg !== undefined) pairedDevice.config.rotation_deg = body.rotation_deg;
          if (body.overscan_pct !== undefined) pairedDevice.config.overscan_pct = body.overscan_pct;
          if (body.identify) pairedDevice.config.identify_until = new Date(Date.now() + 10_000).toISOString();
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: { display: pairedDevice } }),
        });
        if (body.identify) {
          await relayToTv('identify', {
            device_id: pairedDevice?.device_id,
            device_name: pairedDevice?.device_name,
            duration_ms: 10_000,
          });
        } else {
          await relayToTv('config', { device_id: pairedDevice?.device_id });
        }
        return;
      }

      if (path === '/api/commander/displays/takeover' && method === 'POST') {
        const body = req.postDataJSON() || {};
        if (body.action === 'trigger') {
          activeTakeover = {
            id: 'tk-live-1',
            kind: body.kind || 'high_hand',
            headline: body.headline || 'Quad Aces — Table 4',
            subtext: body.subtext || 'Instant Broadcast Verified',
            amount: body.amount || '$500',
            duration_seconds: Number(body.duration_seconds) || 30,
            expires_at: new Date(Date.now() + 30_000).toISOString(),
            triggered_at: new Date().toISOString(),
          };
          await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { active_takeover: activeTakeover } }) });
          await relayToTv('takeover', { kind: activeTakeover.kind, headline: activeTakeover.headline });
          return;
        }
        if (body.action === 'clear') {
          activeTakeover = null;
          await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { active_takeover: null } }) });
          await relayToTv('takeover', { cleared: true });
          return;
        }
      }

      if (path === '/api/commander/displays/takeover' && method === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: { active_takeover: activeTakeover, active_emergency: activeEmergency, emergency_notice: activeEmergency },
          }),
        });
      }

      if (path === '/api/commander/displays' && method === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: { displays: pairedDevice ? [pairedDevice] : [] } }),
        });
      }

      if (path === '/api/commander/displays/status') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              devices: pairedDevice ? [{ ...pairedDevice, status: 'online' }] : [],
              summary: { total: pairedDevice ? 1 : 0, online: pairedDevice ? 1 : 0, offline: 0 },
            },
          }),
        });
      }

      if (path === '/api/commander/tournaments') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              tournaments: [
                { id: 'tourney-live-99', name: '8PM $250 Turbo NLH', status: 'running', buyin_amount: 225, buyin_fee: 25 },
              ],
            },
          }),
        });
      }

      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: {} }),
      });
    });

    // Fire TV API routes — STRICTLY enforce x-device-credential on EVERY protected TV read!
    await tvPage.route('**/api/commander/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const path = url.pathname;
      const headers = req.headers();
      const hasDeviceCred = headers['x-device-credential'] === ISSUED_CRED;
      const hasStaffSession = Boolean(headers['x-staff-session']);

      if (path === '/api/commander/displays/pair' && req.method() === 'GET') {
        const reqCode = (url.searchParams.get('code') || '').toUpperCase();
        if (pairedDevice && pairedDevice.config?.pair_code === reqCode) {
          delete pairedDevice.config.pair_code;
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                paired: true,
                venue_id: VENUE_ID,
                device_id: pairedDevice.device_id,
                device_name: pairedDevice.device_name,
                display_mode: pairedDevice.display_mode,
                target_url: `/commander/displays/waitlist?device_id=${encodeURIComponent(pairedDevice.device_id)}&venue_id=${VENUE_ID}`,
                device_credential: ISSUED_CRED,
                expires_at: new Date(Date.now() + 86400_000).toISOString(),
              },
            }),
          });
        }
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { paired: false } }) });
      }

      // Live-clock discovery is public-read (venue_id scoped)
      if (path === '/api/commander/displays/live-clock') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              venue_id: VENUE_ID,
              venue_name: 'Ace High Card Club',
              active_tournament: { id: 'tourney-live-99', name: '8PM $250 Turbo NLH', status: 'running' },
              upcoming_tournaments: [],
            },
          }),
        });
      }

      // Every other Commander TV route MUST receive x-device-credential (never 200 without it!)
      const isProtectedTvRoute = [
        '/api/commander/displays/takeover',
        '/api/commander/displays/room-board',
        '/api/commander/waitlist',
        '/api/commander/tables',
        '/api/commander/high-hands',
        '/api/commander/promotions',
        '/api/commander/announcements',
        '/api/commander/settings',
      ].includes(path) || path.endsWith('/floor-view') || path.endsWith('/config') || path.endsWith('/heartbeat');

      if (isProtectedTvRoute && !hasDeviceCred) {
        tvAuthAudit.push({ path, hasDeviceCred, hasStaffSession, status: 401 });
        return route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ success: false, error: 'Authentication Required' }),
        });
      }

      if (isProtectedTvRoute) {
        tvAuthAudit.push({ path, hasDeviceCred, hasStaffSession, status: 200 });
      }

      if (path.endsWith('/config')) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: { display: pairedDevice } }),
        });
      }
      if (path.endsWith('/heartbeat')) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true }) });
      }
      if (path === '/api/commander/displays/takeover') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: { active_takeover: activeTakeover, active_emergency: activeEmergency, emergency_notice: activeEmergency },
          }),
        });
      }
      if (path === '/api/commander/displays/room-board') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: { dealer_rotation_tables: [1, 2, 3], table_breaks: [], jackpots: [{ id: 'jp-1', name: 'Bad Beat', current_amount: 55000 }] },
          }),
        });
      }
      if (path === '/api/commander/settings') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              venue_id: VENUE_ID,
              room_open: true,
              auto_refresh_interval: 30,
              show_player_names_on_display: true,
              desk_customization: { headerColor: '#1054AE', tickerMessage: 'Zero-Login Broadcast Live' },
              venue_profile: { id: VENUE_ID, name: 'Ace High Card Club', city: 'Austin', state: 'TX', timezone: 'America/Chicago' },
            },
          }),
        });
      }
      if (path === '/api/commander/tables') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              tables: [
                { id: 't1', table_number: 1, game_type: 'NLH', stakes: '1/3', status: 'in_use', max_seats: 9, seated_count: 8, seats: [] },
              ],
            },
          }),
        });
      }
      if (path === '/api/commander/waitlist') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: [
              { id: 'w1', game_type: 'nlh', stakes: '1/3', player_name: 'Alex Morgan', status: 'waiting', position: 1, created_at: new Date().toISOString() },
            ],
          }),
        });
      }
      if (path === '/api/commander/high-hands') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { high_hands: [], current_high: null } }) });
      }
      if (path === '/api/commander/promotions') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { promotions: [], jackpots: [] } }) });
      }
      if (path === '/api/commander/announcements') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) });
      }
      if (path.endsWith('/floor-view')) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              tournament: {
                id: 'tourney-live-99',
                venue_id: Number(VENUE_ID),
                name: '8PM $250 Turbo NLH',
                status: 'running',
                buyin_amount: 225,
                buyin_fee: 25,
                starting_chips: 25000,
                current_level: 0,
                blind_structure: [{ level: 1, small_blind: 100, big_blind: 200, ante: 200, duration: 20 }],
                settings: { clock_state: { isRunning: true, levelStartedAt: new Date().toISOString(), pausedDuration: 0 } },
              },
              clock: {
                current_level: 0,
                display_level: 1,
                current_blinds: { small_blind: 100, big_blind: 200, ante: 200, duration: 20, is_break: false },
                next_blinds: { small_blind: 200, big_blind: 400, ante: 400, duration: 20, is_break: false },
                clock_state: { isRunning: true, remaining_seconds: 1140, status: 'running' },
                total_levels: 12,
              },
              stats: {
                total_entries: 42,
                players_remaining: 28,
                prize_pool: 9450,
                average_stack: 37500,
                tables_active: 4,
                player_stacks: [{ name: 'Alex M.', chips: 84000 }],
              },
              alerts: { hand_for_hand: false, on_break: false, final_table: false, seat_conflicts: [] },
              tables: [],
            },
          }),
        });
      }

      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: {} }) });
    });

    // STEP 1: Unlogged-in Fire TV opens /tv and renders its 6-char pairing code
    await tvPage.goto(`${baseURL}/tv`, { waitUntil: 'domcontentloaded' });
    const pairCodeEl = tvPage.locator('[data-tv-pair-code]');
    await expect(pairCodeEl).toBeVisible({ timeout: 15_000 });
    const pairCode = await pairCodeEl.getAttribute('data-tv-pair-code');
    expect(pairCode).toMatch(/^[2-9A-HJ-NP-Z]{6}$/);

    // STEP 2: Staff opens /commander/displays, enters the TV's 6-char code, and clicks Pair TV Now
    await staffPage.goto(`${baseURL}/commander/displays`, { waitUntil: 'domcontentloaded' });
    await expect(staffPage.locator('#claim-tv-code')).toBeVisible({ timeout: 15_000 });
    await staffPage.fill('#claim-tv-code', pairCode!);
    await staffPage.fill('#claim-tv-name', 'Main Lobby TV');
    await staffPage.selectOption('#claim-tv-mode', 'waitlist');
    await staffPage.getByRole('button', { name: /Pair TV Now/i }).click();

    // STEP 3: Fire TV auto-launches Waitlist with ZERO staff login & ZERO 401/403s
    await tvPage.waitForURL(/\/commander\/displays\/waitlist/, { timeout: 12_000 });
    await expect(tvPage.getByText('Alex Morgan')).toBeVisible({ timeout: 15_000 });
    await expect(tvPage.getByText(/Dealer Rotation · T1, T2, T3/i)).toBeVisible({ timeout: 10_000 });
    await expect(tvPage.locator('[data-tv-powered-by="1"]')).toContainText('Powered By Smarter.Poker');
    await expect(tvPage.locator('#global-header')).toHaveCount(0);

    // Verify ZERO 401s occurred and every protected TV read sent x-device-credential (with ZERO x-staff-session!)
    const failedTvCalls = tvAuthAudit.filter((c) => c.status !== 200);
    expect(failedTvCalls).toEqual([]);
    expect(tvAuthAudit.some((c) => c.path === '/api/commander/waitlist' && c.hasDeviceCred && !c.hasStaffSession)).toBe(true);
    expect(tvAuthAudit.some((c) => c.path === '/api/commander/displays/room-board' && c.hasDeviceCred && !c.hasStaffSession)).toBe(true);
    expect(tvAuthAudit.some((c) => c.path === '/api/commander/displays/takeover' && c.hasDeviceCred && !c.hasStaffSession)).toBe(true);

    // Verify exact Fire TV 960x540 zero-scroll fit
    const tvDims = await tvPage.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth,
      scrollH: document.documentElement.scrollHeight,
      clientH: document.documentElement.clientHeight,
    }));
    expect(tvDims.scrollW).toBeLessThanOrEqual(tvDims.clientW + 1);
    expect(tvDims.scrollH).toBeLessThanOrEqual(tvDims.clientH + 1);

    // STEP 4: Staff clicks "Identify" on the paired TV -> Fire TV flashes Identify overlay instantly!
    const identifyBtn = staffPage.getByRole('button', { name: /Identify/i }).first();
    await expect(identifyBtn).toBeVisible({ timeout: 10_000 });
    await identifyBtn.click();
    await expect(tvPage.locator('[data-tv-identify-overlay="1"]')).toBeVisible({ timeout: 8_000 });
    await expect(tvPage.locator('[data-tv-identify-overlay="1"]')).toContainText('Main Lobby TV');

    // STEP 5: Staff triggers a Room-Wide Takeover -> Fire TV immediately displays full-screen Takeover!
    await staffPage.evaluate(async (vid) => {
      await fetch('/api/commander/displays/takeover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: vid,
          action: 'trigger',
          kind: 'high_hand',
          headline: 'Quad Aces — Table 4',
          subtext: 'Instant Broadcast Verified',
          amount: '$500',
          duration_seconds: 30,
        }),
      });
    }, VENUE_ID);
    await expect(tvPage.locator('.tv-takeover-card')).toBeVisible({ timeout: 8_000 });
    await expect(tvPage.locator('.tv-takeover-card')).toContainText('Quad Aces — Table 4');
    await expect(tvPage.locator('.tv-takeover-card')).toContainText('$500');

    // Clear takeover so we can verify screen switching cleanly
    await staffPage.evaluate(async (vid) => {
      await fetch('/api/commander/displays/takeover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: vid, action: 'clear' }),
      });
    }, VENUE_ID);
    await expect(tvPage.locator('.tv-takeover-card')).toHaveCount(0, { timeout: 8_000 });

    // STEP 6: Staff switches TV assignment to Live Tournament Clock -> Fire TV switches straight to clock-display!
    await staffPage.evaluate(async (devId) => {
      await fetch(`/api/commander/displays/${encodeURIComponent(devId)}/config`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ display_mode: 'live_clock' }),
      });
    }, pairedDevice.device_id);

    await tvPage.waitForURL(/\/commander\/tournaments\/tourney-live-99\/clock-display/, { timeout: 15_000 });
    await expect(tvPage.getByText('8PM $250 Turbo NLH')).toBeVisible({ timeout: 15_000 });
    await expect(tvPage.locator('[data-tv-bottom-bar="1"]')).toBeVisible({ timeout: 10_000 });
    await expect(tvPage.locator('[data-tv-powered-by="1"]')).toContainText('Powered By Smarter.Poker');
    expect(tvAuthAudit.filter((c) => c.status !== 200)).toEqual([]);

    await staffContext.close();
    await tvContext.close();
  });
});
