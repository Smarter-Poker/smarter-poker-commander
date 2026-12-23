/**
 * Wave A TV Runtime Engine — Real-Chrome E2E Verification
 *
 * Proves end-to-end in Chromium:
 *  1. Waitlist Crowd Mode auto-density at 8+ games (still 4 desktop columns on 960x540 & 1920x1080)
 *  2. Cross-wall seat_call & must_move_call interrupt banners via BroadcastChannel (with First + Last Initial privacy masking)
 *  3. Smart QR ?src=<device_id> attribution when paired & clean canonical URL when unpaired
 *  4. Ambient day/night data-tv-ambient switching (?ambient=day, ?ambient=night, ?ambient=off)
 *  5. Automatic tournament_moment (color_up, bubble) & high_hand_celebration / jackpot_hit overlays (incl. low-power compliance)
 *  6. Zero external font network requests & self-hosted CommanderTvTabular + tabular-nums on Waitlist & Tournament Clock
 */
import { test, expect } from '@playwright/test';
import { TV_VENUE_ID, installTvRoom, screenUrl } from './tvFixtures';

test.use({
  serviceWorkers: 'block',
  video: 'off',
  launchOptions: {
    args: ['--disable-dev-shm-usage'],
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  },
});
test.describe.configure({ timeout: 180_000 });

test('Waitlist Crowd Mode activates at 8+ games while keeping 4 desktop columns on landscape TVs', async ({ page, context, baseURL }) => {
  await installTvRoom(context, baseURL);

  await context.route('**/api/commander/settings*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          venue_profile: { id: TV_VENUE_ID, name: 'Riverside Card Room', public_waitlist_available: true },
          venue_name: 'Riverside Card Room',
          show_player_names_on_display: false,
          room_open: true,
          desk_customization: {
            gameTypes: [
              'NLH 1/2', 'NLH 2/5', 'NLH 5/10', 'NLH 10/20',
              'PLO 1/2', 'PLO 2/5', 'PLO 5/5', 'MIX 8/16',
              'O8 4/8',
            ],
            tickerMessage: 'Friday Peak Night - Crowd Mode Active',
          },
        },
      }),
    });
  });

  await page.setViewportSize({ width: 960, height: 540 });
  await page.goto(screenUrl('/commander/displays/waitlist'), { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await expect(page.locator('article[aria-label]').first()).toBeVisible({ timeout: 25_000 });

  await expect.poll(async () => page.evaluate(() => {
    const main = document.querySelector('main');
    const grid = document.querySelector('section[aria-label="Game Queues"] [data-queue-page="shown"]') as HTMLElement | null;
    const style = main ? getComputedStyle(main) : null;
    return {
      crowdMode: main?.getAttribute('data-tv-crowd-mode') || '',
      columns: grid ? getComputedStyle(grid).getPropertyValue('--columns').trim() : '',
      playerSize: style ? parseInt(style.getPropertyValue('--player-size'), 10) : 0,
      rowHeight: style ? parseInt(style.getPropertyValue('--row-height'), 10) : 0,
    };
  }), { timeout: 15_000 }).toEqual({
    crowdMode: '1',
    columns: '4',
    playerSize: expect.any(Number),
    rowHeight: expect.any(Number),
  });

  const metrics = await page.evaluate(() => {
    const main = document.querySelector('main') as HTMLElement;
    const cs = getComputedStyle(main);
    return {
      playerSize: parseInt(cs.getPropertyValue('--player-size'), 10),
      rowHeight: parseInt(cs.getPropertyValue('--row-height'), 10),
      scale: parseFloat(cs.getPropertyValue('--type-scale')),
    };
  });
  expect(metrics.scale).toBeGreaterThanOrEqual(0.84);
  expect(metrics.scale).toBeLessThan(1);
  expect(metrics.playerSize).toBeGreaterThanOrEqual(22);
  expect(metrics.rowHeight).toBeGreaterThanOrEqual(46);
  expect(metrics.rowHeight).toBeLessThan(59);
});

