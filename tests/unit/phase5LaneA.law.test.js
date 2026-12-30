/**
 * PHASE-5 LANE A FORENSIC REGRESSION LAWS (LAW-RC34 — LAW-RC39)
 *
 * Covers:
 *   - LAW-RC34 (P5-01): Sandbox venues (`poker_venues.is_sandbox = true`) excluded from cage_exceptions & exception-watch
 *   - LAW-RC35 (P5-04): Duration-weighted 8-shard Playwright CI rebalancing (zero drops, balanced weights)
 *   - LAW-RC36 (P5-05): Live Probe & Cron Health read-only API + System Info strip
 *   - LAW-RC37 (P5-06): Last 3 >275 kB routes cut below 220 kB + print-station & table-tablets modularization
 *   - LAW-RC38 (P5-08 + P5-07): cashierHardening NAME_IN_ADDRESS burn-down, tsconfig.strict.json expansion, vendor override burn-down
 *   - LAW-RC39 (P5-09): 1-tap Dim-Room High-Contrast / Large-Type Floor Mode + WCAG 2.1 AA contrast & 44px touch-target law
 */
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memoryDb';
import {
  assignShards,
  loadSpecList,
  specsForShard,
} from '../../scripts/ci/playwright-shard-files.mjs';
import {
  FLOOR_CONTRAST_STORAGE_KEY,
  FLOOR_CONTRAST_TOKENS,
  FLOOR_TEXT_STORAGE_KEY,
  STANDARD_COMMANDER_TOKENS,
  applyFloorTheme,
  contrastRatio,
  meetsWcagAA,
  readFloorTheme,
  toggleFloorMode,
} from '../../src/lib/commander/floorTheme';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const boundary = vi.hoisted(() => ({ client: null, staff: null }));
vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({ from: (...a) => boundary.client.from(...a) }),
}));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'test-service-key' }));
vi.mock('../../src/lib/commander/auth', () => ({ guardStaff: async () => boundary.staff }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 6 }),
}));

const { default: exceptionWatchHandler } = await import('../../pages/api/cashier/exception-watch');
const { cageExceptionFlagsForLog, readCageExceptionWatch } = await import('../../src/lib/commander/cageExceptionWatchRead');
const {
  default: probeHealthHandler,
  MONITORED_PROBE_JOBS,
  buildProbeHealthSummary,
} = await import('../../pages/api/admin/probe-health');

let reqSeq = 0;
function invokeApi(handler, { method = 'GET', query = {} } = {}) {
  const res = {
    statusCode: 0,
    body: null,
    headers: {},
    headersSent: false,
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; this.headersSent = true; return this; },
  };
  const req = {
    method,
    query,
    headers: {},
    socket: { remoteAddress: `10.55.${++reqSeq % 250}.1` },
  };
  return handler(req, res).then(() => res);
}

