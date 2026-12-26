/**
 * Lane 2 Browser Verification: Comps Engine & Kiosk Self-Service Comp Redemption
 *
 * Exercises:
 *   1. /commander/comps: Comp Liability & Aging card, manager expiry actions
 *      behind ConfirmModal, Happy Hour schedule window form in Rates modal,
 *      and Tournament rate usage wording.
 *   2. /commander/kiosk: Lazy-loaded KioskCompRedemptionPanel (member lookup ->
 *      comp balance & menu -> redeem voucher -> receipt code & print queue badge).
 *   3. Zero horizontal overflow at tablet (1024px) and mobile (390px) viewports.
 */
import { test, expect, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });
test.describe.configure({ timeout: 180000 });

const VENUE_ID = 990012;

type MockState = {
  rates: any[];
  expirySent: any[];
  kioskRedeemSent: any[];
};

async function installFixtures(page: Page, baseURL: string | undefined, state: MockState) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3212').origin;
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) {
    throw new Error('Playwright fixtures require loopback origin');
  }

  await page.context().routeWebSocket('**/*', (ws) => ws.close());

  await page.addInitScript((venueId) => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'staff-mgr-1',
      role: 'manager',
      venue_id: venueId,
      venue_name: 'Club QA',
      display_name: 'Morgan Manager',
      auth_type: 'pin',
      pin_verified: true,
      sig: 'local-e2e-fixture-sig',
      session_ts: now,
      expires_at: new Date(now + 86400000).toISOString(),
    }));
    localStorage.setItem('commander_subscription', JSON.stringify({
      venue_id: venueId,
      tier: 'enterprise',
      status: 'active',
      created_at: new Date(now).toISOString(),
    }));
    localStorage.setItem('commander_venue', JSON.stringify({
      id: venueId,
      name: 'Club QA',
      timezone: 'America/Chicago',
    }));
  }, VENUE_ID);

  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();

    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');

    if (path === '/settings') {
      return route.fulfill({
        json: {
          success: true,
          data: {
            venue_id: VENUE_ID,
            auto_comp_rate: 1.5,
            time_billing_rate: 12,
            room_open: true,
            desk_customization: { comp_expiry_days: 90, comp_expiry_warning_days: 14 },
          },
        },
      });
    }

    if (path === '/membership-plans') {
      return route.fulfill({ json: { success: true, data: { plans: [] } } });
    }

    if (path === '/announcements' || path === '/room-announcements') {
      return route.fulfill({ json: { success: true, data: { announcements: [] } } });
    }

    if (path === '/comps/balances') {
      return route.fulfill({
        json: {
          success: true,
          data: {
            transactions: [],
            total: 0,
            limit: 100,
            offset: 0,
            summary: {
              today: 120,
              week: 640,
              all_time: 14500,
              total_redeemed: 9200,
              total_expired: 250,
              total_count: 412,
              today_count: 8,
              week_count: 45,
              truncated: false,
              totals_source: 'rpc',
            },
            top_earners: [
              { id: 'mem-1', first_name: 'Jordan', last_name: 'Ace', member_number: 'MEM-4201', comp_balance: 75 },
            ],
            voided_ids: [],
          },
        },
      });
    }

    if (path === '/comps/expiry') {
      if (req.method() === 'GET') {
        return route.fulfill({
          json: {
            success: true,
            data: {
              policy: { comp_expiry_days: 90, comp_expiry_warning_days: 14 },
              total_liability: 1240.5,
              active_member_count: 18,
              expiring_soon_count: 3,
              expiring_soon_amount: 185,
              eligible_expiry_count: 2,
              eligible_expiry_amount: 95,
              aging_buckets: { under_30: 800, days_30_89: 345.5, days_90_179: 95, days_180_plus: 0 },
              expiring_soon_members: [],
              eligible_members: [],
            },
          },
        });
      }
      const body = req.postDataJSON();
      state.expirySent.push({ method: req.method(), body });
      return route.fulfill({
        json: {
          success: true,
          data: {
            warned_count: 3,
            skipped_already_warned: 0,
            expired_count: 2,
            total_expired_amount: 95,
            policy: { comp_expiry_days: 90, comp_expiry_warning_days: 14 },
            total_liability: 1240.5,
            active_member_count: 18,
            expiring_soon_count: 3,
            expiring_soon_amount: 185,
            eligible_expiry_count: 2,
            eligible_expiry_amount: 95,
          },
          message: 'Action Completed',
        },
      });
    }

    if (path === '/comps/rates') {
      if (req.method() === 'GET') {
        return route.fulfill({
          json: { success: true, data: { rates: state.rates, rate_per_hour: 1.5 } },
        });
      }
      const body = req.postDataJSON();
      const created = {
        id: `rate-${state.rates.length + 1}`,
        venue_id: VENUE_ID,
        name: body.name,
        rate_type: body.rate_type || 'hourly',
        comp_value: Number(body.comp_value) || 0,
        per_unit: 1,
        unit_label: body.unit_label || 'hr',
        game_types: typeof body.game_types === 'string'
          ? body.game_types.split(',').map((s: string) => s.trim()).filter(Boolean)
          : (body.game_types || []),
        min_stakes: body.min_stakes || null,
        weekday_multiplier: Number(body.weekday_multiplier) || 1,
        weekend_multiplier: Number(body.weekend_multiplier) || 1,
        happy_hour_multiplier: Number(body.happy_hour_multiplier) || 1,
        vip_multiplier: Number(body.vip_multiplier) || 1,
        settings: body.settings || {},
        is_active: true,
        is_default: Boolean(body.is_default),
        created_at: new Date().toISOString(),
      };
      state.rates = [created, ...state.rates];
      return route.fulfill({ status: 201, json: { success: true, data: { rate: created }, rate: created } });
    }

    if (path === '/staff/verify-pin') {
      return route.fulfill({
        json: {
          success: true,
          data: {
            valid: true,
            staff: {
              id: 'staff-mgr-1',
              role: 'manager',
              venue_id: VENUE_ID,
              display_name: 'Morgan Manager',
              sig: 'override-sig',
            },
          },
        },
      });
    }

    if ((path === '/members/scan' || path === '/kiosk/comp-lookup') && req.method() === 'POST') {
      const body = req.postDataJSON();
      const rawQr = String(body.qr_code || '').toUpperCase();
      if (rawQr.includes('MEM-4201') || rawQr.includes('CMD-990012-JORDAN01')) {
        if (path === '/kiosk/comp-lookup') {
          return route.fulfill({
            json: {
              success: true,
              data: {
                member_id: 'mem-1',
                first_name: 'Jordan',
                last_initial: 'A.',
                comp_balance: 75,
              },
            },
          });
        }
        return route.fulfill({
          json: {
            success: true,
            data: {
              member: {
                id: 'mem-1',
                venue_id: VENUE_ID,
                first_name: 'Jordan',
                last_name: 'Ace',
                member_number: 'MEM-4201',
                comp_balance: 75,
                time_balance_minutes: 60,
                membership_status: 'active',
              },
            },
          },
        });
      }
      return route.fulfill({ status: 404, json: { success: false, error: 'Member Not Found' } });
    }

    if (path === '/comps/kiosk-redeem') {
      if (req.method() === 'GET') {
        return route.fulfill({
          json: {
            success: true,
            data: {
              venue_id: VENUE_ID,
              time_billing_rate: 12,
              menu: [
                { key: 'food_beverage', label: 'Food & Beverage', description: 'Kitchen, Bar, Or Tableside Dining Voucher', enabled: true },
                { key: 'cash_time', label: 'Cash Time', description: 'Convert Comp Dollars Into Prepaid Table Time', enabled: true },
                { key: 'merchandise', label: 'Merchandise', description: 'Pro Shop And Club Apparel Voucher', enabled: true },
                { key: 'tournament_credit', label: 'Tournament Voucher', description: 'Apply Comp Credit Toward A Tournament Entry', enabled: true },
              ],
            },
          },
        });
      }
      const body = req.postDataJSON();
      state.kioskRedeemSent.push(body);
      return route.fulfill({
        json: {
          success: true,
          data: {
            voucher_code: 'KV-12-A1B2C3',
            print_job_id: 'pj-991',
            member_id: body.member_id,
            member_name: 'Jordan Ace',
            member_number: 'MEM-4201',
            amount: Number(body.amount),
            redemption_type: body.redemption_type,
            redemption_label: 'Food & Beverage',
            time_minutes_added: 0,
            new_balance: 75 - Number(body.amount),
            new_time_balance: 60,
            replayed: false,
            created_at: new Date().toISOString(),
          },
          message: '$25.00 Comp Voucher Issued',
        },
      });
    }

    return route.fulfill({ json: { success: true, data: {} } });
  });
}

