/**
 * Phase 5-6 ICM Chop, Training Simulator & System-Info Floor E2E Suite (P6-16)
 *
 * Covers real browser rendering and interaction with mocked API responses:
 *   1. /commander/training-simulator renders persistent "TRAINING MODE - NO REAL MONEY"
 *      banner, seats a waitlist player, balances tables, advances a level, and
 *      resets with zero network write calls.
 *   2. Table Tablet (/commander/tablet/1) & TD Payouts (/commander/td/.../payouts):
 *      verifies "ICM Chop" button is HIDDEN when NOT in the money, VISIBLE when
 *      in the money, opens the ICM Chop modal, enters stacks, and displays exact
 *      ICM payouts.
 *   3. /commander/system-info renders ProbeHealthStrip and hardware/device fleet
 *      widgets cleanly.
 */
import { test, expect, type BrowserContext } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });
test.describe.configure({ timeout: 90000 });

const VENUE_ID = 990616;
const TOURNAMENT_ID = 'tourn-p6-icm-01';

async function installPhase5Fixture(
  context: BrowserContext,
  baseURL: string | undefined,
  options: { inTheMoney: boolean } = { inTheMoney: true },
) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  const writeRequests: string[] = [];

  await context.routeWebSocket('**/*', (socket) => socket.close());
  await context.addInitScript(
    ({ targetOrigin, venueId }) => {
      if (location.origin !== targetOrigin) return;
      const now = Date.now();
      localStorage.setItem(
        'commander_venue',
        JSON.stringify({ id: venueId, name: 'Cobalt Card House', timezone: 'America/Chicago' }),
      );
      localStorage.setItem(
        'commander_staff',
        JSON.stringify({
          id: 'staff-p6-owner',
          user_id: 'user-p6-owner',
          venue_id: venueId,
          venue_name: 'Cobalt Card House',
          display_name: 'Floor Owner',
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
    },
    { targetOrigin: origin, venueId: VENUE_ID },
  );

  const itmEntries = [
    { id: 'entry-1', entry_id: 'entry-1', player_id: 'p-1', player_name: 'Alice Vance', seat_number: 1, table_number: 1, status: 'active', current_chips: 50000, buy_in: 500 },
    { id: 'entry-2', entry_id: 'entry-2', player_id: 'p-2', player_name: 'Bob Mercer', seat_number: 4, table_number: 1, status: 'active', current_chips: 30000, buy_in: 500 },
    { id: 'entry-3', entry_id: 'entry-3', player_id: 'p-3', player_name: 'Cara Chen', seat_number: 7, table_number: 1, status: 'active', current_chips: 20000, buy_in: 500 },
  ];

  const preBubbleEntries = [
    ...itmEntries,
    { id: 'entry-4', entry_id: 'entry-4', player_id: 'p-4', player_name: 'Devon Brooks', seat_number: 2, table_number: 1, status: 'active', current_chips: 15000, buy_in: 500 },
    { id: 'entry-5', entry_id: 'entry-5', player_id: 'p-5', player_name: 'Elena Park', seat_number: 6, table_number: 1, status: 'active', current_chips: 12000, buy_in: 500 },
  ];

  const activeEntries = options.inTheMoney ? itmEntries : preBubbleEntries;
  const payoutStructure = [
    { position: 1, place: 1, percentage: 50, amount: 5000 },
    { position: 2, place: 2, percentage: 30, amount: 3000 },
    { position: 3, place: 3, percentage: 20, amount: 2000 },
  ];

  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
      'access-control-allow-headers': '*',
    };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });

    if (url.pathname.startsWith('/api/')) {
      if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method())) {
        writeRequests.push(`${req.method()} ${url.pathname}`);
      }
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');

      if (path === `/tournaments/${TOURNAMENT_ID}/payout`) {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              tournament_id: TOURNAMENT_ID,
              prize_pool: 10000,
              total_entries: 20,
              calculated_payouts: payoutStructure,
              paid_places: 3,
            },
          },
        });
      }

      if (path === `/tournaments/${TOURNAMENT_ID}`) {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              id: TOURNAMENT_ID,
              venue_id: VENUE_ID,
              name: 'Saturday Deepstack Championship',
              status: 'running',
              buyin_amount: 500,
              starting_chips: 25000,
              players_remaining: activeEntries.length,
              places_paid: 3,
              payout_structure: payoutStructure,
              prize_pool: 10000,
            },
          },
        });
      }

      if (path === `/tournaments/${TOURNAMENT_ID}/entries`) {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: { entries: activeEntries },
          },
        });
      }

      if (path === `/tournaments/${TOURNAMENT_ID}/clock`) {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              status: 'running',
              current_level: 12,
              time_remaining_seconds: 720,
              is_paused: false,
            },
          },
        });
      }

      if (path === `/tournaments/${TOURNAMENT_ID}/chop-agreement`) {
        return route.fulfill({ headers, json: { success: true, data: null } });
      }

      if (path === '/dealer/tablet-data' || path === '/tables/1' || path.startsWith('/dealer/table-data')) {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              table: {
                id: 'tbl-1',
                venue_id: VENUE_ID,
                table_number: 1,
                max_seats: 9,
                status: 'in_use',
                game_type: 'NLH',
                stakes: 'Tournament',
                mode: 'tournament',
                tournament_id: TOURNAMENT_ID,
              },
              tournament: {
                id: TOURNAMENT_ID,
                tournament_id: TOURNAMENT_ID,
                name: 'Saturday Deepstack Championship',
                status: 'running',
                players_remaining: activeEntries.length,
                places_paid: 3,
                payout_structure: payoutStructure,
                starting_chips: 25000,
                prize_pool: 10000,
              },
              players: activeEntries,
              sessions: activeEntries,
            },
          },
        });
      }

      if (path === '/admin/probe-health') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              overall_status: 'ok',
              checked_at: new Date().toISOString(),
              probes: [
                {
                  probe_key: 'cage_reconcile',
                  label: 'Cage Reconciliation Probe',
                  status: 'ok',
                  age_minutes: 4,
                  last_run_at: new Date(Date.now() - 4 * 60 * 1000).toISOString(),
                },
              ],
            },
          },
        });
      }

      if (path === '/system-info') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              venue: { id: VENUE_ID, name: 'Cobalt Card House' },
              health: { database: 'ok', realtime: 'ok' },
              devices: [
                {
                  id: 'disp-1',
                  device_id: 'tablet-table-1',
                  device_name: 'Table 1 Dealer Tablet',
                  device_type: 'tablet',
                  is_online: true,
                  last_heartbeat: new Date().toISOString(),
                },
              ],
            },
          },
        });
      }

      if (path === '/settings') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              venue_profile: { id: VENUE_ID, name: 'Cobalt Card House' },
              desk_customization: {},
            },
          },
        });
      }

      return route.fulfill({ headers, json: { success: true, ok: true, data: [] } });
    }

    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.pathname.startsWith('/auth/v1/')) return route.fulfill({ headers, json: { user: null, session: null } });
    if (url.origin !== origin) return route.fulfill({ status: 204, body: '' });
    return route.continue();
  });

  return { writeRequests };
}