describe('LAW-RC34 (P5-01): Exclude sandbox venues from cage_exceptions & exception-watch', () => {
  const DAY = '2026-12-20';
  const at = (key, hh, mm = 0) => {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d, hh + 6, mm)).toISOString();
  };
  let rowId = 100;
  const voidRow = (venueId, over = {}) => ({
    id: ++rowId,
    venue_id: venueId,
    type: 'buy_in',
    amount: 100,
    notes: '',
    payment_method: 'cash',
    processed_by: 'A',
    voided_by: 'A',
    voided_at: at(DAY, 20, 5),
    void_reason: 'Cashier Probe Void',
    created_at: at(DAY, 20),
    ...over,
  });

  beforeEach(() => {
    boundary.staff = { id: 'M1', venue_id: 3712, role: 'manager' };
  });

  it('cageExceptionFlagsForLog excludes poker_venues.is_sandbox = true (e.g. Venue 3712) while keeping real venue flags', async () => {
    const now = new Date(at('2026-12-21', 12));
    const mem = createMemoryDb({
      poker_venues: [
        { id: 3712, name: 'Cashier Probe', is_sandbox: true },
        { id: 7, name: 'Live Poker Club', is_sandbox: false },
      ],
      commander_cash_transactions: [
        ...Array.from({ length: 6 }, () => voidRow(3712)),
        ...Array.from({ length: 5 }, () => voidRow(7)),
      ],
      commander_staff: [{ id: 'A', venue_id: 7, display_name: 'Alex' }],
      commander_venue_settings: [{ venue_id: 7 }, { venue_id: 3712 }],
    });

    const out = await cageExceptionFlagsForLog(mem.client, { now: now.getTime() });
    expect(out.ok).toBe(true);
    expect(out.sandbox_venues_excluded).toEqual([3712]);
    expect(out.venues_checked).toBe(1);
    expect(out.flags.length).toBeGreaterThan(0);
    expect(out.flags.every((f) => Number(f.venue_id) === 7)).toBe(true);
    expect(out.flags.some((f) => Number(f.venue_id) === 3712)).toBe(false);
  });

  it('GET /api/cashier/exception-watch returns sandbox_excluded=true and 0 findings for a sandbox venue', async () => {
    const mem = createMemoryDb({
      poker_venues: [{ id: 3712, name: 'Cashier Probe', is_sandbox: true }],
      commander_cash_transactions: Array.from({ length: 6 }, () => voidRow(3712)),
      commander_staff: [{ id: 'A', venue_id: 3712, display_name: 'Probe Bot' }],
      commander_venue_settings: [{ venue_id: 3712 }],
    });
    boundary.client = mem.client;

    const res = await invokeApi(exceptionWatchHandler, { query: { venue_id: '3712', date: DAY } });
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.sandbox_excluded).toBe(true);
    expect(res.body.data.findings).toEqual([]);
  });

  it('readCageExceptionWatch fails closed (throws -> 503) if poker_venues cannot be read', async () => {
    const mem = createMemoryDb({
      poker_venues: [],
      commander_cash_transactions: [],
      commander_staff: [],
      commander_venue_settings: [],
    });
    mem.failTables = { poker_venues: true };
    boundary.client = mem.client;

    await expect(
      readCageExceptionWatch(mem.client, 3712, DAY, { timeZone: 'America/Chicago', rolloverHour: 6 })
    ).rejects.toThrow();
    const res = await invokeApi(exceptionWatchHandler, { query: { venue_id: '3712', date: DAY } });
    expect(res.statusCode).toBe(503);
    expect(res.body.error.code).toBe('READ_FAILED');
  });
});

describe('LAW-RC35 (P5-04): Duration-weighted 8-shard Playwright CI rebalancing', () => {
  it('assigns every spec in scripts/ci/browser-specs.txt to exactly 1 of 8 shards with zero drops and balanced weights', () => {
    const allSpecs = loadSpecList();
    expect(allSpecs.length).toBeGreaterThan(50);

    const shards = assignShards(allSpecs, 8);
    expect(shards).toHaveLength(8);

    const seen = new Map();
    for (const shard of shards) {
      expect(shard.specs.length).toBeGreaterThan(0);
      for (const spec of shard.specs) {
        seen.set(spec, (seen.get(spec) || 0) + 1);
      }
    }

    // Every spec assigned to exactly 1 shard, zero drops, zero duplicates.
    expect(seen.size).toBe(allSpecs.length);
    for (const spec of allSpecs) {
      expect(seen.get(spec), spec).toBe(1);
    }

    // Balanced weights: spread between heaviest and lightest shard <= 15%.
    const weights = shards.map((s) => s.weight);
    const maxW = Math.max(...weights);
    const minW = Math.min(...weights);
    expect((maxW - minW) / minW).toBeLessThanOrEqual(0.15);

    // Heavy soak & enterprise specs are spread across distinct shards (no clumping).
    const heavySpecs = [
      'tests/e2e/tv-soak.spec.ts',
      'tests/e2e/tv-soak-b.spec.ts',
      'tests/e2e/tv-soak-c.spec.ts',
      'tests/e2e/tv-soak-d.spec.ts',
      'tests/e2e/phase4-enterprise-surfaces.spec.ts',
    ];
    const heavyShards = new Set(
      heavySpecs.map((h) => shards.find((s) => s.specs.includes(h))?.shard)
    );
    expect(heavyShards.size).toBe(heavySpecs.length);

    // specsForShard matches assignShards deterministically.
    for (let i = 1; i <= 8; i += 1) {
      expect(specsForShard(allSpecs, i, 8)).toEqual(shards[i - 1].specs);
    }
  });

  it('.github/workflows/ci.yml wires playwright-shard-files.mjs into the 8-shard browser job', () => {
    const ci = read('.github/workflows/ci.yml');
    expect(ci).toContain('node scripts/ci/playwright-shard-files.mjs --shard="${{ matrix.shard }}" --total=8');
  });
});

