/**
 * Wave I — Ecosystem, Scale, Migration & A11y Law & Unit Test Suite (2026-12-02)
 *
 * Verifies every Wave I deliverable and pins permanent zero-regression laws:
 *  1. Zero-PII Public Embed Feed & World Hub Live Snapshot (`sanitizePublicEmbedPayload`,
 *     `buildVenueLiveSnapshot`, `pages/api/public/embed-feed.js`, `venue-live-snapshot.js`,
 *     `pages/commander/displays/embed.js`, and `pages/commander/qr-code.js`)
 *  2. Auto-Renew Memberships & Escrow Private Table Reservations (`buildAutoRenewConfig`,
 *     `validatePrivateBooking`, staff auth/venue-scope/no-store API contracts, lazy
 *     `next/dynamic` wiring in `tables.js` and `membership-plans.js`)
 *  3. First-Party Live Ops Telemetry (`summarizeOpsTelemetry`, admin/owner auth, and
 *     zero-third-party-SDK law across `pages/api/admin/telemetry.js` and `admin/index.js`)
 *  4. Dedicated Ledger SQL Migration Explicit-Access Law
 *     (`supabase/migrations/20261202_commander_dedicated_ledgers.sql`)
 *  5. 40-Table Peak Friday Benchmark (`computeLatencyStats`, `buildPeakLoadPlan`,
 *     `runDryBenchmark`) & Full Lifecycle Playwright E2E Spec coverage
 *  6. Global Wave I #SMARTERDESIGN, A11y (icon-only button labels), ApiShape,
 *     zero-emoji, and zero-native-dialog hygiene laws
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import { sanitizePublicEmbedPayload } from '../../pages/api/public/embed-feed.js';
import { buildVenueLiveSnapshot } from '../../pages/api/public/venue-live-snapshot.js';
import { buildAutoRenewConfig } from '../../pages/api/memberships/auto-renew.js';
import { validatePrivateBooking } from '../../pages/api/tables/private-booking.js';
import { summarizeOpsTelemetry } from '../../pages/api/admin/telemetry.js';
import {
  computeLatencyStats,
  buildPeakLoadPlan,
  runDryBenchmark,
} from '../../scripts/benchmark-peak-friday.mjs';
import { auditMigration } from '../../scripts/ci/check-explicit-table-access.mjs';

const ROOT = join(__dirname, '..', '..');
const read = (relPath) => readFileSync(join(ROOT, relPath), 'utf8');

const WAVE_I_PUBLIC_API_FILES = [
  'pages/api/public/embed-feed.js',
  'pages/api/public/venue-live-snapshot.js',
];

const WAVE_I_STAFF_API_FILES = [
  'pages/api/memberships/auto-renew.js',
  'pages/api/tables/private-booking.js',
  'pages/api/admin/telemetry.js',
];

const WAVE_I_NEW_UI_FILES = [
  'pages/commander/displays/embed.js',
  'src/components/commander/tables/PrivateTableBookingModal.jsx',
];

const WAVE_I_MODIFIED_UI_FILES = [
  'pages/commander/qr-code.js',
  'pages/commander/membership-plans.js',
  'pages/commander/tables.js',
  'pages/commander/admin/index.js',
];

const WAVE_I_TOOLING_FILES = [
  'scripts/benchmark-peak-friday.mjs',
  'tests/e2e/commander-full-lifecycle.spec.ts',
];

const ALL_WAVE_I_CODE_FILES = [
  ...WAVE_I_PUBLIC_API_FILES,
  ...WAVE_I_STAFF_API_FILES,
  ...WAVE_I_NEW_UI_FILES,
  ...WAVE_I_MODIFIED_UI_FILES,
  ...WAVE_I_TOOLING_FILES,
];

function collectObjectKeys(value, out = new Set()) {
  if (Array.isArray(value)) {
    for (const item of value) collectObjectKeys(item, out);
  } else if (value && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      out.add(key.toLowerCase());
      collectObjectKeys(nested, out);
    }
  }
  return out;
}

/**
 * Extract `<button ...>...</button>` blocks from JSX source and verify each button
 * has either an explicit accessible name attribute (`aria-label`, `aria-labelledby`,
 * `title`) or visible label text/expression outside icon tags.
 */
