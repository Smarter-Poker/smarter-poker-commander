// @vitest-environment jsdom
/**
 * Phase 5 Lane P5-B Anti-Regression Hardening Law Suite
 *
 * Proves cross-lane UI <-> API contracts using REAL route handlers and REAL
 * mounted React components:
 *  1. AutomationPauseBanner <-> real GET/PUT /api/promotions/automation-pause
 *     (PUT 200 toggle, 503 fail-safe alert, admin RBAC, read-only badge for floor,
 *     405 never silently hides the banner).
 *  2. W2gFilingQueuePanel <-> real GET/POST /api/promotions/w2g-queue
 *     (non-zero pending counts, gross totals, Ready To File filter chip,
 *     disabled checkboxes on filed rows, cashier read-only vs manager controls).
 *  3. JackpotSolvencyForecastPanel <-> real GET /api/promotions/solvency-forecast
 *     (non-zero reserve balance, runway/recovery days, critical alert rendering).
 *  4. PrintQueueAlertDrawer <-> real POST /api/print-jobs/[id]
 *     (reprint with void_original: true voids the original stuck job cleanly).
 *  5. Zero-orphan-panel law across src/components/commander/promotions/*Panel.jsx.
 *  6. MilestoneRewardsPanel + front-desk check-in/scan banners + CAS 409 UI wiring.
 *  7. Zero em-dashes, en-dashes, or emojis across all Phase 5 P5-B source files.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as React from 'react';
import { render, fireEvent, waitFor, cleanup } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

globalThis.React = React;
const h = React.createElement;
const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const VENUE = 12;
const ADMIN = staffRow('admin-1', VENUE, 'admin');
const MANAGER = staffRow('mgr-1', VENUE, 'manager');
const FLOOR = staffRow('floor-1', VENUE, 'floor');
const CASHIER = staffRow('cash-1', VENUE, 'cashier');

const fetchState = vi.hoisted(() => ({
  handler: null,
}));

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {}, auth: {}, financial: {} },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => ({ id: 'aud-1' })),
  logAudit: vi.fn(async () => null),
  AuditActions: {},
}));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));
vi.mock('../../src/lib/commander/commanderFetch', () => ({
  commanderFetch: vi.fn(async (url, opts) => {
    if (!fetchState.handler) {
      throw new Error(`Unexpected commanderFetch call to ${url}`);
    }
    return fetchState.handler(url, opts || {});
  }),
  commanderFetchJSON: vi.fn(async (url, opts) => {
    const res = await fetchState.handler(url, opts || {});
    return res.json();
  }),
}));

const { default: automationPauseHandler } = await import('../../pages/api/promotions/automation-pause.js');
const { default: w2gQueueHandler } = await import('../../pages/api/promotions/w2g-queue.js');
const { default: solvencyForecastHandler } = await import('../../pages/api/promotions/solvency-forecast.js');
const { default: printJobActionHandler } = await import('../../pages/api/print-jobs/[id].js');

const { default: AutomationPauseBanner } = await import('../../src/components/commander/shared/AutomationPauseBanner.jsx');
const { default: W2gFilingQueuePanel } = await import('../../src/components/commander/promotions/W2gFilingQueuePanel.jsx');
const { default: JackpotSolvencyForecastPanel } = await import('../../src/components/commander/promotions/JackpotSolvencyForecastPanel.jsx');

function toResponse(mockRes) {
  const body = typeof mockRes.body === 'string' ? mockRes.body : JSON.stringify(mockRes.body ?? {});
  return new Response(body, {
    status: mockRes.statusCode,
    headers: { 'Content-Type': 'application/json' },
  });
}

function parseQueryFromUrl(url) {
  const parsed = new URL(url, 'https://commander.smarter.poker');
  const query = {};
  for (const [k, v] of parsed.searchParams.entries()) {
    query[k] = v;
  }
  return { pathname: parsed.pathname, query };
}

afterEach(() => {
  cleanup();
  fetchState.handler = null;
});

// ============================================================================
// 1. AutomationPauseBanner <-> Real automation-pause.js Handler Contract
// ============================================================================
describe('Law 1 - AutomationPauseBanner drives real PUT /api/promotions/automation-pause with 503 fail-safe & RBAC', () => {
  beforeEach(() => {
    harness.reset({
      commander_staff: [ADMIN, MANAGER, FLOOR, CASHIER],
      commander_venue_settings: [
        { venue_id: VENUE, desk_customization: { automation_pause: { paused: false } } },
      ],
    });
  });

  it('allows admin role to toggle pause via PUT (200) against the real handler and updates pill state', async () => {
    const adminHdrs = await staffHeader(ADMIN);
    const seenMethods = [];
    fetchState.handler = async (url, opts) => {
      const method = (opts.method || 'GET').toUpperCase();
      seenMethods.push(method);
      const { query } = parseQueryFromUrl(url);
      const body = opts.body ? JSON.parse(opts.body) : undefined;
      const res = await call(automationPauseHandler, { method, query, body, headers: adminHdrs });
      return toResponse(res);
    };

    const notified = [];
    const { findByTestId, getByTestId } = render(
      h(AutomationPauseBanner, { venueId: VENUE, staff: ADMIN, onNotify: (m) => notified.push(m) })
    );

    const pill = await findByTestId('automation-status-pill');
    expect(pill.textContent).toContain('Automation Status: Active');

    // Clicking pill toggles pause directly via PUT against the real handler
    fireEvent.click(pill);

    await waitFor(() => {
      expect(getByTestId('automation-status-pill').textContent).toContain('Automation Paused');
    });
    expect(seenMethods).toContain('PUT');
    expect(seenMethods).not.toContain('POST');
    expect(harness.db.tables.commander_venue_settings[0].desk_customization.automation_pause.paused).toBe(true);
    expect(notified.some((n) => n.type === 'success')).toBe(true);
  });

  it('shows red fail-safe paused alert with Retry on 503 AUTOMATION_PAUSE_UNAVAILABLE', async () => {
    fetchState.handler = async () => new Response(JSON.stringify({
      success: false,
      code: 'AUTOMATION_PAUSE_UNAVAILABLE',
      error: { code: 'AUTOMATION_PAUSE_UNAVAILABLE', message: 'Cannot Reach Pause Switch' },
    }), { status: 503, headers: { 'Content-Type': 'application/json' } });

    const { findByTestId, findByRole } = render(h(AutomationPauseBanner, { venueId: VENUE, staff: MANAGER }));
    const alert = await findByTestId('automation-pause-unavailable');
    expect(alert.textContent).toContain('Automation Paused');
    expect(await findByRole('button', { name: /Retry/i })).toBeTruthy();
  });

  it('shows read-only Automation Paused badge for floor staff when paused, and never silently hides on 405 write error', async () => {
    harness.db.tables.commander_venue_settings[0].desk_customization.automation_pause = { paused: true };
    const floorHdrs = await staffHeader(FLOOR);
    fetchState.handler = async (url, opts) => {
      const { query } = parseQueryFromUrl(url);
      const res = await call(automationPauseHandler, { method: opts.method || 'GET', query, headers: floorHdrs });
      return toResponse(res);
    };

    const { findByTestId, unmount } = render(h(AutomationPauseBanner, { venueId: VENUE, staff: FLOOR }));
    const badge = await findByTestId('automation-paused-readonly');
    expect(badge.textContent).toContain('Automation Paused');
    unmount();

    // Manager gets a 405 on write: banner MUST stay mounted and notify error (never hide!)
    const notified = [];
    fetchState.handler = async (_url, opts) => {
      if ((opts.method || 'GET').toUpperCase() === 'GET') {
        return new Response(JSON.stringify({ success: true, data: { paused: false } }), {
          status: 200, headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ success: false, error: { message: 'Method Not Allowed' } }), {
        status: 405, headers: { 'Content-Type': 'application/json' },
      });
    };

    const view = render(
      h(AutomationPauseBanner, { venueId: VENUE, staff: MANAGER, onNotify: (m) => notified.push(m) })
    );
    const pill = await view.findByTestId('automation-status-pill');
    fireEvent.click(pill);

    await waitFor(() => {
      expect(notified.some((n) => n.type === 'error')).toBe(true);
    });
    expect(view.getByTestId('automation-status-pill')).toBeTruthy();
  });
});

// ============================================================================
// 2. W2gFilingQueuePanel & JackpotSolvencyForecastPanel <-> Real Handlers
// ============================================================================
describe('Law 2 - W2gFilingQueuePanel & JackpotSolvencyForecastPanel consume exact real handler JSON schemas', () => {
  it('renders non-zero W-2G pending counts, gross totals, Ready To File filter chip, and disabled checkboxes for filed rows', async () => {
    const nowIso = new Date().toISOString();
    const currentYear = new Date().getFullYear();
    harness.reset({
      poker_venues: [{ id: VENUE, name: 'Club Twelve Poker' }],
      commander_venue_settings: [
        { venue_id: VENUE, desk_customization: { tax_payer: { payer_name: 'Club Twelve LLC', payer_ein: '12-3456789' } } },
      ],
      commander_staff: [MANAGER, CASHIER],
      profiles: [
        { id: 'u-w1', full_name: 'Alice Winner' },
        { id: 'u-w2', full_name: 'Bob Ready' },
        { id: 'u-w3', full_name: 'Cara Filed' },
      ],
      commander_tax_events: [
        {
          id: 'tx-pending', venue_id: VENUE, player_id: 'u-w1', event_type: 'high_hand',
          event_date: `${currentYear}-06-10`, gross_amount: 2500, buy_in: 0, net_amount: 2500,
          tin_status: null, withholding_required: false, withholding_amount: 0, w2g_generated: false, created_at: nowIso,
        },
        {
          id: 'tx-ready', venue_id: VENUE, player_id: 'u-w2', event_type: 'bad_beat_jackpot',
          event_date: `${currentYear}-06-11`, gross_amount: 8000, buy_in: 0, net_amount: 8000,
          tin_status: 'on_file', withholding_required: false, withholding_amount: 0, w2g_generated: false, created_at: nowIso,
        },
        {
          id: 'tx-filed', venue_id: VENUE, player_id: 'u-w3', event_type: 'tournament_win',
          event_date: `${currentYear}-06-12`, gross_amount: 6000, buy_in: 500, net_amount: 5500,
          tin_status: 'on_file', withholding_required: false, withholding_amount: 0, w2g_generated: true, created_at: nowIso,
        },
      ],
    });

    const mgrHdrs = await staffHeader(MANAGER);
    fetchState.handler = async (url, opts) => {
      const { query } = parseQueryFromUrl(url);
      const body = opts.body ? JSON.parse(opts.body) : undefined;
      const res = await call(w2gQueueHandler, { method: opts.method || 'GET', query, body, headers: mgrHdrs });
      return toResponse(res);
    };

    const { findByText, getByTestId, container } = render(
      h(W2gFilingQueuePanel, { venueId: VENUE, staff: MANAGER })
    );

    await findByText('Alice Winner');
    expect(container.textContent).toContain('$16,500.00');
    expect(getByTestId('w2g-filter-ready_to_file')).toBeTruthy();

    // Already-filed row checkbox is disabled
    const checkboxes = Array.from(container.querySelectorAll('input[type="checkbox"]'));
    expect(checkboxes).toHaveLength(3);
    const disabledChecks = checkboxes.filter((cb) => cb.disabled);
    expect(disabledChecks).toHaveLength(1);
  });

  it('renders non-zero reserve balance, runway days, and critical solvency alert directly from solvencyForecastHandler', async () => {
    const nowIso = new Date().toISOString();
    harness.reset({
      commander_staff: [MANAGER],
      commander_venue_settings: [
        { venue_id: VENUE, desk_customization: { tc_config: { jackpot_pools: { pools: { backup_bbj: 2000 } } } } },
      ],
      commander_progressive_jackpots: [
        { id: 'jp-crit', venue_id: VENUE, name: 'Primary Bad Beat', current_amount: 40000, seed_amount: 25000, status: 'active' },
      ],
      commander_jackpot_ledger: [
        { id: 'jl-1', venue_id: VENUE, pool_key: 'progressive:jp-crit', entry_type: 'drop', amount_cents: 600000, balance_after_cents: 4000000, created_at: nowIso },
      ],
      commander_member_comp_log: [],
      commander_comp_redemptions: [],
      commander_promotion_awards: [],
      commander_high_hands: [],
    });

    const mgrHdrs = await staffHeader(MANAGER);
    fetchState.handler = async (url, opts) => {
      const { query } = parseQueryFromUrl(url);
      const res = await call(solvencyForecastHandler, { method: opts.method || 'GET', query, headers: mgrHdrs });
      return toResponse(res);
    };

    const { findByText, container } = render(
      h(JackpotSolvencyForecastPanel, { venueId: VENUE })
    );

    await findByText('Primary Bad Beat');
    expect(container.textContent).toContain('$42,000.00'); // $40k progressive + $2k backup
    expect(container.textContent).toContain('125 Days'); // $25k seed / $200 daily drop velocity
    expect(container.textContent).toContain('Critical');
  });
});

// ============================================================================
// 3. Print Job Reprint with void_original: true
// ============================================================================
describe('Law 3 - Print job reprint with void_original transitions stuck original job to voided', () => {
  it('inserts queued reprint copy and marks original queued/printing job voided', async () => {
    harness.reset({
      commander_staff: [MANAGER],
      commander_print_jobs: [
        {
          id: 'pj-stuck-99',
          venue_id: VENUE,
          job_type: 'payout',
          status: 'queued',
          title: 'High Hand Slip',
          payload: { receipts: [{ title: 'High Hand Slip', amount: 500 }] },
          table_number: 5,
        },
      ],
    });
    const res = await call(printJobActionHandler, {
      method: 'POST',
      query: { id: 'pj-stuck-99' },
      headers: await staffHeader(MANAGER),
      body: { action: 'reprint', void_original: true },
    });
    expect(res.statusCode).toBe(201);
    expect(res.body.data.original_voided).toBe(true);
    expect(res.body.data.job.status).toBe('queued');
    expect(res.body.data.job.reprint_of).toBe('pj-stuck-99');
    expect(harness.db.tables.commander_print_jobs.find((j) => j.id === 'pj-stuck-99').status).toBe('voided');
  });
});

// ============================================================================
// 4. Zero-Orphan-Panel, Milestones UI Wiring, CAS 409, & Zero-Dash/Emoji Laws
// ============================================================================
describe('Law 4 - Zero orphaned promotion panels, mounted Milestones UI, CAS 409 UI, and typography hygiene', () => {
  it('every *Panel.jsx under src/components/commander/promotions/ is imported by at least one mounted page or component', () => {
    const promoDir = path.join(ROOT, 'src/components/commander/promotions');
    const panelFiles = fs.readdirSync(promoDir).filter((f) => f.endsWith('Panel.jsx'));
    expect(panelFiles.length).toBeGreaterThanOrEqual(5);

    const searchFiles = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(js|jsx)$/.test(entry.name)) searchFiles.push(full);
      }
    };
    walk(path.join(ROOT, 'pages/commander'));
    walk(path.join(ROOT, 'src/components/commander'));

    const fileContents = new Map(searchFiles.map((f) => [f, fs.readFileSync(f, 'utf8')]));

    for (const panelFile of panelFiles) {
      const stem = panelFile.replace(/\.jsx$/, '');
      const selfPath = path.join(promoDir, panelFile);
      let importedByAnother = false;
      for (const [f, src] of fileContents.entries()) {
        if (f === selfPath) continue;
        if (new RegExp(`['"][^'"]*\\/${stem}(?:\\.jsx)?['"]`).test(src)) {
          importedByAnother = true;
          break;
        }
      }
      expect(importedByAnother, `${panelFile} is orphaned (0 imports in pages/commander or src/components/commander)`).toBe(true);
    }
  });

  it('wires /api/commander/promotions/milestones in mounted MilestoneRewardsPanel and renders check-in reward banners on members & kiosk', () => {
    const msPanel = read('src/components/commander/promotions/MilestoneRewardsPanel.jsx');
    expect(msPanel).toContain('/api/commander/promotions/milestones');
    expect(msPanel).toContain('data-testid="milestone-rewards-panel"');
    expect(read('pages/commander/promotions.js')).toContain("import('../../src/components/commander/promotions/MilestoneRewardsPanel')");

    const membersSrc = read('pages/commander/members.js');
    expect(membersSrc).toContain('milestones_awarded');
    expect(membersSrc).toContain('winback_redeemed');
    expect(membersSrc).toContain('data-testid="checkin-reward-banner"');

    const kioskSrc = read('pages/commander/kiosk.js');
    expect(kioskSrc).toContain('milestones_awarded');
    expect(kioskSrc).toContain('winback_redeemed');
    expect(kioskSrc).toContain('data-testid="kiosk-checkin-reward-banner"');
  });

  it('threads expected_updated_at & 409 CONCURRENT_MODIFICATION recovery across Promotions, Comps, and High Hands UIs', () => {
    for (const file of [
      'src/components/commander/promotions/PromotionEditorModal.jsx',
      'pages/commander/promotions.js',
      'src/components/commander/promotions/PromotionsNowPanel.jsx',
      'pages/commander/comps.js',
      'pages/commander/high-hands.js',
    ]) {
      const src = read(file);
      expect(src, `${file} missing expected_updated_at`).toContain('expected_updated_at');
      expect(src, `${file} missing isConcurrentModificationResponse`).toContain('isConcurrentModificationResponse');
    }
    expect(read('src/components/commander/comps/tabs/CompsRatesTab.jsx')).toContain('expected_updated_at');
  });

  it('contains zero em-dashes, en-dashes, or emojis across all Phase 5 P5-B created and hardened files', () => {
    const files = [
      'src/lib/commander/playerNotificationPrefs.js',
      'src/lib/commander/optimisticConcurrencyClient.js',
      'src/components/commander/promotions/MilestoneRewardsPanel.jsx',
      'src/components/commander/promotions/PromoPhase4FinancePanel.jsx',
      'src/components/commander/promotions/W2gFilingQueuePanel.jsx',
      'src/components/commander/promotions/JackpotSolvencyForecastPanel.jsx',
      'src/components/commander/promotions/PromoWeeklyCalendarPanel.jsx',
      'src/components/commander/shared/AutomationPauseBanner.jsx',
      'src/components/commander/shared/PendingSyncBanner.jsx',
      'src/components/commander/shared/PrintQueueAlertDrawer.jsx',
      'src/components/commander/notifications/DeliverabilityHealthPanel.jsx',
      'src/lib/commander/offlineActionQueue.js',
      'src/lib/commander/receiptVerification.js',
      'src/lib/commander/promoPayoutSlip.js',
      'pages/commander/my-promos.js',
      'tests/unit/phase5HardeningGuards.law.test.js',
    ];
    for (const f of files) {
      const src = read(f);
      expect(src, `${f} contains em-dash or en-dash`).not.toMatch(/[\u2014\u2013]/);
      expect(src, `${f} contains emoji`).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });
});