describe('LAW-RC36 (P5-05): Live Probe & Cron Health read-only API and System Info strip', () => {
  beforeEach(() => {
    boundary.staff = { id: 'M1', venue_id: 7, role: 'manager' };
  });

  it('monitors all 9 required Commander probes and evaluates healthy, failed, stale and never_run states', () => {
    expect(MONITORED_PROBE_JOBS.map((j) => j.key)).toEqual([
      'login-bridge-probe',
      'cashier-probe',
      'cage-reconciliation',
      'telemetry-retention',
      'credential-expiry-watch',
      'tournament-watch/live',
      'tournament-watch/money',
      'floor-call-alerts',
      'tournament-alerts',
    ]);

    const nowMs = Date.parse('2026-12-28T18:00:00.000Z');
    const summary = buildProbeHealthSummary([
      { job_name: '/commander/internal/login-bridge-probe', status: 'success', started_at: '2026-12-28T17:55:00.000Z', duration_ms: 420 },
      { job_name: '/commander/internal/cashier-probe', status: 'error', started_at: '2026-12-28T17:50:00.000Z', error: 'drawer mismatch' },
      { job_name: '/commander/internal/floor-call-alerts', status: 'success', started_at: '2026-12-28T14:00:00.000Z', duration_ms: 150 },
    ], nowMs);

    expect(summary.total).toBe(9);
    expect(summary.healthy_count).toBe(1);
    expect(summary.failed_count).toBe(1);
    expect(summary.stale_count).toBe(1);
    expect(summary.never_run_count).toBe(6);
  });

  it('enforces GET-only, MANAGER_ROLES, private no-store cache, and 503 on DB read error', async () => {
    const mem = createMemoryDb({
      cron_execution_log: [
        { id: 1, job_name: '/commander/internal/login-bridge-probe', status: 'success', started_at: new Date().toISOString(), duration_ms: 210, error: null },
      ],
    });
    boundary.client = mem.client;

    const okRes = await invokeApi(probeHealthHandler);
    expect(okRes.statusCode).toBe(200);
    expect(okRes.headers['Cache-Control']).toBe('private, no-store');
    expect(okRes.body.success).toBe(true);
    expect(okRes.body.data.total).toBe(9);

    const postRes = await invokeApi(probeHealthHandler, { method: 'POST' });
    expect(postRes.statusCode).toBe(405);

    boundary.staff = { id: 'D1', venue_id: 7, role: 'dealer' };
    const forbidRes = await invokeApi(probeHealthHandler);
    expect(forbidRes.statusCode).toBe(403);

    boundary.staff = { id: 'M1', venue_id: 7, role: 'manager' };
    mem.failTables = { cron_execution_log: true };
    const failRes = await invokeApi(probeHealthHandler);
    expect(failRes.statusCode).toBe(503);
    expect(failRes.body.error.code).toBe('READ_FAILED');
  });

  it('ProbeHealthStrip is dynamically wired into pages/commander/system-info.js', () => {
    const page = read('pages/commander/system-info.js');
    expect(page).toContain("import('../../src/components/commander/ProbeHealthStrip')");
    expect(page).toContain('<ProbeHealthStrip />');
    const strip = read('src/components/commander/ProbeHealthStrip.jsx');
    expect(strip).toContain('/api/commander/admin/probe-health');
    expect(strip).toContain('min-h-[44px]');
  });
});

describe('LAW-RC37 (P5-06): Route budgets cut below 220 kB & monolith modularization', () => {
  it('tightens the last 3 >275 kB routes below 220 kB in scripts/ci/first-load-budget.json', () => {
    const { budgets } = JSON.parse(read('scripts/ci/first-load-budget.json'));
    expect(budgets['/commander/tournaments/[id]/clock-display']).toBeLessThan(220);
    expect(budgets['/commander/td/[tournamentId]/clock']).toBeLessThan(220);
    expect(budgets['/commander/dealer/[tableNumber]']).toBeLessThan(220);
  });

  it('print-station.js and table-tablets.js load extracted reusable sub-components', () => {
    expect(read('pages/commander/print-station.js')).toContain("import('../../src/components/commander/print/PrintStationQuickModals')");
    expect(read('pages/commander/table-tablets.js')).toContain("../../src/components/commander/tablets/TableTabletsActiveGrids");
  });
});

