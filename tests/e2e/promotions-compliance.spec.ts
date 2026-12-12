/**
 * Promotions Compliance, Dual-Custody PIN, Felt Photo Proof, Solvency & W-2G Badge (Lane 1)
 *
 * Exercises every new compliance UI flow against the built production app with
 * deterministic loopback API mocks:
 *  1. Dual-Custody PIN Modal on High Hand / Award payout (409 -> PIN prompt -> retry with same Idempotency-Key succeeds)
 *  2. Felt Photo Proof thumbnail + Lightbox preview on High Hands & Promotions Ledger
 *  3. Promo Fund Solvency card & Burn-Rate warning banner + Unfiled W-2G badge on Promotions Ledger
 *  4. Compliance & Backup Jackpot Auto-Seed settings modal saving threshold + backup pool map
 */
import { test, expect, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });
test.describe.configure({ timeout: 120000 });

const VENUE = 990011;
const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const iso = (minOffset: number) => new Date(Date.now() + minOffset * 60000).toISOString();

type MockState = {
  payAttempts: Array<{ body: any; idempotencyKey: string | null }>;
  settingsSaved: any[];
  backupMap: Record<string, string>;
  paid: boolean;
};

async function installFixture(page: Page, baseURL: string | undefined, state: MockState) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3211').origin;
  await page.context().routeWebSocket('**/*', (s) => s.close());
  await page.addInitScript(() => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'mgr-1', role: 'manager', venue_id: 990011, venue_name: 'Club Compliance', display_name: 'Manager One',
      auth_type: 'pin', pin_verified: true, sig: 'local-fixture', session_ts: now,
      expires_at: new Date(now + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_subscription', JSON.stringify({
      venue_id: 990011, tier: 'enterprise', status: 'active', created_at: new Date(now).toISOString(),
    }));
    localStorage.setItem('commander_venue', JSON.stringify({
      id: 990011, name: 'Club Compliance', timezone: 'America/Chicago',
    }));
  });

  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');

    if (req.method() === 'PUT' && path === '/high-hands/hh-proof-1') {
      const body = req.postDataJSON();
      const idempotencyKey = req.headers()['idempotency-key'] || null;
      state.payAttempts.push({ body, idempotencyKey });
      if (body?.action === 'pay' && !body?.approver_pin) {
        return route.fulfill({
          status: 409,
          json: {
            success: false,
            code: 'DUAL_CUSTODY_REQUIRED',
            threshold: 600,
            error: 'Second Staff PIN Required For Payouts Of $600 Or More',
          },
        });
      }
      if (body?.approver_pin === '1111') {
        return route.fulfill({
          status: 403,
          json: {
            success: false,
            code: 'DUAL_CUSTODY_SAME_STAFF',
            error: 'Approving Staff Member Must Be Different From The Paying Staff Member',
          },
        });
      }
      state.paid = true;
      return route.fulfill({
        status: 200,
        json: {
          success: true,
          high_hand: {
            id: 'hh-proof-1',
            venue_id: VENUE,
            player_name: 'Claire Aces',
            hand_description: 'Quad Aces',
            hand_rank: '8141300',
            table_number: 5,
            prize_amount: 1200,
            status: 'paid',
            is_paid: true,
            verified_at: iso(-20),
            paid_at: iso(0),
            proof_photo_url: TINY_PNG,
          },
          dual_custody: { approver_id: 'mgr-2', approver_name: 'Manager Two', approver_role: 'manager' },
          w2g_draft: { created: false },
        },
      });
    }

    if (req.method() === 'POST' && path === '/promotions') {
      const body = req.postDataJSON();
      if (body?.resource === 'settings') {
        state.settingsSaved.push(body);
        if (body.backup_jackpot_map) state.backupMap = body.backup_jackpot_map;
        return route.fulfill({
          json: {
            success: true,
            data: {
              tv_big_wins: body.tv_big_wins !== false,
              dual_custody_promo_threshold: body.dual_custody_promo_threshold ?? 600,
              big_win_player_alerts_enabled: Boolean(body.big_win_player_alerts_enabled),
              backup_jackpot_map: state.backupMap,
            },
            message: 'Promotions Settings Saved',
          },
        });
      }
      return route.fulfill({ json: { success: true, data: {} } });
    }

    if (path === '/promotions/now') {
      return route.fulfill({
        json: {
          success: true,
          data: {
            running: [{ id: 'p-hh', name: 'Hourly High Hand', promotion_type: 'high_hand', ends_at: null }],
            later_today: [],
            jackpots: [{ id: 'jp-main', name: 'Primary BBJ', current_amount: 15000 }],
            high_hand: null,
            attention: [],
            tv_big_wins: true,
            permissions: {
              'highhand.pay': true,
              'highhand.verify': true,
              'award.pay': true,
              'drawing.draw': true,
              'drawing.pay': true,
              'promotion.settings': true,
            },
            time_zone: 'America/Chicago',
          },
        },
      });
    }

    if (path === '/promotions' && url.searchParams.get('resource') === 'settings') {
      return route.fulfill({
        json: {
          success: true,
          data: {
            tv_big_wins: true,
            dual_custody_promo_threshold: 600,
            big_win_player_alerts_enabled: false,
            backup_jackpot_map: state.backupMap,
          },
        },
      });
    }

    if (path === '/promotions' && url.searchParams.get('resource') === 'jackpots') {
      return route.fulfill({
        json: {
          success: true,
          data: {
            jackpots: [
              { id: 'jp-main', name: 'Primary BBJ', current_amount: 15000, seed_amount: 3000, status: 'active' },
              { id: 'jp-backup', name: 'Backup BBJ Pool', current_amount: 8000, seed_amount: 2000, status: 'active' },
            ],
          },
        },
      });
    }

    if (path === '/promotions') {
      return route.fulfill({
        json: {
          success: true,
          data: {
            promotions: [
              { id: 'p-hh', name: 'Hourly High Hand', promotion_type: 'high_hand', status: 'active', prize_value: 1200, settings: {} },
            ],
          },
        },
      });
    }

    if (path === '/high-hands') {
      const hh = {
        id: 'hh-proof-1',
        venue_id: VENUE,
        promotion_id: 'p-hh',
        player_name: 'Claire Aces',
        hand_description: 'Quad Aces',
        hand_rank: '8141300',
        table_number: 5,
        prize_amount: 1200,
        status: state.paid ? 'paid' : 'verified',
        is_paid: state.paid,
        verified_at: iso(-20),
        paid_at: state.paid ? iso(0) : null,
        created_at: iso(-25),
        proof_photo_url: TINY_PNG,
      };
      return route.fulfill({
        json: {
          success: true,
          high_hands: [hh],
          current_high: hh,
          data: { high_hands: [hh], current_high: hh },
        },
      });
    }

    if (path === '/promotions/ledger') {
      return route.fulfill({
        json: {
          success: true,
          data: {
            from: url.searchParams.get('from') || '2026-12-11',
            to: url.searchParams.get('to') || '2026-12-11',
            time_zone: 'America/Chicago',
            rows: [
              {
                at: iso(-15),
                event: 'Award Paid',
                source: 'Award: Hourly High Hand',
                player: 'Claire Aces',
                amount: 2500,
                by: 'Manager One',
                ref: 'aw-w2g-1',
                w2g_unfiled: true,
                tax_event_id: 'tax-1',
                proof_photo_url: TINY_PNG,
              },
              {
                at: iso(-60),
                event: 'Jackpot Drop',
                source: 'Jackpot: Primary BBJ',
                player: '',
                amount: 600,
                by: 'Manager One',
                ref: 'drop-1',
                kind: 'progressive',
                note: '',
                w2g_unfiled: false,
                proof_photo_url: null,
              },
            ],
            totals: { rows: 2, cage_paid_out: 2500, cage_voided: 0 },
            report: {
              jackpot_held: 15000,
              jackpot_held_progressive: 15000,
              jackpot_held_pools: 0,
              jackpot_paid_out: 0,
              jackpot_drops: 600,
              high_hand_paid: 2500,
              awards_paid_count: 1,
              awards_paid_amount: 2500,
              awards_voided_count: 0,
              awards_voided_amount: 0,
              cage_paid_out: 2500,
              cage_voided: 0,
              unfiled_w2g_count: 1,
              unfiled_w2g_events: [{ id: 'tax-1', gross_amount: 2500, event_type: 'high_hand' }],
              solvency: {
                drops_collected: 600,
                total_payouts: 2500,
                net_flow: -1900,
                jackpot_held: 15000,
                reserve_ratio: 6,
                burn_rate_pct: 416.7,
                burn_warning: true,
                status: 'deficit',
                warning_message: 'Burn Rate Alert: Promotion Payouts ($2,500) Exceed Jackpot Drops ($600) By $1,900 In This Window.',
              },
            },
          },
        },
      });
    }

    return route.fulfill({ json: { success: true, data: {} } });
  });
}

