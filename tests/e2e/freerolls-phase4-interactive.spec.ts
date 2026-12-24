/**
 * Club Commander Free Rolls Phase 4 Interactive E2E Spec
 *
 * End-to-end Chromium verification of:
 *  1. Staff Free Rolls Command Center (`/commander/freerolls`):
 *     - 7-Tab Editor Modal, toggling Recurring Series & saving a Custom Club Preset
 *     - Operations Panel: CPA CSV export, Missing-Hours Dispute approval, Final-Table ICM Chop preview & record
 *     - Podium Express Scanner: 1-scan Check-In displaying `TABLE 1 · SEAT 4` + Silent CloudPRNT dispatch + offline queue indicator
 *     - Roster Session Integrity & Dispute Credit badges
 *  2. Room TV Wallboard (`/commander/displays/freerolls`):
 *     - 40-foot pagination indicator, clickable page pills, Pause Auto-Page toggle,
 *       and sub-second `BroadcastChannel('commander_sync')` `"Just Qualified!"` celebration banner
 *  3. Player Self-Service (`/commander/my-promos`):
 *     - Qualifier QR Pass, downloading `.ics` calendar invite, and submitting a "Report Missing Hours" claim
 */
import { test, expect, type Page, type Route } from '@playwright/test';

test.use({
  serviceWorkers: 'block',
  video: 'off',
  timezoneId: 'America/Chicago',
});
test.describe.configure({ timeout: 150_000 });

const VENUE_ID = 1;
const FREEROLL_ID = '44444444-4444-4444-8444-444444444444';

function chicagoBusinessDate(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
}

function fulfillExternal(route: Route) {
  return route.fulfill({ status: 204, body: '' });
}

