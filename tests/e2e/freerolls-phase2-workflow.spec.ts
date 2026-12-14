/**
 * Club Commander Free Rolls Phase 2/3 Workflow E2E Spec
 *
 * Verifies with mocked /api/commander/freerolls/** endpoints:
 *   1. /commander/displays/freerolls?venue_id=1&preview=1 renders event name,
 *      $GTD badge, Top Qualifiers Leaderboard, On The Bubble Watch, and zero
 *      console.error / pageerror events.
 *   2. /commander/freerolls/public/11111111-1111-4111-8111-111111111111 (and ?embed=1)
 *      renders privacy-masked standings with zero page errors.
 *   3. /commander/freerolls/public/11111111-1111-4111-8111-111111111111 remains
 *      resilient on a 500 API error (never white-screens).
 */
import { test, expect, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });
test.describe.configure({ timeout: 120_000 });

const FREEROLL_ID = '11111111-1111-4111-8111-111111111111';

function buildPublicFreerollsPayload() {
  const scheduledDate = new Date(Date.now() + 3 * 86_400_000).toISOString();
  return {
    success: true,
    data: {
      freerolls: [
        {
          id: FREEROLL_ID,
          venue_id: 1,
          name: 'Monthly $5,000 Loyalty Free Roll',
          description: 'Log 20 Cash Hours To Qualify',
          qualification_type: 'cash_hours',
          qualification_threshold: 20,
          qualification_period: 'monthly',
          scheduled_date: scheduledDate,
          prize_pool: 5000,
          prize_description: '$5,000 Guaranteed Prize Pool',
          max_qualifiers: 36,
          status: 'qualifying',
          qualified_count: 2,
          alternate_count: 0,
          sponsor: {
            enabled: true,
            name: 'Club Poker Room',
            logo_url: '',
            tagline: 'Monthly Cash Player Rewards',
          },
          settings: {
            points_threshold: 0,
            off_peak_multiplier: 2,
            off_peak_schedule: 'Mon-Thu 10AM-4PM',
            stack_config: {
              mode: 'tiered',
              base_chips: 15000,
              tiers: [
                { label: 'Gold (40+ Hrs)', min_value: 40, chips: 30000 },
                { label: 'Silver (20+ Hrs)', min_value: 20, chips: 20000 },
              ],
            },
            bonus_chips: {
              early_bird_enabled: true,
              early_bird_chips: 2000,
              early_bird_minutes_before: 15,
              dealer_addon_enabled: true,
              dealer_addon_fee: 20,
              dealer_addon_chips: 5000,
            },
            off_peak_bonus: {
              enabled: true,
              multiplier: 2,
              days: [1, 2, 3, 4],
              start_hour: 10,
              end_hour: 16,
            },
          },
          top_qualifiers: [
            {
              id: 'q-1',
              rank: 1,
              display_name: 'Alex M.',
              hours_logged: 42.5,
              points_earned: 0,
              tier_label: 'Gold (40+ Hrs)',
              starting_chips: 30000,
              bonus_chips: 2000,
              total_chips: 32000,
              progress_percent: 100,
            },
            {
              id: 'q-2',
              rank: 2,
              display_name: 'Jordan K.',
              hours_logged: 26.0,
              points_earned: 0,
              tier_label: 'Silver (20+ Hrs)',
              starting_chips: 20000,
              bonus_chips: 0,
              total_chips: 20000,
              progress_percent: 100,
            },
          ],
          on_the_bubble: [
            {
              id: 'b-1',
              display_name: 'Casey R.',
              hours_logged: 18.5,
              points_earned: 0,
              progress_percent: 93,
              raffle_tickets: 9,
            },
          ],
        },
      ],
    },
  };
}

async function installFreerollMocks(
  page: Page,
  baseURL: string | undefined,
  { failPublic = false }: { failPublic?: boolean } = {}
) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  await page.context().routeWebSocket('**/*', (ws) => ws.close());

  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.fulfill({ status: 204, body: '' });
    if (!url.pathname.startsWith('/api/')) return route.continue();

    const normalizedPath = url.pathname.replace(/^\/api(?:\/commander)?/, '');

    if (normalizedPath.startsWith('/freerolls/public')) {
      if (failPublic) {
        return route.fulfill({
          status: 500,
          json: { success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } },
        });
      }
      return route.fulfill({ status: 200, json: buildPublicFreerollsPayload() });
    }

    if (normalizedPath.startsWith('/freerolls/')) {
      return route.fulfill({ status: 200, json: buildPublicFreerollsPayload() });
    }

    if (normalizedPath.startsWith('/displays/heartbeat')) {
      return route.fulfill({ status: 200, json: { success: true, data: { config: {} } } });
    }

    if (normalizedPath.startsWith('/settings') || normalizedPath.startsWith('/venues/')) {
      return route.fulfill({
        status: 200,
        json: { success: true, data: { venue_profile: { id: 1, name: 'Club Poker Room' } } },
      });
    }

    return route.fulfill({ status: 200, json: { success: true, data: {} } });
  });
}

test.describe('Free Rolls Phase 2/3 Live Displays & Public Standings', () => {
  test('renders TV wallboard with event name, $GTD badge, leaderboard, and bubble watch without errors', async ({
    page,
    baseURL,
  }) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await installFreerollMocks(page, baseURL);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto('/commander/displays/freerolls?venue_id=1&preview=1', { waitUntil: 'domcontentloaded' });

    await expect(page.getByRole('heading', { name: 'Monthly $5,000 Loyalty Free Roll' })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByText('$5,000 GTD')).toBeVisible();
    await expect(page.getByRole('heading', { name: /Top Qualifiers Leaderboard/i })).toBeVisible();
    await expect(page.getByRole('heading', { name: /On The Bubble Watch/i })).toBeVisible();
    await expect(page.getByText('Alex M.')).toBeVisible();
    await expect(page.getByText('Casey R.')).toBeVisible();

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('renders public standings page and ?embed=1 mode with privacy-masked names and zero page errors', async ({
    page,
    baseURL,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await installFreerollMocks(page, baseURL);
    await page.setViewportSize({ width: 1280, height: 900 });

    await page.goto(`/commander/freerolls/public/${FREEROLL_ID}`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Monthly $5,000 Loyalty Free Roll').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('Alex M.').first()).toBeVisible();
    await expect(page.getByText('Jordan K.').first()).toBeVisible();
    expect(pageErrors).toEqual([]);

    await page.goto(`/commander/freerolls/public/${FREEROLL_ID}?embed=1`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Monthly $5,000 Loyalty Free Roll').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('Alex M.').first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test('public standings page stays resilient and never white-screens on a 500 API error', async ({
    page,
    baseURL,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await installFreerollMocks(page, baseURL, { failPublic: true });
    await page.setViewportSize({ width: 1280, height: 900 });

    await page.goto(`/commander/freerolls/public/${FREEROLL_ID}`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1000);

    const bodyText = await page.evaluate(() => (document.body?.innerText || '').trim());
    expect(bodyText.length).toBeGreaterThan(0);
    expect(pageErrors).toEqual([]);
  });
});