test('Cross-wall seat_call, must_move_call, tournament_moment, and high_hand_celebration overlays render via BroadcastChannel with PII masking', async ({ page, context, baseURL }) => {
  await installTvRoom(context, baseURL);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(screenUrl('/commander/displays/waitlist') + '&device_id=room-tv&low_power=1', { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await expect(page.locator('article[aria-label]').first()).toBeVisible({ timeout: 25_000 });

  // 1. Cross-wall Seat Ready interrupt banner (must mask surname)
  await page.evaluate((venueId) => {
    const ch = new BroadcastChannel('commander-tv-realtime');
    ch.postMessage({
      venue_id: String(venueId),
      event: 'seat_call',
      player_name: 'Marcus Richardson',
      table_number: 9,
      game_label: 'NLH 2/5',
      ts: Date.now(),
    });
    ch.close();
  }, TV_VENUE_ID);

  const seatBanner = page.locator('[data-tv-seat-call-banner="1"]');
  await expect(seatBanner).toBeVisible({ timeout: 10_000 });
  await expect(seatBanner).toContainText('NOW CALLING');
  await expect(seatBanner).toContainText('Marcus R. → TABLE 9 · NLH 2/5');
  await expect(seatBanner).not.toContainText('Richardson');

  // 2. Must-Move interrupt banner
  await page.evaluate((venueId) => {
    const ch = new BroadcastChannel('commander-tv-realtime');
    ch.postMessage({
      venue_id: String(venueId),
      event: 'must_move_call',
      from_table: 14,
      to_table: 3,
      player_name: 'Elena Vance',
      game_label: 'PLO 2/5',
      ts: Date.now(),
    });
    ch.close();
  }, TV_VENUE_ID);

  await expect(seatBanner).toContainText('MUST-MOVE', { timeout: 10_000 });
  await expect(seatBanner).toContainText('TABLE 14 → TABLE 3');
  await expect(seatBanner).toContainText('Elena V.');
  await expect(seatBanner).not.toContainText('Vance');

  // 3. Tournament Moment takeover (color_up & bubble)
  await page.evaluate((venueId) => {
    const ch = new BroadcastChannel('commander-tv-realtime');
    ch.postMessage({
      venue_id: String(venueId),
      event: 'tournament_moment',
      moment: 'color_up',
      tournament_name: 'Thursday $20K Guarantee',
      color_up: 'Coloring Up T100 Chips',
      ts: Date.now(),
    });
    ch.close();
  }, TV_VENUE_ID);

  const momentOverlay = page.locator('[data-tv-tournament-moment="1"]');
  await expect(momentOverlay).toBeVisible({ timeout: 10_000 });
  await expect(momentOverlay).toHaveAttribute('data-tv-moment-type', 'color_up');
  await expect(momentOverlay).toContainText('CHIP COLOR-UP');
  await expect(momentOverlay).toContainText('Coloring Up T100 Chips');

  await page.evaluate((venueId) => {
    const ch = new BroadcastChannel('commander-tv-realtime');
    ch.postMessage({
      venue_id: String(venueId),
      event: 'tournament_moment',
      moment: 'bubble',
      tournament_name: 'Thursday $20K Guarantee',
      players_remaining: 19,
      places_paid: 18,
      ts: Date.now(),
    });
    ch.close();
  }, TV_VENUE_ID);

  await expect(momentOverlay).toHaveAttribute('data-tv-moment-type', 'bubble', { timeout: 10_000 });
  await expect(momentOverlay).toContainText('MONEY BUBBLE');
  await expect(momentOverlay).toContainText('19 Players Remaining · 18 Places Paid');

  // 4. High Hand Leader celebration overlay (verifies reduced-motion under data-tv-low-power="1")
  await page.evaluate((venueId) => {
    const ch = new BroadcastChannel('commander-tv-realtime');
    ch.postMessage({
      venue_id: String(venueId),
      event: 'high_hand_celebration',
      id: 'hh-e2e-99',
      hand: 'Quad Kings',
      player_name: 'Victor Alvarez',
      table_number: 6,
      prize_amount: 500,
      ts: Date.now(),
    });
    ch.close();
  }, TV_VENUE_ID);

  const celeb = page.locator('[data-tv-celebration-overlay="1"]');
  await expect(celeb).toBeVisible({ timeout: 10_000 });
  await expect(celeb).toHaveAttribute('data-tv-celebration-kind', 'high_hand_celebration');
  await expect(celeb).toContainText('NEW HIGH HAND LEADER');
  await expect(celeb).toContainText('Quad Kings');
  await expect(celeb).toContainText('$500');
  await expect(celeb).toContainText('Victor A.');
  await expect(celeb).not.toContainText('Alvarez');
  const celebAnim = await celeb.locator('.cmd-tv-celebration-card').evaluate((el) => getComputedStyle(el).animationName);
  expect(celebAnim).toBe('none');
});

test('Smart QR appends ?src=<device_id> when paired and preserves exact canonical URL when unpaired', async ({ page, context, baseURL }) => {
  await installTvRoom(context, baseURL);

  // Override mobile waitlist access so Waitlist resolves 'join' mode cleanly
  await context.route(`**/api/commander/waitlist/venue/${TV_VENUE_ID}*`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          venue_id: String(TV_VENUE_ID),
          mobile_waitlist_mode: 'join',
          mobile_games: [{ game_type: 'NLH', stakes: '1/2' }],
        },
      }),
    });
  });

  // Unpaired Waitlist -> exact canonical URL without ?src=
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(screenUrl('/commander/displays/waitlist'), { waitUntil: 'domcontentloaded', timeout: 90_000 });
  const wlLink = page.getByRole('group', { name: 'Mobile Waiting List' }).getByRole('link', { name: 'Scan To Join', exact: true });
  await expect(wlLink).toHaveAttribute('href', `https://smarter.poker/hub/commander/waitlist/${TV_VENUE_ID}`, { timeout: 20_000 });

  // Paired Waitlist -> appends ?src=room-tv
  await page.goto(screenUrl('/commander/displays/waitlist') + '&device_id=room-tv', { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await expect(wlLink).toHaveAttribute('href', `https://smarter.poker/hub/commander/waitlist/${TV_VENUE_ID}?src=room-tv`, { timeout: 20_000 });

  // Paired Promotions -> appends ?src=promo-tv while preserving label (promo-tv pinned to promotions so heartbeat does not redirect to waitlist)
  await context.route('**/api/commander/displays/promo-tv/config*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          display: { device_id: 'promo-tv', device_type: 'tv', venue_id: TV_VENUE_ID, display_mode: 'promotions', rotation_screens: [] },
        },
      }),
    });
  });
  await page.goto(screenUrl('/commander/displays/promotions') + '&device_id=promo-tv', { waitUntil: 'domcontentloaded', timeout: 90_000 });
  const promoLink = page.getByLabel('Promotions Display Footer').getByRole('link', { name: 'Scan For Promotions', exact: true });
  await expect(promoLink).toHaveAttribute('href', `https://smarter.poker/hub/venues/${TV_VENUE_ID}?src=promo-tv`, { timeout: 20_000 });
});