function findUnlabelledButtonsInJsx(source) {
  const findings = [];
  const buttonRe = /<button\b([^>]*)>([\s\S]*?)<\/button>/g;
  let match;
  while ((match = buttonRe.exec(source)) !== null) {
    const attrs = match[1] || '';
    const inner = match[2] || '';
    const hasAccessibleAttr = /\b(?:aria-label|aria-labelledby|title)\s*=/.test(attrs);
    if (hasAccessibleAttr) continue;

    // Strip self-closing icon/component tags and JSX comments, then inspect remaining text/expressions
    const withoutSelfClosingTags = inner
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
      .replace(/<[A-Z][A-Za-z0-9_]*\b[^>]*\/>/g, '')
      .replace(/<\/?(?:span|div|strong|em|small)\b[^>]*>/g, '')
      .trim();

    const hasVisibleText = /[A-Za-z0-9]/.test(withoutSelfClosingTags);
    if (!hasVisibleText) {
      findings.push(match[0].slice(0, 120).replace(/\s+/g, ' '));
    }
  }
  return findings;
}

describe('Wave I.1 — Zero-PII Public Embed Feed & World Hub Live Snapshot', () => {
  const PII_KEYS = [
    'email',
    'player_email',
    'phone',
    'player_phone',
    'member_number',
    'dob',
    'date_of_birth',
    'address',
    'street_address',
    'player_name',
    'last_name',
    'staff_id',
    'private_notes',
    'ssn',
  ];

  it('sanitizePublicEmbedPayload ALWAYS strips email, phone, member_number, dob, address, and player_name while preserving live room metrics', () => {
    const dirtyInput = {
      venue: {
        id: 42,
        name: 'Austin Card House',
        city: 'Austin',
        state: 'TX',
        logo_url: 'https://smarter.poker/logo.png',
        timezone: 'America/Chicago',
        email: 'owner@austincardhouse.example',
        phone: '512-555-0199',
        address: '742 Evergreen Terrace',
        staff_id: 'staff-secret-01',
      },
      games: [
        {
          id: 'g-1',
          game_type: 'nlh',
          stakes: '$1/$3',
          status: 'running',
          current_players: 7,
          max_players: 9,
          min_buyin: 100,
          max_buyin: 500,
          is_must_move: false,
          player_name: 'Alice SecretPlayer',
          email: 'alice@example.com',
          phone: '512-555-0101',
          member_number: 'MEM-1001',
          dob: '1988-03-14',
          address: '101 Hidden Ln',
        },
        {
          id: 'g-2',
          game_type: 'plo',
          stakes: '$2/$5',
          status: 'running',
          current_players: 9,
          max_players: 9,
          min_buyin: 300,
          max_buyin: 1500,
        },
        {
          id: 'g-closed',
          game_type: 'nlh',
          stakes: '$1/$2',
          status: 'closed',
          current_players: 0,
          max_players: 9,
        },
      ],
      waitlist: [
        {
          id: 'w-1',
          game_type: 'NLH',
          stakes: '$1/$3',
          status: 'waiting',
          estimated_wait_minutes: 15,
          player_name: 'Bob Hidden',
          player_phone: '512-555-0102',
          phone: '512-555-0102',
          email: 'bob@example.com',
          member_number: 'MEM-2002',
          dob: '1990-07-04',
          address: '202 Secret Ave',
        },
        {
          id: 'w-2',
          game_type: 'PLO',
          stakes: '$5/$10',
          status: 'waiting',
          estimated_wait_minutes: 25,
          player_name: 'Cara Hidden',
          last_name: 'Secret',
          ssn: '123-45-6789',
        },
        {
          id: 'w-seated',
          game_type: 'NLH',
          stakes: '$1/$3',
          status: 'seated',
          player_name: 'Seated Player',
        },
      ],
      tournaments: [
        {
          id: 't-1',
          name: 'Friday Night Freezeout',
          tournament_type: 'freezeout',
          variant: 'NLH',
          status: 'registration',
          buyin_amount: 200,
          buyin_fee: 40,
          guaranteed_pool: 10000,
          starting_chips: 25000,
          scheduled_start: '2026-12-02T19:00:00Z',
          current_entries: 45,
          players_remaining: 45,
          late_reg_open: true,
          email: 'td@example.com',
          phone: '512-555-0190',
          staff_id: 'td-99',
        },
      ],
      promotions: [
        {
          id: 'p-1',
          name: 'Hourly High Hand',
          description: 'Qualifying Aces Full Or Better',
          promotion_type: 'high_hand',
          prize_type: 'cash',
          prize_value: 500,
          prize_description: '$500 Hourly',
          is_featured: true,
          status: 'active',
          player_name: 'Winner SecretName',
          member_number: 'MEM-9999',
        },
        {
          id: 'p-inactive',
          name: 'Retired Promo',
          status: 'ended',
        },
      ],
      updatedAt: '2026-12-02T18:00:00.000Z',
    };

    const clean = sanitizePublicEmbedPayload(dirtyInput);
    const keys = collectObjectKeys(clean);
    const serialized = JSON.stringify(clean);

    for (const piiKey of PII_KEYS) {
      expect(keys.has(piiKey), `forbidden PII key "${piiKey}" leaked into embed payload`).toBe(false);
    }
    for (const secretValue of [
      'owner@austincardhouse.example',
      'alice@example.com',
      'bob@example.com',
      'td@example.com',
      '512-555-0199',
      '512-555-0101',
      '512-555-0102',
      'MEM-1001',
      'MEM-2002',
      'MEM-9999',
      '1988-03-14',
      '1990-07-04',
      '742 Evergreen Terrace',
      '101 Hidden Ln',
      'Alice SecretPlayer',
      'Bob Hidden',
      'Cara Hidden',
      'Winner SecretName',
      '123-45-6789',
      'staff-secret-01',
    ]) {
      expect(serialized, `secret PII value "${secretValue}" leaked into embed payload`).not.toContain(secretValue);
    }

    expect(clean.venue).toEqual({
      id: 42,
      name: 'Austin Card House',
      city: 'Austin',
      state: 'TX',
      logo_url: 'https://smarter.poker/logo.png',
      timezone: 'America/Chicago',
    });
    expect(clean.summary).toEqual({
      tables_running: 2,
      open_seats: 2,
      total_waiting: 2,
      active_tournaments: 1,
      active_promotions: 1,
    });
    expect(clean.cash_games).toHaveLength(3); // $1/$3 NLH, $2/$5 PLO, + interest-only $5/$10 PLO
    expect(clean.promotions).toHaveLength(1);
    expect(clean.updated_at).toBe('2026-12-02T18:00:00.000Z');
  });

  it('buildVenueLiveSnapshot produces compact zero-PII counts and prioritizes live tournaments', () => {
    const snapshot = buildVenueLiveSnapshot({
      venue: { id: 7, name: 'Lone Star Poker', email: 'secret@venue.test', phone: '555-1234' },
      games: [
        { id: '1', game_type: 'NLH', stakes: '$1/$2', status: 'running', current_players: 6, max_players: 9, player_name: 'Hidden' },
        { id: '2', game_type: 'NLH', stakes: '$1/$2', status: 'running', current_players: 8, max_players: 9 },
      ],
      waitlist: [
        { id: 'w1', game_type: 'NLH', stakes: '$1/$2', status: 'waiting', player_name: 'Waiter One', phone: '555-0001' },
        { id: 'w2', game_type: 'PLO', stakes: '$2/$5', status: 'waiting', email: 'waiter@test.com' },
      ],
      tournaments: [
        { id: 't-sched', name: 'Evening Deepstack', status: 'scheduled', buyin_amount: 150, buyin_fee: 30, scheduled_start: '2026-12-02T22:00:00Z' },
        { id: 't-live', name: 'Afternoon Turbo', status: 'running', buyin_amount: 100, buyin_fee: 20, current_entries: 64, players_remaining: 18, scheduled_start: '2026-12-02T16:00:00Z' },
      ],
      updatedAt: '2026-12-02T18:30:00.000Z',
    });

    const keys = collectObjectKeys(snapshot);
    for (const piiKey of PII_KEYS) {
      expect(keys.has(piiKey), `forbidden PII key "${piiKey}" leaked into snapshot`).toBe(false);
    }
    expect(snapshot.venue_id).toBe(7);
    expect(snapshot.tables_running).toBe(2);
    expect(snapshot.seats_open).toBe(4);
    expect(snapshot.total_waiting).toBe(2);
    expect(snapshot.games_summary).toHaveLength(2);
    expect(snapshot.next_tournament?.id).toBe('t-live');
    expect(snapshot.updated_at).toBe('2026-12-02T18:30:00.000Z');
  });

  it('public embed-feed and venue-live-snapshot API routes enforce // Auth: PUBLIC, rate limit, public cache headers, and zero PII column selects', () => {
    const forbiddenColumns = /\b(?:email|phone|member_number|dob|date_of_birth|street_address|player_name)\b/i;
    for (const route of WAVE_I_PUBLIC_API_FILES) {
      const src = read(route);
      expect(src, `${route} missing // Auth: PUBLIC comment`).toMatch(/\/\/\s*Auth:\s*PUBLIC/);
      // embed-feed applies its card-room cap (src/lib/requestPace/publicRoomBudget.mjs, LOAD-MODEL-CARD-ROOM-1).
      expect(src, `${route} missing applyRateLimit`).toMatch(/applyRateLimit\(req, res, LIMITS\.read\)|applyRateLimit\(counted\.request, res, counted\.limit\)/);
      expect(src, `${route} missing public SWR Cache-Control`).toContain(
        "res.setHeader('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=30')"
      );
      expect(src, `${route} missing reportApiError`).toContain('reportApiError(err, req)');
      expect(src, `${route} missing lookupOutcome`).toContain('lookupOutcome(');
      expect(src, `${route} missing sendLookupFailure`).toContain('sendLookupFailure(');

      const selectMatches = [...src.matchAll(/\.select\(\s*['"`]([^'"`]+)['"`]\s*\)/g)];
      expect(selectMatches.length, `${route} must declare explicit .select() allowlists`).toBeGreaterThanOrEqual(4);
      for (const m of selectMatches) {
        expect(m[1], `${route} select "${m[1]}" must not request PII columns`).not.toMatch(forbiddenColumns);
        expect(m[1].trim(), `${route} must not use SELECT *`).not.toBe('*');
      }
    }
  });

  it('pages/commander/displays/embed.js is registered headerless, polls embed-feed safely, and qr-code.js provides embed iframe generator', () => {
    const embedSrc = read('pages/commander/displays/embed.js');
    expect(embedSrc).toContain('/api/commander/public/embed-feed?venue_id=');
    expect(embedSrc).toContain('commanderFetch');
    expect(embedSrc).toContain('apiData(json)');
    expect(embedSrc).toContain('asArray(');
    expect(embedSrc).toContain('document.hidden');
    expect(embedSrc).toContain('visibilitychange');
    expect(embedSrc).toContain('AbortController');
    expect(embedSrc).toContain('useClientNow');

    const sdLawSrc = read('tests/unit/smarterdesign.law.test.js');
    expect(sdLawSrc).toContain("'/commander/displays/embed'");

    const qrSrc = read('pages/commander/qr-code.js');
    expect(qrSrc).toContain('export function buildEmbedUrl(');
    expect(qrSrc).toContain('export function buildEmbedIframeSnippet(');
    expect(qrSrc).toContain('https://commander.smarter.poker/commander/displays/embed?venue_id=');
    expect(qrSrc).toContain('Live Website Embed Generator');
    expect(qrSrc).toContain('Compact Mode');
    expect(qrSrc).toContain('<iframe src="${url}"');
    expect(qrSrc).toContain('aria-label="Toggle Compact Mode"');
    expect(qrSrc).toContain('aria-label="Copy Embed URL"');
    expect(qrSrc).toContain('aria-label="Copy Embed Code"');
  });
});

describe('Wave I.2 — Auto-Renew Memberships & Escrow Private Table Reservations', () => {
  it('buildAutoRenewConfig computes cadence, defaults, clamped grace/reminder bounds, and self-renewal portal path', () => {
    const monthly = buildAutoRenewConfig(
      { id: 'plan-1', venue_id: 19, tier: 'monthly', name: 'VIP Monthly', auto_renew_enabled: true },
      undefined
    );
    expect(monthly).toEqual({
      plan_id: 'plan-1',
      tier: 'monthly',
      plan_name: 'VIP Monthly',
      billing_cycle: 'monthly',
      cadence_days: 30,
      cadence_label: 'Monthly',
      auto_renew_enabled: true,
      grace_period_days: 7,
      reminder_days_before: 5,
      self_renewal_path: '/commander/kiosk?venue=19&mode=renew&plan=plan-1',
    });

    const yearlyClamped = buildAutoRenewConfig(
      {
        id: 'plan-yr',
        venue_id: 8,
        tier: 'monthly',
        auto_renew_enabled: false,
        grace_period_days: 999,
        reminder_days_before: -12,
      },
      'yearly'
    );
    expect(yearlyClamped.billing_cycle).toBe('yearly');
    expect(yearlyClamped.cadence_days).toBe(365);
    expect(yearlyClamped.grace_period_days).toBe(60);
    expect(yearlyClamped.reminder_days_before).toBe(0);
    expect(yearlyClamped.self_renewal_path).toBe('/commander/kiosk?venue=8&mode=renew&plan=plan-yr');

    const daily = buildAutoRenewConfig({ tier: 'daily' });
    expect(daily.cadence_days).toBe(1);
    expect(daily.grace_period_days).toBe(1);
    expect(daily.reminder_days_before).toBe(0);
    expect(daily.self_renewal_path).toBe('/commander/kiosk?mode=renew&plan=daily');
  });

  it('validatePrivateBooking normalizes valid escrow reservations and rejects invalid inputs', () => {
    const ok = validatePrivateBooking({
      tableNumber: 12,
      hostName: '  VIP   Host Name  ',
      seatCount: 9,
      depositAmount: 500.556,
      startTime: '2026-12-03T02:00:00Z',
    });
    expect(ok.valid).toBe(true);
    expect(ok.errors).toEqual([]);
    expect(ok.normalized).toEqual({
      tableNumber: 12,
      hostName: 'VIP Host Name',
      seatCount: 9,
      depositAmount: 500.56,
      startTime: '2026-12-03T02:00:00.000Z',
    });

    const bad = validatePrivateBooking({
      tableNumber: 0,
      hostName: 'A',
      seatCount: 15,
      depositAmount: -100,
      startTime: 'not-a-date',
    });
    expect(bad.valid).toBe(false);
    expect(bad.normalized).toBeNull();
    expect(bad.errors.length).toBe(5);
  });

  it('pages/api/memberships/auto-renew.js and pages/api/tables/private-booking.js enforce staff auth, venue scope, rate limits, audit logs, and private no-store headers', () => {
    for (const route of ['pages/api/memberships/auto-renew.js', 'pages/api/tables/private-booking.js']) {
      const src = read(route);
      expect(src, `${route} missing Cache-Control private, no-store`).toContain(
        "res.setHeader('Cache-Control', 'private, no-store')"
      );
      expect(src, `${route} missing guardStaff`).toContain('guardStaff(req, res)');
      expect(src, `${route} missing guardWriteStaff`).toContain('guardWriteStaff(req, res)');
      expect(src, `${route} missing denyCrossVenue`).toContain('denyCrossVenue(res, staff');
      expect(src, `${route} missing LIMITS.read`).toContain('applyRateLimit(req, res, LIMITS.read)');
      expect(src, `${route} missing LIMITS.write`).toContain('applyRateLimit(req, res, LIMITS.write)');
      expect(src, `${route} missing reportApiError`).toContain('reportApiError(err, req)');
      expect(src, `${route} missing commander_audit_logs insert`).toContain("from('commander_audit_logs').insert");
    }
  });

  it('tables.js lazy-loads AddTableModal with integrated Private Table booking and membership-plans.js wires auto-renew modal + SVG QR', () => {
    const tablesSrc = read('pages/commander/tables.js');
    expect(tablesSrc).toMatch(
      /const AddTableModal = dynamic\(\s*\(\) => import\(['"][^'"]*AddTableModal['"]\),\s*\{\s*ssr:\s*false\s*\}/
    );
    expect(tablesSrc).toContain('<AddTableModal');
    const addModalSrc = read('src/components/commander/tables/AddTableModal.jsx');
    expect(addModalSrc).toContain('Private Table');
    expect(addModalSrc).toContain('/api/commander/tables/private-booking');
    expect(addModalSrc).toContain('Rule Tags');

    const plansSrc = read('pages/commander/membership-plans.js');
    expect(plansSrc).toContain('/api/commander/memberships/auto-renew');
    expect(plansSrc).toContain('Auto-Renew & Self-Renewal QR');
    expect(plansSrc).toContain('buildSelfRenewalQrCells');
    expect(plansSrc).toContain('commanderFetch');
    expect(plansSrc).toContain('apiData(');
  });
});

describe('Wave I.3 — First-Party Live Ops Telemetry & Zero-Third-Party-SDK Law', () => {
  it('summarizeOpsTelemetry computes fleet uptime, error/security counts, venue totals, and bounded 0..100 health score', () => {
    const nowIso = new Date().toISOString();
    const staleIso = new Date(Date.now() - 20 * 60 * 1000).toISOString();

    const healthy = summarizeOpsTelemetry({
      auditLogs: [{ status: 'success', action_category: 'settings', action: 'update_room' }],
      devices: [
        { id: 'd1', is_online: true },
        { id: 'd2', last_heartbeat: nowIso },
      ],
      venues: [
        { id: 1, is_active: true, commander_enabled: true, room_open: true },
        { id: 2, is_active: true, commander_enabled: true, room_open: false },
      ],
    });
    expect(healthy.system_health_score).toBe(100);
    expect(healthy.health_status).toBe('Healthy');
    expect(healthy.fleet_uptime_pct).toBe(100);
    expect(healthy.online_devices).toBe(2);
    expect(healthy.offline_devices).toBe(0);
    expect(healthy.active_venues).toBe(2);
    expect(healthy.open_rooms).toBe(1);
    expect(healthy.zero_external_sdk).toBe(true);
    expect(healthy.telemetry_source).toBe('First-Party Postgres');

    const degraded = summarizeOpsTelemetry({
      auditLogs: [
        { status: 'error', action_category: 'cashier', action: 'void_failed' },
        { status: 'success', error_message: 'Timeout', action_category: 'table', action: 'sync' },
        { status: 'success', action_category: 'security', action: 'coalition_alert' },
        { status: 'failed', action_category: 'auth', action: 'pin_login_denied' },
      ],
      devices: [
        { id: 'd1', is_online: true },
        { id: 'd2', is_online: false },
        { id: 'd3', last_heartbeat: staleIso },
        { id: 'd4', last_heartbeat: nowIso },
      ],
      venues: [{ id: 1, is_active: true, commander_enabled: true, room_open: true }],
    });
    expect(degraded.fleet_uptime_pct).toBe(50);
    expect(degraded.online_devices).toBe(2);
    expect(degraded.offline_devices).toBe(2);
    expect(degraded.error_event_count).toBe(3);
    expect(degraded.security_event_count).toBe(2);
    expect(degraded.system_health_score).toBeGreaterThanOrEqual(0);
    expect(degraded.system_health_score).toBeLessThan(85);
    expect(['Degraded', 'Critical']).toContain(degraded.health_status);

    // Extreme flood stays cleanly clamped at 0..100
    const flood = summarizeOpsTelemetry({
      auditLogs: Array.from({ length: 50 }, () => ({
        status: 'error',
        action_category: 'security',
        action: 'unauthorized_attempt',
      })),
      devices: [{ id: 'd1', is_online: false }],
      venues: [],
    });
    expect(flood.system_health_score).toBe(0);
    expect(flood.health_status).toBe('Critical');
  });

  it('pages/api/admin/telemetry.js enforces admin/owner auth, scope, rate limit, no-store, and ZERO third-party monitoring SDKs', () => {
    const apiSrc = read('pages/api/admin/telemetry.js');
    expect(apiSrc).toContain("res.setHeader('Cache-Control', 'private, no-store')");
    expect(apiSrc).toContain('guardStaff(req, res)');
    expect(apiSrc).toContain('ALLOWED_ADMIN_ROLES');
    expect(apiSrc).toContain('resolveAdminScope(req, res, supabase, { staff })');
    expect(apiSrc).toContain('applyRateLimit(req, res, LIMITS.read)');
    expect(apiSrc).toContain('reportApiError(err, req)');

    const adminUiSrc = read('pages/commander/admin/index.js');
    expect(adminUiSrc).toContain('/api/commander/admin/telemetry');
    expect(adminUiSrc).toContain('First-Party Live Ops Telemetry');
    expect(adminUiSrc).toContain('Zero-External-SDK Compliance');

    const THIRD_PARTY_SDK_RE = /\b(?:sentry|datadog|bugsnag|logrocket|newrelic)\b/gi;
    expect(apiSrc.match(THIRD_PARTY_SDK_RE)).toBeNull();
    expect(adminUiSrc.match(THIRD_PARTY_SDK_RE)).toBeNull();
  });
});

describe('Wave I.4 — Dedicated Ledger SQL Migration Explicit-Access Law', () => {
  const MIGRATION_PATH = 'supabase/migrations/20261202_commander_dedicated_ledgers.sql';
  const TABLES = [
    'public.commander_player_boxes',
    'public.commander_jackpot_ledger',
    'public.commander_satellite_tickets',
    'public.commander_display_takeovers',
  ];

  it('migration creates all 4 dedicated ledger tables idempotently, enables RLS, revokes PUBLIC/anon/authenticated, grants service_role, and passes auditMigration', () => {
    expect(existsSync(join(ROOT, MIGRATION_PATH)), `${MIGRATION_PATH} missing`).toBe(true);
    const sql = read(MIGRATION_PATH);

    expect(auditMigration(sql), 'explicit table access audit must report 0 findings').toEqual([]);

    for (const table of TABLES) {
      const escaped = table.replace('.', '\\.');
      expect(sql, `${table} must use CREATE TABLE IF NOT EXISTS`).toMatch(
        new RegExp(`CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS\\s+${escaped}\\b`, 'i')
      );
      expect(sql, `${table} must create at least one idempotent index`).toMatch(
        new RegExp(`CREATE\\s+INDEX\\s+IF\\s+NOT\\s+EXISTS\\s+[a-z0-9_]+\\s+ON\\s+${escaped}\\b`, 'i')
      );
      expect(sql, `${table} must enable Row Level Security`).toMatch(
        new RegExp(`ALTER\\s+TABLE\\s+${escaped}\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY\\s*;`, 'i')
      );
      expect(sql, `${table} must REVOKE ALL from PUBLIC, anon, authenticated`).toMatch(
        new RegExp(`REVOKE\\s+ALL\\s+ON\\s+TABLE\\s+${escaped}\\s+FROM\\s+PUBLIC\\s*,\\s*anon\\s*,\\s*authenticated`, 'i')
      );
      expect(sql, `${table} must GRANT ALL to service_role`).toMatch(
        new RegExp(`GRANT\\s+ALL\\s+ON\\s+TABLE\\s+${escaped}\\s+TO\\s+service_role\\s*;`, 'i')
      );
    }
  });
});

describe('Wave I.5 — 40-Table Peak Friday Benchmark & Full Lifecycle E2E Spec', () => {
  it('computeLatencyStats computes accurate min/max/mean/p50/p95/p99 and handles empty/invalid samples', () => {
    expect(computeLatencyStats([])).toEqual({
      count: 0, min: 0, max: 0, mean: 0, p50: 0, p95: 0, p99: 0,
    });
    expect(computeLatencyStats(null)).toEqual({
      count: 0, min: 0, max: 0, mean: 0, p50: 0, p95: 0, p99: 0,
    });

    const hundred = Array.from({ length: 100 }, (_, i) => 100 - i); // unsorted 100..1
    const stats = computeLatencyStats([...hundred, -5, Number.NaN, Number.POSITIVE_INFINITY]);
    expect(stats).toEqual({
      count: 100,
      min: 1,
      max: 100,
      mean: 50.5,
      p50: 50,
      p95: 95,
      p99: 99,
    });
  });

  it('runDryBenchmark executes a 40-table / 360-player peak plan with zero network egress and passing SLOs', async () => {
    const plan = buildPeakLoadPlan({ tables: 40, players: 360, waves: 3, chaos: true });
    expect(plan.tables).toBe(40);
    expect(plan.players).toBe(360);
    expect(plan.totalRequests).toBeGreaterThan(200);

    const report = await runDryBenchmark(plan);
    expect(report.mode).toBe('dry-run');
    expect(report.passed).toBe(true);
    expect(report.overall.errorCount).toBe(0);
    expect(report.overall.requests).toBe(plan.totalRequests);
    expect(Object.keys(report.endpoints).sort()).toEqual([
      'embed_feed',
      'health',
      'venue_live_snapshot',
    ]);
  });

  it('tests/e2e/commander-full-lifecycle.spec.ts exists and covers embed, cashier-customer, health, public APIs, and 390px mobile overflow checks', () => {
    const specPath = 'tests/e2e/commander-full-lifecycle.spec.ts';
    expect(existsSync(join(ROOT, specPath)), `${specPath} missing`).toBe(true);
    const spec = read(specPath);
    expect(spec).toContain('/commander/displays/embed');
    expect(spec).toContain('/commander/displays/cashier-customer');
    expect(spec).toContain('/api/health');
    expect(spec).toContain('/api/commander/public/embed-feed');
    expect(spec).toContain('/api/commander/public/venue-live-snapshot');
    expect(spec).toContain('width: 390');
    expect(spec).toContain('scrollWidth');
    expect(spec).toContain('innerWidth');
    expect(spec).toContain('auditVisibleButtons');
    expect(spec).toContain('aria-label');
  });
});

describe('Wave I.6 — Global #SMARTERDESIGN, A11y & Hygiene Laws', () => {
  const PROHIBITED_HEX = new RegExp(
    '#(?:' +
      ['F59E0B', 'F97316', 'A855F7', 'D97706', 'EAB308', '1877F2', 'B0B3B8', '3A3B3C', '242526', '18191A'].join('|') +
      ')\\b',
    'gi'
  );
  const RAW_JSON_DATA = /\bjson\.data(?:\?\.|\.)[A-Za-z_]/g;
  const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu;
  const NATIVE_DIALOG_RE = /(?<![.\w])(?:alert|confirm|prompt)\(|\bwindow\.(?:alert|confirm|prompt)\(/g;

  it('all Wave I files exist and contain ZERO prohibited #SMARTERDESIGN hex colors', () => {
    const hits = [];
    for (const file of ALL_WAVE_I_CODE_FILES) {
      expect(existsSync(join(ROOT, file)), `${file} missing`).toBe(true);
      const m = read(file).match(PROHIBITED_HEX);
      if (m) hits.push(`${file}: ${[...new Set(m)].join(', ')}`);
    }
    expect(hits).toEqual([]);
  });

  it('all Wave I files contain ZERO raw json.data field accesses', () => {
    const hits = [];
    for (const file of ALL_WAVE_I_CODE_FILES) {
      const m = read(file).match(RAW_JSON_DATA);
      if (m) hits.push(`${file}: ${m.join(', ')}`);
    }
    expect(hits).toEqual([]);
  });

  it('all Wave I files contain ZERO emoji characters and ZERO native alert/confirm/prompt calls', () => {
    const emojiHits = [];
    const dialogHits = [];
    for (const file of ALL_WAVE_I_CODE_FILES) {
      const src = read(file);
      const em = src.match(EMOJI_RE);
      if (em) emojiHits.push(`${file}: ${em.join(' ')}`);
      const dg = src.match(NATIVE_DIALOG_RE);
      if (dg) dialogHits.push(`${file}: ${dg.join(', ')}`);
    }
    expect(emojiHits).toEqual([]);
    expect(dialogHits).toEqual([]);
  });

  it('new Wave I client components use commanderFetch instead of raw browser fetch', () => {
    for (const file of WAVE_I_NEW_UI_FILES) {
      const src = read(file);
      expect(src, `${file} must import commanderFetch`).toContain('commanderFetch');
      expect(src, `${file} must not call raw fetch()`).not.toMatch(/(?<![.\w])fetch\(/);
    }
  });

  it('interactive icon-only buttons in new Wave I components include explicit aria-label or visible label text', () => {
    const unlabelled = [];
    for (const file of WAVE_I_NEW_UI_FILES) {
      const badButtons = findUnlabelledButtonsInJsx(read(file));
      for (const snippet of badButtons) {
        unlabelled.push(`${file}: ${snippet}`);
      }
    }
    expect(unlabelled).toEqual([]);

    // Also pin explicit aria-labels added to Wave I modals and generators
    expect(read('src/components/commander/tables/PrivateTableBookingModal.jsx')).toContain(
      'aria-label="Close Private Table Booking Modal"'
    );
    expect(read('pages/commander/membership-plans.js')).toContain('aria-label="Close Auto-Renew Modal"');
    expect(read('pages/commander/membership-plans.js')).toContain('aria-label="Member Self-Renewal QR Code"');
  });
});