test.describe('Free Rolls Phase 4 Command Center, Real-Time TV & Self-Service', () => {
  test('exercises 7-tab Editor Club Preset, Ops Panel ICM Chop & Disputes, CPA CSV, and Podium TABLE 1 · SEAT 4 + CloudPRNT + offline queue', async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.context().routeWebSocket('**/*', (ws) => ws.close());
    await page.addInitScript((vid) => {
      const now = Date.now();
      localStorage.setItem(
        'commander_staff',
        JSON.stringify({
          id: 'staff-phase4',
          venue_id: vid,
          role: 'manager',
          display_name: 'Dana Floor Manager',
          venue_name: 'Austin Card House',
          auth_type: 'pin',
          pin_verified: true,
          sig: 'local-e2e-fixture',
          session_ts: now,
          expires_at: new Date(now + 86_400_000).toISOString(),
        })
      );
      localStorage.setItem(
        'commander_subscription',
        JSON.stringify({
          venue_id: vid,
          tier: 'enterprise',
          status: 'active',
          created_at: new Date(now).toISOString(),
        })
      );
      localStorage.setItem(
        'commander_venue',
        JSON.stringify({
          id: vid,
          name: 'Austin Card House',
          timezone: 'America/Chicago',
        })
      );

      // Stub print popups so thermal slip & worksheets never open separate tabs in headless Chromium
      window.print = () => {};
      window.open = (() => ({
        document: { open() {}, write() {}, close() {} },
        focus() {},
        print() {},
        close() {},
      })) as unknown as typeof window.open;
    }, VENUE_ID);

    const scheduledIso = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const savedPresets: Array<Record<string, unknown>> = [];
    const recordedOps: Array<Record<string, unknown>> = [];
    const printSlips: Array<Record<string, unknown>> = [];
    const reviewedDisputes: Array<Record<string, unknown>> = [];

    let rosterRows = [
      {
        id: 'qual-alex',
        freeroll_id: FREEROLL_ID,
        player_id: 'aaaa1111-1111-4111-8111-111111111111',
        player_name: 'Alex M.',
        hours_logged: 42,
        points_earned: 0,
        is_qualified: true,
        is_alternate: false,
        seat_priority: 1,
        starting_chips: 30000,
        bonus_chips: 0,
        rsvp_status: 'confirmed',
        seat_draw_table: null,
        seat_draw_seat: null,
        dispute_adjusted_minutes: 0,
        integrity_score: 98,
        integrity_flags: [],
        attendance: null,
      },
      {
        id: 'qual-jordan',
        freeroll_id: FREEROLL_ID,
        player_id: 'bbbb2222-2222-4222-8222-222222222222',
        player_name: 'Jordan K.',
        hours_logged: 24,
        points_earned: 0,
        is_qualified: true,
        is_alternate: false,
        seat_priority: 2,
        starting_chips: 20000,
        bonus_chips: 0,
        rsvp_status: 'confirmed',
        seat_draw_table: 2,
        seat_draw_seat: 7,
        dispute_adjusted_minutes: 0,
        integrity_score: 72,
        integrity_flags: ['Ghost-Clock Review'],
        attendance: null,
      },
    ];

    let disputesList = [
      {
        id: 'disp-1',
        freeroll_id: FREEROLL_ID,
        player_id: 'bbbb2222-2222-4222-8222-222222222222',
        player_name: 'Jordan K.',
        session_date: chicagoBusinessDate(),
        table_number: 4,
        claimed_minutes: 90,
        player_notes: 'Dealer forgot to tap me out before table break.',
        status: 'pending',
      },
    ];

    const freerollRecord = {
      id: FREEROLL_ID,
      venue_id: VENUE_ID,
      name: 'Sunday $5,000 Loyalty Free Roll',
      description: 'Weekly 20-Hour Cash Game Loyalty Free Roll',
      qualification_type: 'cash_hours',
      qualification_threshold: 20,
      qualification_period: 'weekly',
      scheduled_date: scheduledIso,
      prize_pool: 5000,
      max_qualifiers: 54,
      qualified_count: 2,
      checked_in_count: 0,
      status: 'qualifying',
      is_public: true,
      settings: {
        linked_tournament_id: 't-linked-1',
        podium: {
          auto_seat_on_checkin: true,
          silent_cloudprnt: true,
          max_seats_per_table: 9,
        },
        payout_config: {
          preset: 'top_3_heavy',
          chop_policy: 'icm_allowed',
        },
      },
    };

    await page.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return fulfillExternal(route);
      if (!url.pathname.startsWith('/api/')) return route.continue();

      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');

      if (path === '/freerolls' && req.method() === 'GET') {
        return route.fulfill({
          status: 200,
          json: { success: true, data: { freerolls: [freerollRecord] } },
        });
      }

      if ((path === '/freerolls/club-templates' || path === '/freerolls/templates') && req.method() === 'GET') {
        return route.fulfill({
          status: 200,
          json: { success: true, data: { club_templates: savedPresets, templates: savedPresets } },
        });
      }

      if ((path === '/freerolls/club-templates' || path === '/freerolls/templates') && req.method() === 'POST') {
        const body = req.postDataJSON() || {};
        const created = {
          id: `preset-${savedPresets.length + 1}`,
          name: body.name || 'Saved Club Preset',
          badge: 'CLUB PRESET',
          prize_pool: body.prize_pool || 5000,
          qualification_period: body.qualification_period || 'weekly',
          defaults: body.defaults || body,
        };
        savedPresets.push(created);
        return route.fulfill({ status: 201, json: { success: true, data: { template: created } } });
      }

      if (path === `/freerolls/${FREEROLL_ID}/qualifications` && req.method() === 'GET') {
        return route.fulfill({
          status: 200,
          json: { success: true, data: { qualifications: rosterRows } },
        });
      }

      if (path === `/freerolls/${FREEROLL_ID}/qualifications` && req.method() === 'PATCH') {
        const body = req.postDataJSON() || {};
        if (body.action === 'kiosk_check_in') {
          rosterRows = rosterRows.map((r) =>
            r.id === body.qualification_id
              ? {
                  ...r,
                  seat_draw_table: 1,
                  seat_draw_seat: 4,
                  attendance: { registered_at: new Date().toISOString(), checked_in_at: new Date().toISOString() },
                }
              : r
          );
          return route.fulfill({
            status: 200,
            json: {
              success: true,
              data: {
                seat_assignment: { table_number: 1, seat_number: 4 },
                qualification: rosterRows.find((r) => r.id === body.qualification_id),
              },
            },
          });
        }
        return route.fulfill({ status: 200, json: { success: true, data: {} } });
      }

      if (path === `/freerolls/${FREEROLL_ID}/print-slip` && req.method() === 'POST') {
        const body = req.postDataJSON() || {};
        printSlips.push(body);
        return route.fulfill({ status: 200, json: { success: true, data: { queued: true } } });
      }

      if (path === `/freerolls/${FREEROLL_ID}/operations` && req.method() === 'GET') {
        return route.fulfill({
          status: 200,
          json: { success: true, data: { snapshots: [], same_venue_flights: [] } },
        });
      }

      if (path === `/freerolls/${FREEROLL_ID}/operations` && req.method() === 'POST') {
        const body = req.postDataJSON() || {};
        recordedOps.push(body);
        return route.fulfill({
          status: 200,
          json: { success: true, message: 'Operation Recorded', data: { recorded: true } },
        });
      }

      if (path === '/freerolls/disputes' && req.method() === 'GET') {
        return route.fulfill({
          status: 200,
          json: { success: true, data: { disputes: disputesList } },
        });
      }

      if (path === '/freerolls/disputes' && req.method() === 'POST') {
        const body = req.postDataJSON() || {};
        reviewedDisputes.push(body);
        if (body.action === 'review' && body.decision === 'approved') {
          disputesList = disputesList.map((d) =>
            d.id === body.dispute_id ? { ...d, status: 'approved', approved_minutes: body.approved_minutes } : d
          );
          rosterRows = rosterRows.map((r) =>
            r.id === 'qual-jordan'
              ? { ...r, dispute_adjusted_minutes: Number(body.approved_minutes) || 90, hours_logged: 25.5 }
              : r
          );
        }
        return route.fulfill({ status: 200, json: { success: true, data: {} } });
      }

      if (path === '/freerolls/enterprise-roi') {
        return route.fulfill({
          status: 200,
          json: {
            success: true,
            data: {
              totals: {
                total_cash_hours: 620,
                total_promo_spend: 10000,
                total_addon_revenue: 1400,
                estimated_room_revenue: 18600,
                roi_ratio: 1.86,
              },
              venues: [
                { venue_id: 1, venue_name: 'Austin Card House', total_hours_logged: 380, promo_spend: 5000, addon_revenue: 800, roi_ratio: 2.1 },
                { venue_id: 2, venue_name: 'Dallas Card House', total_hours_logged: 240, promo_spend: 5000, addon_revenue: 600, roi_ratio: 1.62 },
              ],
            },
          },
        });
      }

      return route.fulfill({ status: 200, json: { success: true, data: {} } });
    });

    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto('/commander/freerolls', { waitUntil: 'domcontentloaded' });

    await expect(page.getByText('Sunday $5,000 Loyalty Free Roll').first()).toBeVisible({ timeout: 30_000 });

    // 1. Open 7-tab Editor, toggle Recurring Auto-Rollover Series, and Save As Club Preset
    await page.getByRole('button', { name: /New Free Roll/i }).click();
    const editor = page.getByTestId('freeroll-editor-panel');
    await expect(editor).toBeVisible();
    await expect(editor.getByRole('tab')).toHaveCount(7);

    await editor.getByPlaceholder('Free Roll Name *').fill('Friday $3,000 Midnight Grinder');
    await editor.getByRole('tab', { name: /Enterprise & Promo/i }).click();
    const recurringCheckbox = editor.getByTestId('recurring-auto-rollover-checkbox');
    await recurringCheckbox.check();
    await expect(recurringCheckbox).toBeChecked();

    const presetRespPromise = page.waitForResponse(
      (r) => r.url().includes('/freerolls/club-templates') && r.request().method() === 'POST'
    );
    await editor.getByTestId('save-club-preset-btn').click();
    await presetRespPromise;
    await expect(editor.getByTestId('club-preset-status')).toContainText('Friday $3,000 Midnight Grinder');
    await editor.getByRole('button', { name: 'Close Editor' }).click();

    await expect(page.getByTestId('venue-templates-section')).toContainText('Friday $3,000 Midnight Grinder');

    // 2. Expand freeroll card -> verify Roster Integrity Badge, CPA CSV export, Dispute approval & Final-Table ICM Chop
    await page.getByRole('button', { name: /Sunday \$5,000 Loyalty Free Roll/i }).click();
    const opsPanel = page.getByTestId('freeroll-ops-panel');
    await expect(opsPanel).toBeVisible();

    // Roster integrity & seat badges visible
    await expect(page.getByTestId('roster-integrity-badge-qual-jordan')).toContainText('Integrity 72%');
    await expect(page.getByTestId('roster-seat-badge-qual-jordan')).toHaveText('T2-S7');

    // CPA CSV Export
    const csvDownloadPromise = page.waitForEvent('download');
    await opsPanel.getByTestId('export-qualifiers-audit-csv').click();
    const csvDownload = await csvDownloadPromise;
    expect(csvDownload.suggestedFilename()).toContain('qualifiers-audit.csv');

    // Missing-Hours Dispute Review approval
    await opsPanel.getByTestId('toggle-disputes-drawer-btn').click();
    await expect(opsPanel.getByTestId('dispute-row-disp-1')).toContainText('90 Min Claimed');
    const approveResp = page.waitForResponse(
      (r) => r.url().includes('/freerolls/disputes') && r.request().method() === 'POST'
    );
    await opsPanel.getByTestId('approve-dispute-disp-1').click();
    await approveResp;
    expect(reviewedDisputes[0]).toMatchObject({ action: 'review', decision: 'approved', approved_minutes: 90 });
    await expect(page.getByTestId('roster-dispute-credit-badge-qual-jordan')).toHaveText('+1.5h Dispute Credit');

    // Final-Table ICM Chop preview & record
    await opsPanel.getByTestId('toggle-chop-drawer-btn').click();
    const chopDrawer = opsPanel.getByTestId('final-table-chop-drawer');
    await expect(chopDrawer).toBeVisible();
    await expect(chopDrawer.getByTestId('chop-tax-badge-1')).toHaveText('1099-MISC');
    const chopOpResp = page.waitForResponse(
      (r) => r.url().includes(`/freerolls/${FREEROLL_ID}/operations`) && r.request().method() === 'POST'
    );
    await chopDrawer.getByTestId('record-official-chop-btn').click();
    await chopOpResp;
    expect(recordedOps.some((op) => op.action === 'record_final_table_chop')).toBe(true);

    // 3. Podium Express Scanner: 1-scan Check-In displaying TABLE 1 · SEAT 4 + Silent CloudPRNT + Offline Queue
    const scanner = page.getByTestId('freeroll-podium-scanner');
    await expect(scanner.getByTestId('podium-auto-seat-toggle')).toBeChecked();
    await expect(scanner.getByTestId('podium-silent-cloudprnt-toggle')).toBeChecked();

    const scanInput = scanner.getByLabel('Scan Member Card Or Search Qualifier');
    await scanInput.fill('Alex M.');
    const checkInResp = page.waitForResponse(
      (r) => r.url().includes(`/freerolls/${FREEROLL_ID}/qualifications`) && r.request().method() === 'PATCH'
    );
    await scanner.getByRole('button', { name: /Express Check-In & Print Ticket/i }).click();
    await checkInResp;

    await expect(scanner.getByTestId('podium-assigned-seat-callout')).toHaveText('TABLE 1 · SEAT 4');
    await expect(scanner.getByTestId('podium-cloudprnt-sent-pill')).toBeVisible();
    expect(printSlips.length).toBeGreaterThanOrEqual(1);
    expect(printSlips[0]).toMatchObject({ table_number: 1, seat_number: 4 });

    // Simulate temporary Wi-Fi drop cleanly via navigator.onLine -> verify offline queue badge
    await page.evaluate(() => {
      Object.defineProperty(window.navigator, 'onLine', { value: false, configurable: true });
    });
    await scanInput.fill('Jordan K.');
    await scanner.getByRole('button', { name: /Express Check-In & Print Ticket/i }).click();
    await expect(scanner.getByTestId('offline-queue-badge')).toContainText('Queued Offline (1 Pending)');

    expect(pageErrors).toEqual([]);
  });

  test('renders Room TV 40-foot pagination controls and sub-second BroadcastChannel "Just Qualified!" celebration update', async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.context().routeWebSocket('**/*', (ws) => ws.close());

    const scheduledDate = new Date(Date.now() + 3 * 86_400_000).toISOString();
    let qualifiers = Array.from({ length: 15 }, (_, idx) => ({
      id: `tv-q-${idx + 1}`,
      rank: idx + 1,
      display_name: `Player ${idx + 1} M.`,
      hours_logged: 40 - idx,
      tier_label: idx < 5 ? 'Gold Tier' : 'Silver Tier',
      starting_chips: idx < 5 ? 30000 : 20000,
      total_chips: idx < 5 ? 30000 : 20000,
    }));

    await page.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return fulfillExternal(route);
      if (!url.pathname.startsWith('/api/')) return route.continue();

      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path.startsWith('/freerolls/public')) {
        return route.fulfill({
          status: 200,
          json: {
            success: true,
            data: {
              freerolls: [
                {
                  id: FREEROLL_ID,
                  venue_id: VENUE_ID,
                  name: 'Championship $10,000 Free Roll',
                  qualification_type: 'cash_hours',
                  qualification_threshold: 20,
                  scheduled_date: scheduledDate,
                  prize_pool: 10000,
                  max_qualifiers: 45,
                  qualified_count: qualifiers.length,
                  status: 'qualifying',
                  settings: {
                    tv_display: {
                      auto_paginate: true,
                      page_seconds: 15,
                      rows_per_page: 12,
                      pixel_shift_burn_in_guard: true,
                    },
                    payout_config: { preset: 'top_3_heavy' },
                  },
                  top_qualifiers: qualifiers,
                  on_the_bubble: [
                    {
                      id: 'b-1',
                      display_name: 'Casey R.',
                      hours_logged: 18.5,
                      progress_percent: 93,
                    },
                  ],
                },
              ],
            },
          },
        });
      }
      if (path.startsWith('/displays/heartbeat')) {
        return route.fulfill({ status: 200, json: { success: true, data: { config: {} } } });
      }
      return route.fulfill({ status: 200, json: { success: true, data: {} } });
    });

    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto('/commander/displays/freerolls?venue_id=1&preview=1', { waitUntil: 'domcontentloaded' });

    await expect(page.getByRole('heading', { name: 'Championship $10,000 Free Roll' })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByTestId('tv-page-indicator')).toHaveText('Page 1 Of 4');
    await expect(page.getByTestId('tv-qualifiers-page-badge')).toHaveText('Page 1 Of 2');
    await expect(page.getByText('Player 1 M.')).toBeVisible();

    // Switch to Standings Page 2, Bubble Watch Spotlight, and Prizes & Rules via clickable pills
    await page.getByTestId('tv-page-pill-2').click();
    await expect(page.getByTestId('tv-page-indicator')).toHaveText('Page 2 Of 4');
    await expect(page.getByText('Player 15 M.')).toBeVisible();

    await page.getByTestId('tv-page-pill-3').click();
    await expect(page.getByTestId('tv-slide-bubble-spotlight')).toBeVisible();

    await page.getByTestId('tv-page-pill-4').click();
    await expect(page.getByTestId('tv-slide-prizes-rules')).toBeVisible();

    const pauseBtn = page.getByTestId('tv-auto-page-toggle');
    await pauseBtn.click();
    await expect(pauseBtn).toHaveAttribute('aria-pressed', 'true');

    // Trigger sub-second BroadcastChannel('commander_sync') push with a newly qualified player
    qualifiers = [
      ...qualifiers,
      {
        id: 'tv-q-new',
        rank: 16,
        display_name: 'Taylor S.',
        hours_logged: 20.5,
        tier_label: 'Silver Tier',
        starting_chips: 20000,
        total_chips: 20000,
      },
    ];

    const liveRefetch = page.waitForResponse((r) => r.url().includes('/freerolls/public'));
    await page.evaluate((frId) => {
      const bc = new BroadcastChannel('commander_sync');
      bc.postMessage({ type: 'freeroll_updated', freeroll_id: frId });
      bc.close();
    }, FREEROLL_ID);
    await liveRefetch;

    await expect(page.getByTestId('tv-just-qualified-banner')).toContainText(
      'Just Qualified! Taylor S. Locked In A Seat!'
    );

    expect(pageErrors).toEqual([]);
  });

  test('allows players on /commander/my-promos to open Qualifier QR Pass, download .ics invite, and submit Report Missing Hours claim', async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.context().routeWebSocket('**/*', (ws) => ws.close());
    await page.addInitScript(() => {
      localStorage.setItem(
        'smarter-poker-auth',
        JSON.stringify({ access_token: 'e2e-player-access-token' })
      );
      localStorage.setItem('commander_token', 'e2e-player-access-token');
    });

    const submittedDisputes: Array<Record<string, unknown>> = [];
    const scheduledIso = new Date(Date.now() + 4 * 86_400_000).toISOString();

    await page.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return fulfillExternal(route);
      if (!url.pathname.startsWith('/api/')) return route.continue();

      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');

      if (path === '/player/my-promos-comps') {
        return route.fulfill({
          status: 200,
          json: {
            success: true,
            data: {
              user_id: 'player-uuid-1',
              total_comp_balance: 65,
              venues: [
                {
                  venue: { id: VENUE_ID, name: 'Austin Card House', city: 'Austin', state: 'TX' },
                  membership: {
                    membership_tier: 'vip',
                    membership_status: 'active',
                    member_number: 'ACH-1042',
                    time_balance_minutes: 180,
                    total_visits: 24,
                    total_hours_played: 112.5,
                  },
                  comps: { live_balance: 65, lifetime_earned: 320 },
                  active_promotions: [],
                  current_high_hands: [],
                  leaderboards: [],
                  recent_awards: [],
                  recent_notifications: [],
                },
              ],
            },
          },
        });
      }

      if (path.startsWith('/player/my-preferences')) {
        return route.fulfill({
          status: 200,
          json: {
            success: true,
            data: {
              notification_preferences: { promotions: true, sms: true, email: true, push: false },
              webpush_configured: false,
              active_push_subscriptions: 0,
            },
          },
        });
      }

      if (path.startsWith('/freerolls/my') && req.method() === 'GET') {
        return route.fulfill({
          status: 200,
          json: {
            success: true,
            data: {
              freerolls: [
                {
                  id: FREEROLL_ID,
                  venue_id: VENUE_ID,
                  venue_name: 'Austin Card House',
                  name: 'Sunday $5,000 Loyalty Free Roll',
                  status: 'qualifying',
                  scheduled_date: scheduledIso,
                  prize_pool: 5000,
                  qualification_type: 'cash_hours',
                  qualification_threshold: 20,
                  qualification: {
                    id: 'qual-player-1',
                    hours_logged: 22.5,
                    is_qualified: true,
                    rsvp_status: 'confirmed',
                    tier_label: 'Silver (20+ Hrs)',
                    starting_chips: 20000,
                    bonus_chips: 2000,
                    seat_draw_table: 3,
                    seat_draw_seat: 6,
                  },
                },
              ],
            },
          },
        });
      }

      if (path.startsWith('/freerolls/disputes') && req.method() === 'GET') {
        return route.fulfill({
          status: 200,
          json: { success: true, data: { disputes: submittedDisputes } },
        });
      }

      if (path.startsWith('/freerolls/disputes') && req.method() === 'POST') {
        const body = req.postDataJSON() || {};
        const created = {
          id: `player-disp-${submittedDisputes.length + 1}`,
          freeroll_id: body.freeroll_id,
          session_date: body.session_date,
          table_number: body.table_number,
          claimed_minutes: body.claimed_minutes,
          player_notes: body.player_notes,
          status: 'pending',
        };
        submittedDisputes.push(created);
        return route.fulfill({
          status: 201,
          json: { success: true, data: { dispute: created } },
        });
      }

      return route.fulfill({ status: 200, json: { success: true, data: {} } });
    });

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/commander/my-promos', { waitUntil: 'domcontentloaded' });

    const panel = page.getByTestId('player-freeroll-progress-panel');
    await expect(panel).toBeVisible({ timeout: 30_000 });
    await expect(panel.getByText('Sunday $5,000 Loyalty Free Roll')).toBeVisible();

    // 1. Open Qualifier QR Pass
    await panel.getByTestId(`freeroll-qr-pass-btn-${FREEROLL_ID}`).click();
    const qrCard = panel.getByTestId(`freeroll-qr-pass-card-${FREEROLL_ID}`);
    await expect(qrCard).toBeVisible();
    await expect(qrCard).toContainText('TABLE 3 · SEAT 6');

    // 2. Download .ics calendar invite
    const icsDownloadPromise = page.waitForEvent('download');
    await panel.getByTestId(`freeroll-ics-btn-${FREEROLL_ID}`).click();
    const icsDownload = await icsDownloadPromise;
    expect(icsDownload.suggestedFilename()).toMatch(/\.ics$/);

    // 3. Submit "Report Missing Hours" claim and verify Pending status in player list
    await panel.getByTestId(`freeroll-report-missing-hours-btn-${FREEROLL_ID}`).click();
    const disputeDrawer = panel.getByTestId(`freeroll-missing-hours-drawer-${FREEROLL_ID}`);
    await expect(disputeDrawer).toBeVisible();

    await disputeDrawer.getByLabel('Table Number').fill('5');
    await disputeDrawer.getByLabel('Claimed Minutes').fill('75');
    await disputeDrawer.getByLabel('Missing Hours Notes').fill('Played $1/$3 NLHE from 7PM to 8:15PM');

    const submitResp = page.waitForResponse(
      (r) => r.url().includes('/freerolls/disputes') && r.request().method() === 'POST'
    );
    await disputeDrawer.getByTestId(`freeroll-submit-dispute-btn-${FREEROLL_ID}`).click();
    await submitResp;

    expect(submittedDisputes).toHaveLength(1);
    expect(submittedDisputes[0]).toMatchObject({
      table_number: 5,
      claimed_minutes: 75,
      status: 'pending',
    });

    const ticketsList = disputeDrawer.getByTestId(`freeroll-player-disputes-list-${FREEROLL_ID}`);
    await expect(ticketsList).toContainText('Table 5');
    await expect(ticketsList).toContainText('75 Min Claimed');
    await expect(ticketsList).toContainText('Pending');

    expect(pageErrors).toEqual([]);
  });
});
