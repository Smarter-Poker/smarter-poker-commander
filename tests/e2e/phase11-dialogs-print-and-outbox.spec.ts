/**
 * Phase 11 Ink-Safe Print Ledgers & 320px Clamped Grid E2E Suite (P11-10..P11-12)
 *
 * Uses the synthetic local room fixture (`fakeRoom`, `settle`, `unlockIfGated`)
 * with zero `networkidle` and zero `route.abort` to verify in real Chromium:
 *   1. `emulateMedia({ media: 'print' })` on `/commander/reports/daily-summary` and
 *      `/commander/reports/tax-compliance` renders `#FFFFFF` white background,
 *      `#000000` black text, unclipped `[data-print-unclip]` ledgers, and hides
 *      `[data-no-print]` ("Print Report") and global screen chrome.
 *   2. `320x568` mobile viewport renders newly clamped / hardened surfaces with
 *      zero horizontal overflow (`scrollWidth <= 321`) and zero `pageerror`.
 */
import { test, expect } from '@playwright/test';
import { fakeRoom, settle, unlockIfGated, VENUE_ID } from './staffDeviceFixtures';

test.use({ serviceWorkers: 'block', video: 'off', timezoneId: 'America/Chicago' });
test.describe.configure({ timeout: 90_000 });

test('Daily Summary and Tax Compliance render ink-safe #FFFFFF/#000000 unclipped ledgers under emulateMedia print', async ({
  page,
  context,
  baseURL,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await fakeRoom(context, baseURL);

  // Seed populated cashier transactions and W-2G rows so ledger containers render active rows.
  await context.route('**/api/commander/cashier**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        business_today: '2026-12-29',
        business_date: '2026-12-29',
        summary: { opening_bank: 5000 },
        data: [
          {
            id: 'tx-print-1',
            venue_id: VENUE_ID,
            player_name: 'Jordan Mercer',
            type: 'buy_in',
            payment_method: 'cash',
            amount: 500,
            created_at: '2026-12-29T18:15:00.000Z',
          },
          {
            id: 'tx-print-2',
            venue_id: VENUE_ID,
            player_name: 'Taylor Vance',
            type: 'time',
            payment_method: 'card',
            amount: 60,
            created_at: '2026-12-29T19:00:00.000Z',
          },
        ],
      }),
    });
  });

  await context.route('**/api/commander/tax/w2g**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          venue: { name: 'Device Test Room', payer_ein: '12-3456789', address: '100 Main St' },
          summary: {
            total_events: 1,
            w2g_pending_count: 1,
            w2g_generated_count: 0,
            total_gross: 6200,
            total_net: 6000,
            total_withholding: 0,
          },
          events: [
            {
              id: 'a0000000-0000-4000-8000-000000000099',
              venue_id: VENUE_ID,
              player_name: 'Morgan Sterling',
              event_type: 'tournament_win',
              event_date: '2026-12-29',
              gross_amount: 6200,
              buy_in: 200,
              net_amount: 6000,
              withholding_amount: 0,
              w2g_generated: false,
              tin_status: 'on_file',
              player_acknowledged: false,
            },
          ],
          ytd_by_player: [
            {
              player_id: 'p-1',
              player_name: 'Morgan Sterling',
              events_count: 1,
              total_gross: 6200,
              total_buyin: 200,
              total_net: 6000,
              total_withholding: 0,
              filed_count: 0,
              pending_count: 1,
            },
          ],
        },
      }),
    });
  });

  for (const reportPath of ['/commander/reports/daily-summary', '/commander/reports/tax-compliance']) {
    await page.emulateMedia({ media: 'screen' });
    await page.goto(reportPath);
    await settle(page);
    await unlockIfGated(page);

    const printReportBtn = page.locator('[data-no-print]').filter({ hasText: 'Print Report' }).first();
    await expect(printReportBtn).toBeVisible();

    await page.emulateMedia({ media: 'print' });

    const printSnapshot = await page.evaluate(() => {
      const bodyStyle = window.getComputedStyle(document.body);
      const mainEl = document.querySelector('main');
      const headingEl = document.querySelector('main h1, main h2, main p, main span');
      const headingStyle = headingEl ? window.getComputedStyle(headingEl) : null;
      const noPrintBtn = Array.from(document.querySelectorAll('[data-no-print]'))[0] as HTMLElement | undefined;
      const noPrintDisplay = noPrintBtn ? window.getComputedStyle(noPrintBtn).display : 'missing';
      const globalHeader = document.querySelector(
        '[data-cobalt-global-header], .cmd-sd-header-wrap, [data-artwork="approved-global-header"]'
      ) as HTMLElement | null;
      const globalHeaderDisplay = globalHeader ? window.getComputedStyle(globalHeader).display : 'none';
      const unclipped = Array.from(document.querySelectorAll('[data-print-unclip]')).map((el) => {
        const st = window.getComputedStyle(el);
        return { maxHeight: st.maxHeight, overflowY: st.overflowY };
      });
      return {
        bodyBg: bodyStyle.backgroundColor,
        bodyColor: bodyStyle.color,
        mainBg: mainEl ? window.getComputedStyle(mainEl).backgroundColor : null,
        headingColor: headingStyle ? headingStyle.color : null,
        noPrintDisplay,
        globalHeaderDisplay,
        unclipped,
      };
    });

    expect(printSnapshot.bodyBg, `${reportPath} body background in print`).toBe('rgb(255, 255, 255)');
    expect(printSnapshot.bodyColor, `${reportPath} body text color in print`).toBe('rgb(0, 0, 0)');
    expect(printSnapshot.headingColor, `${reportPath} content text color in print`).toBe('rgb(0, 0, 0)');
    expect(printSnapshot.noPrintDisplay, `${reportPath} [data-no-print] hidden in print`).toBe('none');
    expect(printSnapshot.globalHeaderDisplay, `${reportPath} global chrome hidden in print`).toBe('none');
    expect(printSnapshot.unclipped.length, `${reportPath} has [data-print-unclip] containers`).toBeGreaterThan(0);
    for (const u of printSnapshot.unclipped) {
      expect(u.maxHeight).toBe('none');
      expect(u.overflowY).toBe('visible');
    }
  }

  await page.emulateMedia({ media: 'screen' });
  expect(pageErrors).toEqual([]);
});