test('Dual-Custody PIN modal enforces second staff PIN and replays exact Idempotency-Key on High Hands pay', async ({ page, baseURL }) => {
  const state: MockState = { payAttempts: [], settingsSaved: [], backupMap: {}, paid: false };
  await installFixture(page, baseURL, state);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/commander/promotions');

  // Switch to High Hands tab and inspect felt photo proof lightbox
  await page.getByRole('button', { name: 'High Hands', exact: true }).click();
  await expect(page.getByText('Claire Aces').first()).toBeVisible({ timeout: 30000 });
  await page.getByTestId('hh-card-photo-thumb').click();
  await expect(page.getByTestId('felt-photo-lightbox-img')).toBeVisible();
  await page.getByRole('button', { name: 'Close Preview' }).click();

  // Trigger Mark Paid -> Confirm dialog -> 409 Dual-Custody PIN modal
  await page.getByRole('button', { name: 'Mark Paid' }).first().click();
  const confirmDialog = page.getByRole('dialog');
  await expect(confirmDialog).toBeVisible({ timeout: 10000 });
  await confirmDialog.getByRole('button', { name: 'Mark Paid' }).click();

  const pinInput = page.getByTestId('dual-custody-pin-input');
  await expect(pinInput).toBeVisible({ timeout: 15000 });

  // Same-staff PIN returns 403 error inside modal without closing it
  await pinInput.fill('1111');
  await page.getByTestId('dual-custody-submit-btn').click();
  await expect(page.getByTestId('dual-custody-error')).toContainText('Different From The Paying Staff Member');

  // Second distinct staff PIN succeeds and reuses the EXACT same Idempotency-Key!
  await pinInput.fill('2222');
  await page.getByTestId('dual-custody-submit-btn').click();
  await expect(pinInput).toHaveCount(0);

  expect(state.payAttempts.length).toBe(3);
  expect(state.payAttempts[0].idempotencyKey).toBeTruthy();
  expect(state.payAttempts[1].idempotencyKey).toBe(state.payAttempts[0].idempotencyKey);
  expect(state.payAttempts[2].idempotencyKey).toBe(state.payAttempts[0].idempotencyKey);
  expect(state.payAttempts[2].body.approver_pin).toBe('2222');
});

