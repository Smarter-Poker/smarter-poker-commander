/**
 * Phase 9 Standalone Display Landmarks & 320px Responsive Viewport Playwright E2E Suite (P9-12 & P9-13)
 *
 * Verifies real Chromium rendering, zero uncaught pageerror exceptions,
 * semantic <main> landmarks (count === 1), and 320x568 narrow mobile
 * horizontal-overflow clamping across:
 *   1. Standalone TV/Tournament Displays:
 *      - /commander/displays/announcements
 *      - /commander/displays/tables
 *      - /commander/displays/leaderboard
 *      - /commander/tournaments/00000000-0000-4000-8000-000000000001/structure-display
 *   2. 320x568 Narrow Mobile Staff Consoles:
 *      - /commander/tournaments (scrollWidth <= 321, single <main> landmark)
 *      - /commander/dealer-rotation (scrollWidth <= 321, single <main> landmark)
 */
import { test, expect, type BrowserContext } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off', timezoneId: 'America/Chicago' });
test.describe.configure({ timeout: 90000 });

const VENUE_ID = 990913;
const TOURNAMENT_ID = '00000000-0000-4000-8000-000000000001';
const TOURNAMENT_ID_B = '00000000-0000-4000-8000-000000000002';

async function installPhase9Fixture(context: BrowserContext, baseURL: string | undefined) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3001').origin;
  await context.routeWebSocket('**/*', (socket) => socket.close());
  await context.addInitScript(
    ({ targetOrigin, venueId }) => {
      if (location.origin !== targetOrigin) return;
      const now = Date.now();
      localStorage.setItem(
        'commander_venue',
        JSON.stringify({ id: venueId, name: 'Apex Poker Club', timezone: 'America/Chicago' }),
      );
      localStorage.setItem(
        'commander_staff',
        JSON.stringify({
          id: 'staff-p9-owner',
          user_id: 'user-p9-owner',
          venue_id: venueId,
          venue_name: 'Apex Poker Club',
          display_name: 'Shift Director',
          role: 'owner',
          auth_type: 'pin',
          pin_verified: true,
          sig: 'synthetic-local-credential',
          session_ts: now,
          expires_at: new Date(now + 86400000).toISOString(),
        }),
      );
      localStorage.setItem(
        'commander_subscription',
        JSON.stringify({
          venue_id: venueId,
          tier: 'enterprise',
          status: 'active',
          created_at: new Date(now).toISOString(),
        }),
      );
      localStorage.setItem(
        'smarter-poker-auth',
        JSON.stringify({
          access_token: 'synthetic-p9-jwt-token',
          refresh_token: 'synthetic-p9-refresh-token',
          token_type: 'bearer',
          expires_in: 86400,
          expires_at: Math.floor(now / 1000) + 86400,
          user: {
            id: 'user-p9-owner',
            aud: 'authenticated',
            role: 'authenticated',
            email: 'director@apexpoker.club',
          },
        }),
      );
    },
    { targetOrigin: origin, venueId: VENUE_ID },
  );

  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'access-control-allow-headers': '*',
    };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });

    if (url.pathname.startsWith('/api/')) {
      const apiPath = url.pathname.replace(/^\/api(?:\/commander)?/, '');

      if (apiPath === '/settings') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              room_open: true,
              security_gate_enabled: false,
              venue_profile: { id: VENUE_ID, name: 'Apex Poker Club', timezone: 'America/Chicago' },
              desk_customization: {},
            },
          },
        });
      }

      if (apiPath === '/announcements') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: [
              {
                id: 'ann-p9-1',
                title: 'High Hand Bonus',
                message: 'Aces Full Or Better Qualifies Every Hour.',
                priority: 'high',
                type: 'promotion',
                created_at: new Date().toISOString(),
              },
            ],
          },
        });
      }

      if (apiPath === '/tables') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              tables: [
                {
                  id: 'tbl-p9-1',
                  table_number: 1,
                  max_seats: 9,
                  status: 'in_use',
                  game_type: 'NLH',
                  stakes: '$1/$3',
                  seated_count: 7,
                  commander_games: [
                    { game_type: 'NLH', stakes: '$1/$3', status: 'running', current_players: 7 },
                  ],
                },
              ],
            },
          },
        });
      }

      if (apiPath === '/tables/house-rules') {
        return route.fulfill({
          headers,
          json: { success: true, data: { rules_by_table: {} } },
        });
      }

      if (apiPath === '/dealer/sessions-batch') {
        return route.fulfill({
          headers,
          json: { success: true, data: { sessions_by_table: {} } },
        });
      }

      if (apiPath === '/waitlist') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              waitlist: [
                {
                  id: 'wl-p9-1',
                  player_name: 'Marcus Vance',
                  game_type: 'NLH',
                  stakes: '$1/$3',
                  status: 'waiting',
                },
              ],
            },
          },
        });
      }

      if (apiPath === '/dealers') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              dealers: [
                {
                  id: 'dlr-p9-1',
                  name: 'Dana Cole',
                  is_active: true,
                  in_rotation_pool: true,
                  current_status: 'dealing',
                },
                {
                  id: 'dlr-p9-2',
                  name: 'Leo Park',
                  is_active: true,
                  in_rotation_pool: true,
                  current_status: 'available',
                },
              ],
            },
          },
        });
      }

      if (apiPath === '/dealers/rotations') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              rotations: [
                {
                  id: 'rot-p9-1',
                  dealer_id: 'dlr-p9-1',
                  dealer_name: 'Dana Cole',
                  table_id: 'tbl-p9-1',
                  table_number: 1,
                  started_at: new Date(Date.now() - 10 * 60000).toISOString(),
                  ended_at: null,
                },
              ],
            },
          },
        });
      }

      if (apiPath === '/dealers/push-string') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              down_minutes: 30,
              on_deck: [{ id: 'dlr-p9-2', name: 'Leo Park' }],
              string_slots: [
                {
                  table_id: 'tbl-p9-1',
                  table_number: 1,
                  dealer_id: 'dlr-p9-1',
                  dealer_name: 'Dana Cole',
                  is_break_table: false,
                },
              ],
            },
          },
        });
      }

      if (apiPath === '/leaderboards') {
        return route.fulfill({
          headers,
          json: { success: true, data: { leaderboards: [] } },
        });
      }

      if (apiPath === '/leagues') {
        return route.fulfill({
          headers,
          json: { success: true, data: { leagues: [] } },
        });
      }

      if (apiPath === '/members/hours') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              has_session_data: true,
              players: [
                {
                  id: 'mem-p9-1',
                  first_name: 'Clara',
                  last_name: 'Chen',
                  total_hours: 42.5,
                  session_count: 8,
                  visit_count: 8,
                  membership_tier: 'gold',
                  rank: 1,
                },
              ],
            },
          },
        });
      }

      if (apiPath === '/members') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              total: 1,
              members: [
                {
                  id: 'mem-p9-1',
                  first_name: 'Clara',
                  last_name: 'Chen',
                  membership_status: 'active',
                  membership_tier: 'gold',
                  total_visits: 12,
                  last_visit: new Date().toISOString(),
                },
              ],
            },
          },
        });
      }

      if (apiPath === `/tournaments/${TOURNAMENT_ID}/floor-view`) {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              tournament: {
                id: TOURNAMENT_ID,
                venue_id: VENUE_ID,
                name: 'Nightly Deepstack Championship',
                buyin_amount: 150,
                buyin_fee: 30,
                starting_chips: 25000,
                current_level: 0,
                late_registration_levels: 6,
                blind_structure: [
                  { level: 1, small_blind: 100, big_blind: 200, ante: 200, duration: 20, is_break: false },
                  { level: 2, small_blind: 200, big_blind: 400, ante: 400, duration: 20, is_break: false },
                ],
              },
              clock: { current_level: 0 },
            },
          },
        });
      }

      if (apiPath === '/tournaments') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              tournaments: [
                {
                  id: TOURNAMENT_ID,
                  venue_id: VENUE_ID,
                  name: 'Nightly Deepstack - Flight 1A',
                  flight_label: '1A',
                  series_id: 'series-nightly-p9',
                  series_name: 'Nightly Deepstack Series',
                  status: 'registering',
                  buyin_amount: 150,
                  buyin_fee: 30,
                  starting_chips: 25000,
                  current_entries: 28,
                  guaranteed_pool: 10000,
                  scheduled_start: new Date(Date.now() + 3600000).toISOString(),
                },
                {
                  id: TOURNAMENT_ID_B,
                  venue_id: VENUE_ID,
                  name: 'Nightly Deepstack - Flight 1B',
                  flight_label: '1B',
                  series_id: 'series-nightly-p9',
                  series_name: 'Nightly Deepstack Series',
                  status: 'scheduled',
                  buyin_amount: 150,
                  buyin_fee: 30,
                  starting_chips: 25000,
                  current_entries: 14,
                  guaranteed_pool: 10000,
                  scheduled_start: new Date(Date.now() + 7200000).toISOString(),
                },
              ],
            },
          },
        });
      }

      return route.fulfill({ headers, json: { success: true, ok: true, data: [] } });
    }

    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.pathname.startsWith('/auth/v1/')) {
      return route.fulfill({
        headers,
        json: {
          user: { id: 'user-p9-owner', email: 'director@apexpoker.club', role: 'authenticated' },
          session: null,
        },
      });
    }
    if (url.origin !== origin) return route.fulfill({ status: 204, body: '' });
    return route.continue();
  });
}