test('320x568 mobile viewport keeps zero horizontal overflow on newly clamped and hardened surfaces', async ({
  page,
  context,
  baseURL,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.setViewportSize({ width: 320, height: 568 });
  await fakeRoom(context, baseURL);

  await context.route('**/api/commander/public/stream-table**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          venue: { name: 'Club Commander Live' },
          table: { table_number: 1, table_name: 'Feature Table 1', game_type: 'NLH', stakes: '2/5' },
          stream: {
            delay_minutes: 15,
            overlay_config: { showHoleCards: true, showPotSize: true },
          },
          released_rfid_hands: [
            {
              hand_number: 42,
              pot_amount: 1850,
              board_cards: ['As', 'Kd', 'Qh'],
              hole_cards: [
                { seat_number: 1, player_name: 'Alex Rivera', stack: 4200, cards: ['Ah', 'Ad'] },
                { seat_number: 2, player_name: 'Casey Brooks', stack: 3150, cards: ['Ks', 'Kc'] },
              ],
            },
          ],
        },
      }),
    });
  });

  // 1. Newly clamped OBS Broadcast GFX lower-thirds grid (`minmax(min(100%, 260px), 1fr)`)
  await page.goto(`/commander/streaming/1/obs-gfx?venue_id=${VENUE_ID}`);
  await settle(page);
  await expect(page.getByTestId('obs-gfx-lower-thirds')).toBeVisible();
  const obsMetrics = await page.evaluate(() => {
    const grid = document.querySelector('[data-testid="obs-gfx-lower-thirds"]') as HTMLElement | null;
    return {
      seatCardCount: grid ? grid.children.length : 0,
      gridFits: grid ? grid.scrollWidth <= grid.clientWidth + 1 : false,
    };
  });
  expect(obsMetrics.seatCardCount).toBe(2);
  expect(obsMetrics.gridFits).toBe(true);

  // 2. Newly clamped waitlist desk surface (host of RunningGameSheet `minmax(min(100%, 270px), 1fr)`) and hardened reports
  for (const mobileRoute of [
    '/commander/waitlist/desk',
    '/commander/reports/daily-summary',
    '/commander/reports/tournament-results',
  ]) {
    await page.goto(mobileRoute);
    await settle(page);
    await unlockIfGated(page);
    await expect(page.locator('#__next')).toBeVisible();
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidth, `${mobileRoute} at 320x568 must have scrollWidth <= 321`).toBeLessThanOrEqual(321);
  }

  expect(pageErrors).toEqual([]);
});
