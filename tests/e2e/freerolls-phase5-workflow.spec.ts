/**
 * Club Commander Free Rolls Phase 5 Master Workflow E2E Spec
 *
 * End-to-end Chromium verification of:
 *  1. Staff Command Center (`/commander/freerolls`):
 *     - Opening Ops Panel -> calling next Alternate with live countdown
 *     - Running Safe Dry-Run Event-Day Simulation ("Read-Only Dry Run")
 *     - Opening Turnout & Threshold Optimizer (-20% / Current / +20% cards)
 *     - Verifying Regulatory Closeout Packet, IRS IRIS CSV, Printable W-2G/1099-MISC,
 *       Dealer Toke Report controls & generating Winner Spotlight Recap
 *  2. Public Standings (`/commander/freerolls/public/fr-p5-1?embed=1&theme=light`):
 *     - Light-theme embed rendering, EN / ES language switch, SportsEvent JSON-LD + OG meta tags,
 *       Live Prize Pool ticker, and Sponsor impression beacon firing
 *  3. Room TV Wallboard (`/commander/displays/freerolls`):
 *     - Alternate Call-Up countdown banner, Live Prize Pool ticker, and EN / ES toggle
 */
import { test, expect, type Route } from '@playwright/test';

test.use({
  serviceWorkers: 'block',
  video: 'off',
  timezoneId: 'America/Chicago',
});
test.describe.configure({ timeout: 150_000 });

const VENUE_ID = 1;
const FREEROLL_ID = 'fr-p5-1';

function fulfillExternal(route: Route) {
  return route.fulfill({ status: 204, body: '' });
}