test('Standalone display & tournament structure screens render a single <main> landmark with zero pageerrors', async ({
  page,
  context,
  baseURL,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await installPhase9Fixture(context, baseURL);
  await page.setViewportSize({ width: 1280, height: 720 });

  const displayRoutes = [
    '/commander/displays/announcements',
    '/commander/displays/tables',
    '/commander/displays/leaderboard',
    `/commander/tournaments/${TOURNAMENT_ID}/structure-display`,
  ];

  for (const routePath of displayRoutes) {
    await page.goto(routePath);
    const mainLoc = page.locator('main');
    await expect(mainLoc.first()).toBeVisible();
    await expect(mainLoc).toHaveCount(1);
    await expect(page.locator('main main')).toHaveCount(0);
  }

  expect(pageErrors).toEqual([]);
});

test('320x568 responsive viewport on /commander/tournaments and /commander/dealer-rotation renders <main> with zero horizontal overflow', async ({
  page,
  context,
  baseURL,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await installPhase9Fixture(context, baseURL);
  await page.setViewportSize({ width: 320, height: 568 });

  // 1. /commander/tournaments at 320x568
  await page.goto('/commander/tournaments');
  await expect(page.locator('main').first()).toBeVisible();
  await expect(page.locator('main')).toHaveCount(1);
  await expect(page.locator('body')).toContainText('Tournament Manager');

  const tournamentsScrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(tournamentsScrollWidth).toBeLessThanOrEqual(321);

  // 2. /commander/dealer-rotation at 320x568
  await page.goto('/commander/dealer-rotation');
  await expect(page.locator('main').first()).toBeVisible();
  await expect(page.locator('main')).toHaveCount(1);
  await expect(page.locator('body')).toContainText('Dealer Rotation');

  const rotationScrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(rotationScrollWidth).toBeLessThanOrEqual(321);

  expect(pageErrors).toEqual([]);
});