async function assertNoHorizontalOverflow(page: Page, viewportWidth: number, viewportHeight: number) {
  await page.setViewportSize({ width: viewportWidth, height: viewportHeight });
  await page.waitForTimeout(250);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `Horizontal overflow at ${viewportWidth}px`).toBeLessThanOrEqual(2);
}

test.describe('Lane 2: Comps Engine & Kiosk Self-Service Comp Redemption', () => {
  test('/commander/comps renders Comp Liability & Aging card, ConfirmModal actions, and Happy Hour rate editor', async ({ page, baseURL }) => {
    const state: MockState = {
      rates: [
        {
          id: 'rate-tourney-1',
          venue_id: VENUE_ID,
          name: 'Daily Tournament Entry Comp',
          rate_type: 'tournament',
          comp_value: 5,
          per_unit: 1,
          unit_label: 'entry',
          game_types: ['NLH'],
          min_stakes: null,
          weekday_multiplier: 1,
          weekend_multiplier: 1.5,
          happy_hour_multiplier: 1,
          vip_multiplier: 2,
          settings: {},
          is_active: true,
          is_default: true,
          created_at: '2026-01-01T00:00:00Z',
        },
      ],
      expirySent: [],
      kioskRedeemSent: [],
    };
    await installFixtures(page, baseURL, state);
    await page.setViewportSize({ width: 1024, height: 800 });

    await page.goto('/commander/comps', { waitUntil: 'domcontentloaded' });

    const card = page.getByTestId('comp-liability-aging-card');
    await expect(card).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId('liability-total-amount')).toHaveText('$1240.50');
    await expect(page.getByTestId('liability-expiring-soon')).toHaveText('$185.00');
    await expect(page.getByTestId('liability-eligible-expiry')).toHaveText('$95.00');

    // Trigger Send Expiry Warnings -> ConfirmModal confirmation -> POST /api/comps/expiry
    await card.getByRole('button', { name: 'Send Expiry Warnings' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('button', { name: 'Send Warnings' }).click();
    await expect.poll(() => state.expirySent.length).toBe(1);
    expect(state.expirySent[0]).toMatchObject({ method: 'POST', body: { action: 'send_warnings' } });

    // Switch to Rates tab and verify Tournament rate is In Use + Happy Hour editor works
    await page.getByRole('button', { name: 'Rates' }).click();
    await expect(page.getByText('Daily Tournament Entry Comp')).toBeVisible();
    await expect(page.getByText('Each Tournament Entry Earns $5.00 On A Weekday')).toBeVisible();

    await page.getByRole('button', { name: 'New Comp Rate' }).click();
    await page.getByPlaceholder('E.g., High-Stakes PLO Hourly').fill('Afternoon Happy Hour');
    await page.locator('#comp-rate-happy-hour-multiplier').fill('2');
    await page.getByLabel('Enable Happy Hour Schedule Window').check();
    await expect(page.getByTestId('happy-hour-schedule-editor')).toBeVisible();
    await page.locator('#comp-rate-happy-hour-start').fill('14:00');
    await page.locator('#comp-rate-happy-hour-end').fill('18:00');
    await page.getByRole('button', { name: 'Save With PIN' }).click();
    await page.getByPlaceholder('Enter 4-Digit PIN').fill('1234');
    await page.getByRole('button', { name: 'Authorize' }).click();

    await expect(page.getByText('Afternoon Happy Hour')).toBeVisible();
    await expect(page.getByText('Mon-Fri 14:00 - 18:00').first()).toBeVisible();

    await assertNoHorizontalOverflow(page, 1024, 768);
    await assertNoHorizontalOverflow(page, 390, 844);
  });

  test('/commander/kiosk self-service comp lookup -> redeem -> voucher receipt with zero overflow', async ({ page, baseURL }) => {
    const state: MockState = { rates: [], expirySent: [], kioskRedeemSent: [] };
    await installFixtures(page, baseURL, state);
    await page.setViewportSize({ width: 1024, height: 800 });

    await page.goto('/commander/kiosk', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Redeem Points/ }).click();

    const panel = page.getByTestId('kiosk-comp-panel');
    await expect(panel).toBeVisible({ timeout: 30000 });

    await panel.getByLabel('Player Card QR Code').fill('CMD-990012-JORDAN01');
    await panel.getByRole('button', { name: 'Check Reward Balance' }).click();

    await expect(page.getByTestId('kiosk-comp-balance')).toHaveText('$75.00');
    await panel.getByLabel('Select Available Reward').selectOption('food_beverage');
    await panel.getByRole('button', { name: '$25', exact: true }).click();
    await panel.getByRole('button', { name: /Redeem \$25\.00 Comp Voucher/i }).click();

    await expect(page.getByTestId('kiosk-comp-receipt')).toBeVisible();
    await expect(page.getByTestId('kiosk-voucher-code')).toHaveText('KV-12-A1B2C3');
    await expect(page.getByText('$50.00')).toBeVisible();
    await expect(page.getByText('Voucher Queued At Print Station')).toBeVisible();
    expect(state.kioskRedeemSent).toHaveLength(1);
    expect(state.kioskRedeemSent[0]).toMatchObject({
      member_id: 'mem-1',
      amount: 25,
      redemption_type: 'food_beverage',
    });
    expect(typeof state.kioskRedeemSent[0].idempotency_key).toBe('string');

    await assertNoHorizontalOverflow(page, 1024, 768);
    await assertNoHorizontalOverflow(page, 390, 844);
  });
});