test('Ledger tab renders Promo Fund Solvency card, Burn-Rate warning, Unfiled W-2G badge, and Felt Photo lightbox', async ({ page, baseURL }) => {
  const state: MockState = { payAttempts: [], settingsSaved: [], backupMap: {}, paid: true };
  await installFixture(page, baseURL, state);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/commander/promotions');

  await page.getByRole('button', { name: 'Ledger', exact: true }).click();
  const solvencyCard = page.getByTestId('promo-fund-solvency');
  await expect(solvencyCard).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId('solvency-status-pill')).toHaveText('Burn Exceeds Drops');
  await expect(page.getByTestId('solvency-burn-warning')).toContainText('Burn Rate Alert');
  await expect(page.getByTestId('unfiled-w2g-summary-badge')).toContainText('1 Unfiled W-2G');
  await expect(page.getByTestId('unfiled-w2g-badge').first()).toHaveText('Unfiled W-2G');

  // Felt photo thumbnail on ledger opens lightbox
  await page.getByTestId('ledger-photo-thumb').first().click();
  await expect(page.getByTestId('felt-photo-lightbox-img')).toBeVisible();
  await page.getByRole('button', { name: 'Close Preview' }).click();
});

test('Compliance & Backup Auto-Seed settings modal configures threshold and backup pool mapping', async ({ page, baseURL }) => {
  const state: MockState = { payAttempts: [], settingsSaved: [], backupMap: {}, paid: false };
  await installFixture(page, baseURL, state);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/commander/promotions');

  await page.getByTestId('open-compliance-settings-btn').click();
  await expect(page.getByTestId('dual-custody-threshold-input')).toBeVisible({ timeout: 15000 });
  await page.getByTestId('dual-custody-threshold-input').fill('1000');
  await page.getByTestId('big-win-alerts-checkbox').check();
  await page.getByTestId('backup-map-jp-main').selectOption('jp-backup');
  await page.getByTestId('save-compliance-settings-btn').click();

  await expect.poll(() => state.settingsSaved.length).toBe(1);
  expect(state.settingsSaved[0]).toMatchObject({
    resource: 'settings',
    dual_custody_promo_threshold: 1000,
    big_win_player_alerts_enabled: true,
    backup_jackpot_map: { 'jp-main': 'jp-backup' },
  });
  await expect(page.getByTestId('backup-badge-jp-main')).toContainText('Auto-Seed: Backup BBJ Pool');
});