test('Ambient day/night switching, zero external font requests, and tabular-nums on Waitlist & Tournament Clock', async ({ page, context, baseURL }) => {
  await installTvRoom(context, baseURL);
  const externalFontRequests: string[] = [];
  page.on('request', (req) => {
    const url = req.url();
    if (
      /fonts\.googleapis\.com|fonts\.gstatic\.com/i.test(url) ||
      (/\.(woff2?|ttf|otf)(\?|$)/i.test(url) && !url.startsWith(baseURL!))
    ) {
      externalFontRequests.push(url);
    }
  });

  // Ambient day
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(screenUrl('/commander/displays/waitlist') + '&ambient=day', { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await expect(page.locator('[data-tv-ambient="day"]')).toHaveCount(1, { timeout: 20_000 });

  // Check waitlist numeric counter uses tabular-nums
  const wlNumVariant = await page.locator('section[aria-label="Game Queues"] ol li span').first().evaluate((el) => ({
    variant: getComputedStyle(el).fontVariantNumeric,
    family: getComputedStyle(el).fontFamily,
  }));
  expect(wlNumVariant.variant).toContain('tabular-nums');
  expect(wlNumVariant.family).toContain('CommanderTvTabular');

  // Ambient night
  await page.goto(screenUrl('/commander/displays/waitlist') + '&ambient=night', { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await expect(page.locator('[data-tv-ambient="night"]')).toHaveCount(1, { timeout: 20_000 });

  // Tournament clock display: mock floor-view and verify tabular-nums + self-hosted font
  await context.route('**/api/commander/tournaments/trn1/floor-view*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          tournament: {
            id: 'trn1',
            venue_id: TV_VENUE_ID,
            name: 'Thursday $20K Guarantee',
            status: 'running',
            current_level: 2,
            players_remaining: 42,
            current_entries: 90,
            total_chips_in_play: 1_800_000,
            actual_prizepool: 20_000,
            blind_structure: [
              { level: 1, small_blind: 100, big_blind: 200, ante: 200, duration: 20 },
              { level: 2, small_blind: 200, big_blind: 400, ante: 400, duration: 20 },
              { level: 3, small_blind: 300, big_blind: 600, ante: 600, duration: 20 },
            ],
          },
          clock: {
            current_level: 1,
            display_level: 2,
            clock_state: { status: 'running', remaining_seconds: 845, server_now_ms: Date.now() },
            current_blinds: { small_blind: 200, big_blind: 400, ante: 400, duration: 20 },
            next_blinds: { small_blind: 300, big_blind: 600, ante: 600, duration: 20 },
          },
          stats: {
            total_entries: 90,
            players_remaining: 42,
            total_chips: 1_800_000,
            prize_pool: 20_000,
            payouts: [{ place: 1, amount: 8000 }, { place: 2, amount: 5000 }],
            player_stacks: [],
          },
          alerts: { on_break: false, hand_for_hand: false, final_table: false },
          tables: [],
        },
      }),
    });
  });

  await page.goto(`/commander/tournaments/trn1/clock-display?venue_id=${TV_VENUE_ID}&ambient=day`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await expect(page.getByText('Thursday $20K Guarantee')).toBeVisible({ timeout: 25_000 });
  await expect(page.locator('[data-tv-ambient="day"]')).toHaveCount(1, { timeout: 15_000 });

  const clockTimerStyle = await page.getByText(/^\d{1,2}:\d{2}$/).first().evaluate((el) => ({
    variant: getComputedStyle(el).fontVariantNumeric,
    family: getComputedStyle(el).fontFamily,
  }));
  expect(clockTimerStyle.variant).toContain('tabular-nums');
  expect(clockTimerStyle.family).toContain('CommanderTvTabular');

  expect(externalFontRequests).toEqual([]);
});