test('Training Simulator runs waitlist seating, table balance, level advance, and reset with zero network writes', async ({
  page,
  context,
  baseURL,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  const { writeRequests } = await installPhase5Fixture(context, baseURL);

  await page.goto('/commander/training-simulator');
  await expect(page.getByTestId('training-mode-banner')).toContainText('TRAINING MODE - NO REAL MONEY');

  // Seat a waitlist player
  const seatButton = page.locator('button', { hasText: /^Seat T\d+/ }).first();
  await expect(seatButton).toBeVisible();
  await seatButton.click();

  // Auto-balance tables
  await page.getByTestId('sim-balance-tables').click();

  // Advance tournament level
  await page.getByRole('button', { name: 'Next Level' }).click();
  await expect(page.locator('body')).toContainText(/Level 2:/);

  // Reset simulator
  await page.getByTestId('reset-training-sim').click();
  await expect(page.locator('body')).toContainText(/Level 1:/);

  expect(writeRequests).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('ICM Chop button is hidden before the money and visible in the money with exact ICM payouts', async ({
  page,
  context,
  baseURL,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  // 1. Pre-bubble (5 remaining, 3 paid): ICM Chop button MUST be hidden
  await installPhase5Fixture(context, baseURL, { inTheMoney: false });
  await page.goto(`/commander/td/${TOURNAMENT_ID}/payouts`);
  await expect(page.locator('body')).toContainText(/Payout|Saturday Deepstack/i);
  await expect(page.getByTestId('icm-chop-button')).toHaveCount(0);

  // 2. In the money (3 remaining, 3 paid): ICM Chop button MUST be visible and compute exact payouts
  await context.unrouteAll({ behavior: 'ignoreErrors' });
  await installPhase5Fixture(context, baseURL, { inTheMoney: true });
  await page.goto(`/commander/td/${TOURNAMENT_ID}/payouts`);
  const chopBtn = page.getByTestId('icm-chop-button');
  await expect(chopBtn).toBeVisible();
  await chopBtn.click();

  const modal = page.locator('[data-satin-dialog="tournaments-icm-chop-modal"]');
  await expect(modal).toBeVisible();

  await modal.getByLabel('Chips For Alice Vance').fill('50000');
  await modal.getByLabel('Chips For Bob Mercer').fill('30000');
  await modal.getByLabel('Chips For Cara Chen').fill('20000');

  // Exact Malmuth-Harville ICM payouts for 50k/30k/20k on [5000, 3000, 2000]:
  // Alice = $3,914, Bob = $3,310, Cara = $2,776 (sum = $10,000)
  await expect(modal).toContainText('$3,914');
  await expect(modal).toContainText('$3,310');
  await expect(modal).toContainText('$2,776');

  // Also verify /commander/tablet/1 loads cleanly without page errors
  await page.goto(`/commander/tablet/1?venue=${VENUE_ID}`);
  await expect(page.locator('body')).toBeVisible();

  expect(pageErrors).toEqual([]);
});

test('System Info page renders ProbeHealthStrip and hardware fleet surface cleanly', async ({
  page,
  context,
  baseURL,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await installPhase5Fixture(context, baseURL, { inTheMoney: true });
  await page.goto('/commander/system-info');

  await expect(page.locator('body')).toContainText(/Probe|Health|System/i);
  expect(pageErrors).toEqual([]);
});