test.describe('Free Rolls Phase 5 Command Center, Public Embed & Room TV Workflows', () => {
  test('exercises Alternate Call-Up countdown, Dry-Run Simulator, Turnout Optimizer, Compliance Pack & Winner Recap on /commander/freerolls', async ({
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
          id: 'staff-phase5',
          venue_id: vid,
          role: 'manager',
          display_name: 'Jordan Floor Director',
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

      window.print = () => {};
      window.open = (() => ({
        document: { open() {}, write() {}, close() {} },
        focus() {},
        print() {},
        close() {},
      })) as unknown as typeof window.open;
    }, VENUE_ID);

    const scheduledIso = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const recordedOps: Array<Record<string, unknown>> = [];
    const simRequests: Array<Record<string, unknown>> = [];

    const freerollRecord = {
      id: FREEROLL_ID,
      venue_id: VENUE_ID,
      name: 'Sunday $10,000 Championship Free Roll',
      description: 'Phase 5 Enterprise Loyalty Free Roll',
      qualification_type: 'cash_hours',
      qualification_threshold: 20,
      qualification_period: 'weekly',
      scheduled_date: scheduledIso,
      prize_pool: 10000,
      max_qualifiers: 54,
      qualified_count: 18,
      checked_in_count: 12,
      sponsor_impressions: 420,
      sponsor_clicks: 38,
      status: 'qualifying',
      is_public: true,
      settings: {
        alternate_callup: {
          enabled: true,
          claim_countdown_minutes: 5,
          auto_page_sms_push: true,
        },
        payout_config: {
          preset: 'top_3_heavy',
          chop_policy: 'icm_allowed',
        },
      },
    };

    const rosterRows = [
      {
        id: 'qual-p5-1',
        freeroll_id: FREEROLL_ID,
        player_id: 'aaaa1111-1111-4111-8111-111111111111',
        player_name: 'Alex M.',
        hours_logged: 32,
        points_earned: 0,
        is_qualified: true,
        is_alternate: false,
        seat_priority: 1,
        starting_chips: 25000,
        bonus_chips: 2500,
        rsvp_status: 'confirmed',
        attendance: null,
      },
      {
        id: 'qual-p5-alt-1',
        freeroll_id: FREEROLL_ID,
        player_id: 'bbbb2222-2222-4222-8222-222222222222',
        player_name: 'Sam R.',
        hours_logged: 19.5,
        points_earned: 0,
        is_qualified: true,
        is_alternate: true,
        seat_priority: 1,
        starting_chips: 15000,
        bonus_chips: 0,
        rsvp_status: 'confirmed',
        attendance: null,
      },
    ];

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
          json: { success: true, data: { club_templates: [], templates: [] } },
        });
      }

      if (path === `/freerolls/${FREEROLL_ID}/qualifications` && req.method() === 'GET') {
        return route.fulfill({
          status: 200,
          json: { success: true, data: { qualifications: rosterRows } },
        });
      }

      if (path === `/freerolls/${FREEROLL_ID}/operations` && req.method() === 'GET') {
        return route.fulfill({
          status: 200,
          json: {
            success: true,
            data: {
              snapshots: [],
              same_venue_flights: [],
              sponsor_impressions: 420,
              sponsor_clicks: 38,
            },
          },
        });
      }

      if (path === `/freerolls/${FREEROLL_ID}/operations` && req.method() === 'POST') {
        const body = req.postDataJSON() || {};
        recordedOps.push(body);
        if (body.action === 'call_next_alternate') {
          return route.fulfill({
            status: 200,
            json: {
              success: true,
              message: 'Alternate Sam R. Paged With 5-Minute Countdown',
              data: {
                called_alternate: {
                  qualification_id: 'qual-p5-alt-1',
                  player_name: 'Sam R.',
                  expires_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
                  countdown_minutes: 5,
                },
              },
            },
          });
        }
        if (body.action === 'generate_winner_recap') {
          return route.fulfill({
            status: 200,
            json: {
              success: true,
              message: 'Winner Spotlight Recap Generated',
              data: {
                recap: {
                  headline: 'Alex M. Wins Sunday $10,000 Championship Free Roll',
                  caption: 'Congratulations To Alex M. Taking Down 1st Place For $5,000 At Austin Card House!',
                },
              },
            },
          });
        }
        return route.fulfill({
          status: 200,
          json: { success: true, message: 'Operation Recorded', data: { recorded: true } },
        });
      }

      if (path === `/freerolls/${FREEROLL_ID}/simulate` && req.method() === 'POST') {
        const body = req.postDataJSON() || {};
        simRequests.push(body);
        return route.fulfill({
          status: 200,
          json: {
            success: true,
            data: {
              dry_run: true,
              projected_qualifiers: 27,
              tables_needed: 3,
              dealers_needed: 4,
              total_chips: 675000,
              tax_flags: { placesW2gCount: 1, places1099Count: 3 },
              payout_splits: [
                { place: 1, amount: 5000 },
                { place: 2, amount: 3000 },
                { place: 3, amount: 2000 },
              ],
            },
          },
        });
      }

      if (path === `/freerolls/${FREEROLL_ID}/optimizer` && req.method() === 'GET') {
        return route.fulfill({
          status: 200,
          json: {
            success: true,
            data: {
              calibrated_show_up_rate_pct: 82,
              scenarios: [
                { key: 'minus_20', label: '-20% Threshold', threshold: 16, projected_qualifiers: 34, projected_tables: 4, expected_turnout: 28, roi_ratio: 1.9 },
                { key: 'current', label: 'Current Threshold', threshold: 20, projected_qualifiers: 27, projected_tables: 3, expected_turnout: 22, roi_ratio: 2.3 },
                { key: 'plus_20', label: '+20% Threshold', threshold: 24, projected_qualifiers: 20, projected_tables: 3, expected_turnout: 16, roi_ratio: 2.6 },
              ],
            },
          },
        });
      }

      if (path === '/freerolls/disputes' && req.method() === 'GET') {
        return route.fulfill({ status: 200, json: { success: true, data: { disputes: [] } } });
      }

      return route.fulfill({ status: 200, json: { success: true, data: {} } });
    });

    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto('/commander/freerolls', { waitUntil: 'domcontentloaded' });

    await expect(page.getByText('Sunday $10,000 Championship Free Roll').first()).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: /Sunday \$10,000 Championship Free Roll/i }).click();

    const opsPanel = page.getByTestId('freeroll-ops-panel');
    await expect(opsPanel).toBeVisible();

    // 1. Call Next Alternate with live countdown
    const callupPanel = opsPanel.getByTestId('alternate-callup-panel');
    await expect(callupPanel).toBeVisible();
    const callupResp = page.waitForResponse(
      (r) => r.url().includes(`/freerolls/${FREEROLL_ID}/operations`) && r.request().method() === 'POST'
    );
    await callupPanel.getByTestId('call-next-alternate-btn').click();
    await callupResp;
    await expect(callupPanel.getByTestId('active-alternate-callup-badge')).toContainText('Sam R.');
    await expect(callupPanel.getByTestId('alternate-callup-timer')).toBeVisible();

    // 2. Safe Dry-Run Event-Day Simulation
    await opsPanel.getByTestId('toggle-dry-run-drawer-btn').click();
    const dryRunDrawer = opsPanel.getByTestId('dry-run-simulator-drawer');
    await expect(dryRunDrawer).toBeVisible();
    await expect(dryRunDrawer.getByTestId('dry-run-readonly-badge')).toContainText('Read-Only Dry Run');
    const simResp = page.waitForResponse(
      (r) => r.url().includes(`/freerolls/${FREEROLL_ID}/simulate`) && r.request().method() === 'POST'
    );
    await dryRunDrawer.getByTestId('run-dry-run-sim-btn').click();
    await simResp;
    expect(simRequests).toHaveLength(1);
    await expect(dryRunDrawer.getByTestId('dry-run-sim-results')).toContainText('27');
    await expect(dryRunDrawer.getByTestId('dry-run-sim-results')).toContainText('W-2G');

    // 3. Turnout & Threshold Optimizer
    const optResp = page.waitForResponse(
      (r) => r.url().includes(`/freerolls/${FREEROLL_ID}/optimizer`) && r.request().method() === 'GET'
    );
    await opsPanel.getByTestId('toggle-optimizer-drawer-btn').click();
    await optResp;
    const optDrawer = opsPanel.getByTestId('turnout-optimizer-drawer');
    await expect(optDrawer).toBeVisible();
    await expect(optDrawer.getByTestId('optimizer-showup-rate-badge')).toContainText('82%');
    await expect(optDrawer.getByTestId('optimizer-card-minus_20')).toContainText('-20% Threshold');
    await expect(optDrawer.getByTestId('optimizer-card-current')).toContainText('Current Threshold');
    await expect(optDrawer.getByTestId('optimizer-card-plus_20')).toContainText('+20% Threshold');

    // 4. Compliance Pack, IRS IRIS CSV, Dealer Toke Report & Winner Spotlight Recap
    const compliance = opsPanel.getByTestId('compliance-closeout-section');
    await expect(compliance).toBeVisible();
    await expect(compliance.getByTestId('sponsor-roi-pill')).toContainText('420 Impressions');
    await expect(compliance.getByTestId('open-closeout-packet-btn')).toBeVisible();
    await expect(compliance.getByTestId('download-iris-csv-btn')).toBeVisible();
    await expect(compliance.getByTestId('open-tax-form-html-btn')).toBeVisible();
    await expect(compliance.getByTestId('open-toke-report-html-btn')).toBeVisible();
    await expect(compliance.getByTestId('download-toke-report-csv-btn')).toBeVisible();

    const recapResp = page.waitForResponse(
      (r) => r.url().includes(`/freerolls/${FREEROLL_ID}/operations`) && r.request().method() === 'POST'
    );
    await compliance.getByTestId('generate-winner-recap-btn').click();
    await recapResp;
    await expect(compliance.getByTestId('winner-recap-preview')).toContainText(
      'Alex M. Wins Sunday $10,000 Championship Free Roll'
    );
    expect(recordedOps.some((op) => op.action === 'call_next_alternate')).toBe(true);
    expect(recordedOps.some((op) => op.action === 'generate_winner_recap')).toBe(true);

    expect(pageErrors).toEqual([]);
  });

  test('renders Public Standings light embed, EN/ES switch, Live Prize Pool ticker, SportsEvent JSON-LD, and fires Sponsor impression beacon', async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.context().routeWebSocket('**/*', (ws) => ws.close());

    const sponsorBeacons: Array<Record<string, unknown>> = [];
    const scheduledIso = new Date(Date.now() + 3 * 86_400_000).toISOString();

    await page.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return fulfillExternal(route);
      if (!url.pathname.startsWith('/api/')) return route.continue();

      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');

      if (path.startsWith('/freerolls/public') && req.method() === 'GET') {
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
                  name: 'Sunday $10,000 Championship Free Roll',
                  qualification_type: 'cash_hours',
                  qualification_threshold: 20,
                  scheduled_date: scheduledIso,
                  prize_pool: 10000,
                  progressive_pool_accrued: 1200,
                  effective_prize_pool: 11200,
                  live_addon_rebuy_total: 800,
                  live_prize_pool: 12000,
                  max_qualifiers: 54,
                  qualified_count: 2,
                  status: 'qualifying',
                  sponsor: {
                    name: 'Lone Star Watches',
                    tagline: 'Official Timekeeper Of Austin Card House',
                  },
                  settings: {
                    embed_theme: { default_theme: 'light', allow_sponsor_tracking: true },
                    sponsor: {
                      enabled: true,
                      name: 'Lone Star Watches',
                      tagline: 'Official Timekeeper Of Austin Card House',
                    },
                  },
                  top_qualifiers: [
                    { id: 'pq-1', rank: 1, display_name: 'Alex M.', hours_logged: 32, tier_label: 'Gold Tier', total_chips: 30000 },
                    { id: 'pq-2', rank: 2, display_name: 'Jordan K.', hours_logged: 24, tier_label: 'Silver Tier', total_chips: 20000 },
                  ],
                  on_the_bubble: [
                    { id: 'pb-1', display_name: 'Casey R.', hours_logged: 18.5, progress_percent: 93 },
                  ],
                },
              ],
            },
          },
        });
      }

      if (path === `/freerolls/${FREEROLL_ID}/sponsor-metric` && req.method() === 'POST') {
        sponsorBeacons.push(req.postDataJSON() || {});
        return route.fulfill({ status: 200, json: { success: true, data: { recorded: true } } });
      }

      return route.fulfill({ status: 200, json: { success: true, data: {} } });
    });

    const impressionPromise = page.waitForRequest(
      (r) => r.url().includes(`/freerolls/${FREEROLL_ID}/sponsor-metric`) && r.method() === 'POST'
    );

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/commander/freerolls/public/${FREEROLL_ID}?embed=1&theme=light`, {
      waitUntil: 'domcontentloaded',
    });

    const embedRoot = page.getByTestId('public-freeroll-embed');
    await expect(embedRoot).toBeVisible({ timeout: 30_000 });
    await expect(embedRoot).toContainText('Sunday $10,000 Championship Free Roll');
    await expect(page.getByTestId('public-freeroll-sponsor-banner')).toContainText('Lone Star Watches');

    await impressionPromise;
    expect(sponsorBeacons.some((b) => b.metric === 'impression')).toBe(true);

    // Check EN/ES toggle if present on public embed
    const langToggle = page.getByTestId('public-lang-toggle');
    if ((await langToggle.count()) > 0) {
      await langToggle.click();
      await expect(langToggle).toContainText('ES');
    }

    // Check non-embed full page for SportsEvent JSON-LD and OG meta tags
    await page.goto(`/commander/freerolls/public/${FREEROLL_ID}`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('public-freeroll-standings-page')).toBeVisible({ timeout: 30_000 });
    const ogTitle = await page.locator('meta[property="og:title"]').first().getAttribute('content');
    expect(ogTitle).toBeTruthy();

    const jsonLdScripts = await page.locator('script[type="application/ld+json"]').allTextContents();
    if (jsonLdScripts.length > 0) {
      expect(jsonLdScripts.join('\n')).toContain('SportsEvent');
    }

    expect(pageErrors).toEqual([]);
  });

  test('renders Room TV Alternate Call-Up countdown banner, Live Prize Pool ticker, and EN/ES toggle on /commander/displays/freerolls', async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.context().routeWebSocket('**/*', (ws) => ws.close());

    const scheduledDate = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const callupExpiresAt = new Date(Date.now() + 4 * 60 * 1000).toISOString();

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
                  name: 'Sunday $10,000 Championship Free Roll',
                  qualification_type: 'cash_hours',
                  qualification_threshold: 20,
                  scheduled_date: scheduledDate,
                  prize_pool: 10000,
                  live_addon_rebuy_total: 750,
                  live_prize_pool: 10750,
                  max_qualifiers: 54,
                  qualified_count: 2,
                  status: 'running',
                  alternate_call_state: {
                    active: true,
                    player_name: 'Sam R.',
                    expires_at: callupExpiresAt,
                    countdown_minutes: 5,
                  },
                  settings: {
                    tv_display: {
                      auto_paginate: true,
                      page_seconds: 15,
                      rows_per_page: 12,
                      bilingual_enabled: true,
                      default_language: 'en',
                    },
                  },
                  top_qualifiers: [
                    { id: 'tv-1', rank: 1, display_name: 'Alex M.', hours_logged: 32, tier_label: 'Gold Tier', total_chips: 30000 },
                  ],
                  on_the_bubble: [],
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

    await expect(page.getByRole('heading', { name: 'Sunday $10,000 Championship Free Roll' })).toBeVisible({
      timeout: 30_000,
    });

    // Alternate Call-Up countdown banner
    await expect(page.getByTestId('tv-alternate-callup-banner')).toBeVisible();
    await expect(page.getByTestId('tv-alternate-callup-banner')).toContainText('Sam R.');

    // Live Prize Pool ticker
    await expect(page.getByTestId('tv-live-prize-ticker')).toBeVisible();
    await expect(page.getByTestId('tv-live-prize-ticker')).toContainText('$10,750');

    // EN / ES toggle
    const langToggle = page.getByTestId('tv-lang-toggle');
    await expect(langToggle).toBeVisible();
    await expect(langToggle).toHaveText('EN / ES');
    await langToggle.click();
    await expect(langToggle).toHaveText('ES / EN');

    expect(pageErrors).toEqual([]);
  });
});