describe('LAW-RC38 (P5-08 & P5-07): Ratchet burn-downs, strict TypeScript expansion & vendor shim', () => {
  it('burns down NAME_IN_ADDRESS_CEILING <= 1 and removes name query params from KioskAccountPanel & MemberLeagueBadges', () => {
    const law = read('tests/unit/cashierHardening.law.test.js');
    const match = /const NAME_IN_ADDRESS_CEILING = (\d+);/.exec(law);
    expect(match).not.toBeNull();
    expect(Number(match[1])).toBeLessThanOrEqual(1);
    expect(read('src/components/commander/kiosk/KioskAccountPanel.jsx')).not.toContain("qs.set('name'");
    expect(read('src/components/commander/leagues/MemberLeagueBadges.jsx')).not.toContain("qs.set('name'");
  });

  it('expands tsconfig.strict.json to include >= 30 entries including probe-health.js and floorTheme.js', () => {
    const cfg = JSON.parse(read('tsconfig.strict.json'));
    expect(cfg.compilerOptions.checkJs).toBe(true);
    expect(cfg.compilerOptions.strict).toBe(true);
    expect(cfg.include.length).toBeGreaterThanOrEqual(30);
    expect(cfg.include).toContain('pages/api/admin/probe-health.js');
    expect(cfg.include).toContain('src/lib/commander/floorTheme.js');
  });

  it('syncs commander-shared v0.1.12 tournamentAutoBreak and preserves local KDS reroute hook', () => {
    const { overrides } = JSON.parse(read('scripts/ci/vendor-local-overrides.json'));
    // <= 12: 11 baseline overrides + src/lib/commander/twilio.js (Phase 11 Club JAQK 24/7 Demo SMS quarantine).
    expect(overrides.length).toBeLessThanOrEqual(12);
    expect(read('vendor/commander-shared/src/lib/commander/tournamentAutoBreak.js')).toContain('buildAutoBreakMovePatch');
    expect(read('src/lib/commander/tournamentAutoBreak.js')).toContain(
      "export * from '@smarter-poker/commander-shared/lib/commander/tournamentAutoBreak';"
    );
    expect(read('src/lib/commander/tournamentAutoBreak.js')).toContain('rerouteOpenServiceRequestsOnSeatMove');
  });
});

describe('LAW-RC39 (P5-09): Dim-Room High-Contrast Floor Mode & WCAG 2.1 AA Law', () => {
  it('meets WCAG 2.1 AA (>= 4.5:1 normal text, >= 3.0:1 UI/large) across all High-Contrast & Standard tokens', () => {
    const hc = FLOOR_CONTRAST_TOKENS;
    const surfaces = [hc.bg, hc.surface, hc.surface2];
    for (const bg of surfaces) {
      expect(contrastRatio(hc.text, bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(hc.muted, bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(hc.subtle, bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(hc.danger, bg)).toBeGreaterThanOrEqual(4.5);
      expect(meetsWcagAA(hc.text, bg)).toBe(true);
    }
    // Primary button white-on-accent must meet >= 4.5:1 AA normal text.
    expect(contrastRatio(hc.accentText, hc.accent)).toBeGreaterThanOrEqual(4.5);
    // High-contrast borders must meet >= 3.0:1 AA non-text UI contrast.
    expect(contrastRatio(hc.border, hc.bg)).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio(hc.border, hc.surface)).toBeGreaterThanOrEqual(3.0);
    expect(meetsWcagAA(hc.border, hc.surface, { largeText: true })).toBe(true);

    // Standard Commander palette text tokens must also meet >= 4.5:1 AA.
    const std = STANDARD_COMMANDER_TOKENS;
    expect(contrastRatio(std.text, std.bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(std.muted, std.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(std.subtle, std.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(std.accentText, std.accent)).toBeGreaterThanOrEqual(4.5);

    // Touch targets >= 44px.
    expect(hc.minTouchTargetPx).toBeGreaterThanOrEqual(44);
  });

  it('persists and toggles data-floor-contrast & data-floor-text safely, and is wired into CommanderLayout + globals.css', () => {
    // SSR-safe read when window is undefined in Node test env.
    expect(readFloorTheme()).toEqual({ highContrast: false, largeText: false });
    expect(applyFloorTheme({ highContrast: true, largeText: true })).toEqual({ highContrast: true, largeText: true });
    expect(toggleFloorMode({ highContrast: false, largeText: false })).toEqual({ highContrast: true, largeText: true });
    expect(toggleFloorMode({ highContrast: true, largeText: true })).toEqual({ highContrast: false, largeText: false });
    expect(FLOOR_CONTRAST_STORAGE_KEY).toBe('commander_floor_contrast');
    expect(FLOOR_TEXT_STORAGE_KEY).toBe('commander_floor_text');

    const css = read('styles/globals.css');
    expect(css).toContain(':root[data-floor-contrast="high"]');
    expect(css).toContain(':root[data-floor-text="large"]');
    expect(css).toContain('min-height: 44px;');

    const layout = read('src/components/commander/shared/CommanderLayout.jsx');
    expect(layout).toContain('data-testid="floor-mode-toggle"');
    expect(layout).toContain('min-h-[44px]');
    expect(layout).toContain('min-w-[44px]');
    expect(layout).toContain('toggleFloorMode');
  });
});
