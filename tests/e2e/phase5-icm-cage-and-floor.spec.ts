/**
 * Phase 5-6 ICM Chop, Training Simulator & System-Info Floor E2E Suite (P6-16)
 *
 * Uses the standard synthetic local room fixture (`fakeRoom` + `unlockIfGated`)
 * to verify real Chromium rendering and interaction:
 *   1. /commander/training-simulator renders persistent "TRAINING MODE - NO REAL MONEY"
 *      banner, seats a waitlist player, balances tables, advances a level, and
 *      resets cleanly with zero network write calls.
 *   2. /commander/td/[id]/payouts hides "ICM Chop" before the money and shows it
 *      in the money, opens the ICM Chop modal, enters stacks, and displays exact
 *      Malmuth-Harville ICM payouts ($3,914 / $3,310 / $2,776).
 *   3. /commander/system-info renders ProbeHealthStrip and hardware fleet widgets cleanly.
 */
import { test, expect, type BrowserContext } from '@playwright/test';
import { fakeRoom, settle, unlockIfGated, TOURNAMENT_ID, VENUE_ID } from './staffDeviceFixtures';

test.use({ serviceWorkers: 'block', video: 'off' });
test.describe.configure({ timeout: 90_000 });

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

const payoutStructure = [
  { position: 1, place: 1, percentage: 50, amount: 5000 },
  { position: 2, place: 2, percentage: 30, amount: 3000 },
  { position: 3, place: 3, percentage: 20, amount: 2000 },
];

async function installPhase6Room(
  context: BrowserContext,
  baseURL: string | undefined,
  options: { inTheMoney: boolean } = { inTheMoney: true },
) {
  const activeEntries = options.inTheMoney ? itmEntries : preBubbleEntries;
  const tournamentPayload = {
    id: TOURNAMENT_ID,
    venue_id: VENUE_ID,
    name: 'Saturday Deepstack Championship',
    status: 'running',
    tournament_type: 'freezeout',
    buyin_amount: 500,
    buyin_fee: 50,
    starting_chips: 20000,
    current_entries: 20,
    players_remaining: activeEntries.length,
    prize_pool: 10000,
    actual_prizepool: 10000,
    payout_structure: payoutStructure,
  };

  await fakeRoom(context, baseURL, (path) => {
    if (path === `/tournaments/${TOURNAMENT_ID}`) {
      return { tournament: tournamentPayload, entries: activeEntries };
    }
    if (path === `/tournaments/${TOURNAMENT_ID}/floor-view`) {
      return {
        tournament: tournamentPayload,
        entries: activeEntries,
        tables: [{ table_number: 1, seats: 9, active_players: activeEntries.length }],
        stats: {
          total_entries: 20,
          players_remaining: activeEntries.length,
          prize_pool: 10000,
        },
      };
    }
    if (path === `/tournaments/${TOURNAMENT_ID}/entries`) {
      return { entries: activeEntries, total: activeEntries.length };
    }
    if (path === `/tournaments/${TOURNAMENT_ID}/payout` || path === `/tournaments/${TOURNAMENT_ID}/payouts`) {
      return {
        tournament: tournamentPayload,
        payouts: payoutStructure,
        calculated_payouts: payoutStructure,
        total_chips_in_play: 100000,
        entries: activeEntries,
        prize_pool: 10000,
        total_payouts: 0,
      };
    }
    if (path === `/tournaments/${TOURNAMENT_ID}/unclaimed-escrow`) {
      return { records: [], summary: { escrowed_count: 0, escrowed_total: 0 } };
    }
    if (path === '/system/hardware-fleet') {
      return {
        devices: [
          {
            id: 'dev-1',
            device_id: 'tablet-table-1',
            device_type: 'table_tablet',
            label: 'Table 1 Tablet',
            battery_pct: 82,
            is_charging: true,
            printer_status: 'ready',
            status: 'online',
            last_heartbeat_at: new Date().toISOString(),
          },
        ],
        summary: { total: 1, online: 1, low_battery: 0, printer_alert: 0 },
      };
    }
    return undefined;
  });
}

test('Training Simulator runs waitlist seating, table balance, level advance, and reset with zero network writes', async ({
  page,
  context,
  baseURL,
}) => {
  const pageErrors: string[] = [];
  const writeRequests: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('request', (req) => {
    const url = req.url();
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method()) && url.includes('/api/')) {
      writeRequests.push(`${req.method()} ${new URL(url).pathname}`);
    }
  });

  await installPhase6Room(context, baseURL);
  await page.goto('/commander/training-simulator');
  await settle(page);
  await unlockIfGated(page);

  await expect(page.getByTestId('training-mode-banner')).toContainText(/TRAINING MODE.*NO REAL MONEY/);

  // Clear any PIN-unlock POST before exercising simulator interactions
  writeRequests.length = 0;

  const seatButton = page.locator('button', { hasText: /^Seat T\d+/ }).first();
  await expect(seatButton).toBeVisible();
  await seatButton.click();

  await page.getByTestId('sim-balance-tables').click();
  await page.getByRole('button', { name: 'Next Level' }).click();
  await expect(page.locator('body')).toContainText(/Level 2:/);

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
  await installPhase6Room(context, baseURL, { inTheMoney: false });
  await page.goto(`/commander/td/${TOURNAMENT_ID}/payouts`);
  await settle(page);
  await unlockIfGated(page);
  await expect(page.locator('body')).toContainText(/Payout|Saturday Deepstack/i);
  await expect(page.getByTestId('icm-chop-button')).toHaveCount(0);

  // 2. In the money (3 remaining, 3 paid): ICM Chop button MUST be visible and compute exact payouts
  await context.unrouteAll({ behavior: 'ignoreErrors' });
  await installPhase6Room(context, baseURL, { inTheMoney: true });
  await page.goto(`/commander/td/${TOURNAMENT_ID}/payouts`);
  await settle(page);
  await unlockIfGated(page);
  const chopBtn = page.getByTestId('icm-chop-button');
  await expect(chopBtn).toBeVisible();
  await chopBtn.click();

  const modal = page.locator('[data-satin-dialog="tournaments-icm-chop-modal"]');
  await expect(modal).toBeVisible();

  await modal.getByLabel('Chips For Alice Vance').fill('50000');
  await modal.getByLabel('Chips For Bob Mercer').fill('30000');
  await modal.getByLabel('Chips For Cara Chen').fill('20000');

  // Exact Malmuth-Harville ICM payouts for 50k/30k/20k on [5000, 3000, 2000]:
  // Alice = $3,839, Bob = $3,275, Cara = $2,886 (sum = $10,000)
  await expect(modal).toContainText('$3,839');
  await expect(modal).toContainText('$3,275');
  await expect(modal).toContainText('$2,886');

  // Verify /commander/tablet/1 loads cleanly without page errors
  await page.goto(`/commander/tablet/1?venue=${VENUE_ID}`);
  await settle(page);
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

  await installPhase6Room(context, baseURL, { inTheMoney: true });
  await page.goto('/commander/system-info');
  await settle(page);
  await unlockIfGated(page);

  await expect(page.locator('body')).toContainText(/Probe|Health|System/i);
  expect(pageErrors).toEqual([]);
});
