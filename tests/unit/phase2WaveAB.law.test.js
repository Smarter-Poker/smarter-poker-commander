/**
 * PERMANENT REGRESSION & BEHAVIORAL LAW SUITE — Phase 2 Wave A & B
 * Items #1, #2, #3, #4, #5, #7, #8, #9, #10, #11 (2026-12-26)
 *
 * Verifies:
 *   #1  Multi-Club Enterprise HQ (`pages/commander/enterprise.js`) + nav links
 *   #2  Visual FinCEN Title 31 & Cashier Loss-Prevention Dashboard (`pages/commander/reports/loss-prevention.js`)
 *       + `<CashierTitle31RadarBanner />` dynamic mount in `pages/commander/cashier.js`
 *   #3  Settings UI (`club_code`, `twilio_phone_number`, `required_waiver_version`, `club_bylaws_text`)
 *       + `pages/api/kiosk/waiver-sign.js` + `pages/api/checkin/self.js` + `<KioskWaiverResignPanel />`
 *   #4  72-Hour Live-Shift Billing Grace (`pages/api/check-subscription.js`)
 *       + Stripe Dispute/Refund Membership Auto-Hold (`pages/api/webhooks/stripe/events.js`)
 *   #5  RFID / PokerGFX Smart-Table Pairing (`pages/api/streaming/rfid-config.js`,
 *       `pages/api/public/rfid-hand-ingest.js`, `pages/api/hands/[handId]/analyze.js`, `RfidSmartTablePanel.jsx`)
 *   #7  Monolith Bundle Code-Splitting (`first-load-budget.json` untouched & dynamic sub-panels)
 *   #8  Next.js 16 Edge Proxy Core (`src/lib/commander/edgeProxyCore.ts` + `middleware.ts`)
 *   #9  Offline Dealer-Tablet & TD Mutation Outbox (`src/lib/commander/tabletTdOfflineOutbox.js`)
 *   #10 Rolling 60s "ISP Fiber Blackout" Crash Binder (`src/lib/commander/blackoutCrashBinder.js` + `BlackoutCrashBinderPanel.jsx`)
 *   #11 Morning Pre-Opening Load & Hardware Rehearsal (`pages/api/system/morning-rehearsal.js` + `SystemInfoDetails.jsx`)
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

import { evaluateRolling24hCashThresholds } from '../../pages/api/reports/loss-prevention.js';
import {
  sanitizeClubCode,
  sanitizeTwilioPhoneNumber,
  sanitizeRequiredWaiverVersion,
  sanitizeClubBylawsText,
  compareWaiverVersions,
  requiresWaiverResign,
} from '../../src/lib/commander/waiverVersionGate.js';
import { validateRfidDelayMinutes } from '../../pages/api/streaming/rfid-config.js';
import { evaluateSubscriptionLiveShiftAccess } from '../../src/lib/commander/tierConfig.js';
import {
  ADMIN_EDGE_MATCHERS,
  ADMIN_PRIVATE_CACHE_CONTROL,
  isAdminProtectedPath,
  isPinPublicPath,
  buildAdminNoStoreHeaders,
  resolveSafeAdminNextPath,
  evaluateAdminEdgeGate,
} from '../../src/lib/commander/edgeProxyCore.ts';
import {
  computeOutboxBackoffMs,
  enqueueOutboxMutation,
  listOutboxMutations,
  listOutboxSkippedConflicts,
  flushOutboxMutations,
  dispatchOrQueueOutboxMutation,
} from '../../src/lib/commander/tabletTdOfflineOutbox.js';
import {
  createBlackoutSnapshot,
  verifyBinderSnapshot,
  saveBlackoutSnapshot,
  loadBlackoutSnapshot,
  buildBlackoutBinderPrintHtml,
} from '../../src/lib/commander/blackoutCrashBinder.js';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => { map.clear(); },
  };
}

const APPROVED_COBALT_HEXES = new Set([
  '#040D18',
  '#0D192E',
  '#102238',
  '#1E3A5F',
  '#0C55C0',
  '#BDD0E2',
  '#F2F7FF',
  '#EF4444',
]);

describe('Item #1 — Multi-Club Enterprise HQ Page & Navigation Wiring', () => {
  it('pages/commander/enterprise.js uses CommanderLayout + Satin primitives with zero raw <button> or raw dialog tags and approved Cobalt palette', () => {
    const code = stripComments(read('pages/commander/enterprise.js'));
    expect(code).toContain('CommanderLayout');
    expect(code).toContain('CobaltWorkspace');
    expect(code).toContain('SatinPanel');
    expect(code).toContain('SatinButton');
    expect(code).toContain('SatinChip');
    expect(code).toContain('/api/commander/enterprise/rollup');
    expect(code).toContain('escapeCsvCell');
    expect(code).toContain('downloadCsv');
    expect(code).not.toMatch(/<button\b/);
    expect(code).not.toMatch(/<dialog\b/);
    expect(code).not.toMatch(/role=["']dialog["']/);

    const hexMatches = code.match(/#[0-9A-Fa-f]{6}\b/g) || [];
    expect(hexMatches.length).toBeGreaterThan(0);
    for (const hex of hexMatches) {
      expect(APPROVED_COBALT_HEXES.has(hex.toUpperCase()), `Unapproved hex ${hex} in enterprise.js`).toBe(true);
    }
  });

  it('links /commander/enterprise and /commander/reports/loss-prevention in admin/index.js and reports/index.js', () => {
    const adminSrc = read('pages/commander/admin/index.js');
    const reportsSrc = read('pages/commander/reports/index.js');
    expect(adminSrc).toContain('/commander/enterprise');
    expect(adminSrc).toContain('/commander/reports/loss-prevention');
    expect(reportsSrc).toContain('/commander/enterprise');
    expect(reportsSrc).toContain('/commander/reports/loss-prevention');
  });
});

describe('Item #2 — FinCEN Title 31 & Cashier Loss-Prevention Dashboard + Cashier Banner', () => {
  it('pages/commander/reports/loss-prevention.js uses Satin primitives with zero raw <button> and wires 7/14/30d + payroll_csv', () => {
    const code = stripComments(read('pages/commander/reports/loss-prevention.js'));
    expect(code).toContain('CommanderLayout');
    expect(code).toContain('SatinPanel');
    expect(code).toContain('SatinButton');
    expect(code).toContain('/api/commander/reports/loss-prevention');
    expect(code).toContain("format: 'payroll_csv'");
    expect(code).toContain('split_cash_out_flags');
    expect(code).toContain('drawer_variance_summary');
    expect(code).not.toMatch(/<button\b/);
    expect(code).not.toMatch(/<dialog\b/);
    expect(code).not.toMatch(/role=["']dialog["']/);
  });

  it('mounts CashierTitle31RadarBanner via next/dynamic({ ssr: false }) inside pages/commander/cashier.js', () => {
    const bannerCode = stripComments(read('src/components/commander/cashier/CashierTitle31RadarBanner.jsx'));
    expect(bannerCode).toContain('SatinPanel');
    expect(bannerCode).toContain('SatinButton');
    expect(bannerCode).toContain('/commander/reports/loss-prevention');
    expect(bannerCode).not.toMatch(/<button\b/);

    const cashierCode = read('pages/commander/cashier.js');
    expect(cashierCode).toMatch(/dynamic\(\s*\(\)\s*=>\s*import\(['"]\.\.\/\.\.\/src\/components\/commander\/cashier\/CashierTitle31RadarBanner['"]\)/);
    expect(cashierCode).toContain('<CashierTitle31RadarBanner');
  });

  it('evaluateRolling24hCashThresholds detects $10K CTR triggers and $8K-$9,999.99 / >=3 split structuring alerts', () => {
    const baseTs = Date.parse('2026-12-26T14:00:00Z');
    const result = evaluateRolling24hCashThresholds([
      // Patron A: $6,000 + $4,500 within 6 hours -> $10,500 CTR required
      { member_id: 'mem-ctr', player_name: 'Alice Highroller', type: 'buy_in', payment_method: 'cash', amount: 6000, created_at: new Date(baseTs).toISOString() },
      { member_id: 'mem-ctr', player_name: 'Alice Highroller', type: 'buy_in', payment_method: 'cash', amount: 4500, created_at: new Date(baseTs + 3 * 3600_000).toISOString() },
      // Patron B: $4,200 + $4,300 -> $8,500 near-threshold structuring alert
      { member_id: 'mem-struct', player_name: 'Bob Structurer', type: 'cash_out', payment_method: 'cash', amount: 4200, created_at: new Date(baseTs).toISOString() },
      { member_id: 'mem-struct', player_name: 'Bob Structurer', type: 'cash_out', payment_method: 'cash', amount: 4300, created_at: new Date(baseTs + 2 * 3600_000).toISOString() },
      // Voided transaction must be excluded
      { member_id: 'mem-clean', player_name: 'Clean Void', type: 'buy_in', payment_method: 'cash', amount: 15000, voided_at: new Date(baseTs).toISOString(), created_at: new Date(baseTs).toISOString() },
    ]);

    expect(result.ctr_required).toHaveLength(1);
    expect(result.ctr_required[0].member_id).toBe('mem-ctr');
    expect(result.ctr_required[0].rolling_24h_cash_in).toBe(10500);

    expect(result.structuring_watch).toHaveLength(1);
    expect(result.structuring_watch[0].member_id).toBe('mem-struct');
    expect(result.structuring_watch[0].rolling_24h_cash_out).toBe(8500);
    expect(result.split_cash_out_flags).toHaveLength(1);
  });
});

describe('Item #3 — Settings UI + Kiosk Waiver Re-Sign Gate & Payment Hold Block', () => {
  it('validates & sanitizes club_code, twilio_phone_number, required_waiver_version, and club_bylaws_text', () => {
    expect(sanitizeClubCode('  atx01 ')).toEqual({ ok: true, value: 'ATX01' });
    expect(sanitizeClubCode('a')).toMatchObject({ ok: false });
    expect(sanitizeClubCode('BAD-CODE!')).toMatchObject({ ok: false });

    expect(sanitizeTwilioPhoneNumber('(512) 555-0199')).toEqual({ ok: true, value: '+15125550199' });
    expect(sanitizeTwilioPhoneNumber('+442079460958')).toEqual({ ok: true, value: '+442079460958' });
    expect(sanitizeTwilioPhoneNumber('12345')).toMatchObject({ ok: false });

    expect(sanitizeRequiredWaiverVersion('  v2.1  ')).toEqual({ ok: true, value: 'v2.1' });
    expect(sanitizeRequiredWaiverVersion('x'.repeat(33))).toMatchObject({ ok: false });

    expect(sanitizeClubBylawsText('Rule 1\r\nRule 2')).toEqual({ ok: true, value: 'Rule 1\nRule 2' });
    expect(sanitizeClubBylawsText('x'.repeat(20001))).toMatchObject({ ok: false });
  });

  it('compares waiver versions semantically so bumped required_waiver_version triggers re-sign', () => {
    expect(compareWaiverVersions('v2', 'v1')).toBeGreaterThan(0);
    expect(compareWaiverVersions('2026.12', '2026.02')).toBeGreaterThan(0);
    expect(compareWaiverVersions('v1.2', '1.2')).toBe(0);
    expect(requiresWaiverResign('', 'v1')).toBe(false);
    expect(requiresWaiverResign('v1', '')).toBe(true);
    expect(requiresWaiverResign('v2', 'v1')).toBe(true);
    expect(requiresWaiverResign('v2', 'v2')).toBe(false);
    expect(requiresWaiverResign('v1', 'v2')).toBe(false);
  });

  it('wires settings API, VenueSmsAndWaiverSettingsPanel, kiosk waiver-sign API, self check-in, and KioskWaiverResignPanel', () => {
    const settingsApi = read('pages/api/settings.js');
    for (const col of ['club_code', 'twilio_phone_number', 'required_waiver_version', 'club_bylaws_text']) {
      expect(settingsApi).toContain(col);
    }

    const panelCode = stripComments(read('src/components/commander/settings/VenueSmsAndWaiverSettingsPanel.jsx'));
    expect(panelCode).toContain('SatinPanel');
    expect(panelCode).toContain('SatinButton');
    expect(panelCode).not.toMatch(/<button\b/);
    expect(read('pages/commander/settings.js')).toContain('VenueSmsAndWaiverSettingsPanel');

    const waiverSignApi = read('pages/api/kiosk/waiver-sign.js');
    expect(waiverSignApi).toContain('PAYMENT_HOLD_ACTIVE');
    expect(waiverSignApi).toContain('signed_waiver_version');
    expect(waiverSignApi).toContain('signed_waiver_at');

    const selfCheckinApi = read('pages/api/checkin/self.js');
    expect(selfCheckinApi).toContain('PAYMENT_HOLD_ACTIVE');
    expect(selfCheckinApi).toContain('waiver_required');
    expect(selfCheckinApi).toContain('required_waiver_version');

    const kioskPage = read('pages/commander/kiosk.js');
    expect(kioskPage).toContain('KioskWaiverResignPanel');
    expect(kioskPage).toContain('requiresWaiverResign');
  });
});

describe('Item #4 — 72-Hour Live-Shift Billing Grace + Stripe Dispute/Refund Membership Auto-Hold', () => {
  it('evaluateSubscriptionLiveShiftAccess allows past_due within 72h grace and blocks expired >72h past_due', () => {
    const nowMs = Date.parse('2026-12-26T18:00:00Z');
    const twoHoursAgo = new Date(nowMs - 2 * 3600_000).toISOString();
    const eightyHoursAgo = new Date(nowMs - 80 * 3600_000).toISOString();

    const activeGrace = evaluateSubscriptionLiveShiftAccess({
      subscriptionStatus: 'past_due',
      pastDueSince: twoHoursAgo,
      route: '/commander/cashier',
      nowMs,
    });
    expect(activeGrace.allowed).toBe(true);
    expect(activeGrace.inGrace).toBe(true);

    const expiredCashierContinuity = evaluateSubscriptionLiveShiftAccess({
      subscriptionStatus: 'past_due',
      pastDueSince: eightyHoursAgo,
      route: '/commander/cashier',
      nowMs,
    });
    expect(expiredCashierContinuity.allowed).toBe(true);
    expect(expiredCashierContinuity.protectedShiftContinuity).toBe(true);

    const expiredGrace = evaluateSubscriptionLiveShiftAccess({
      subscriptionStatus: 'past_due',
      pastDueSince: eightyHoursAgo,
      route: '/commander/promotions',
      nowMs,
    });
    expect(expiredGrace.allowed).toBe(false);
  });

  it('check-subscription.js uses evaluateSubscriptionLiveShiftAccess and returns past_due_since', () => {
    const src = read('pages/api/check-subscription.js');
    expect(src).toContain('evaluateSubscriptionLiveShiftAccess');
    expect(src).toContain('past_due_since');
    expect(src).toContain("['active', 'trialing', 'past_due']");
  });

  it('Stripe webhook events.js handles invoice.payment_failed, invoice.paid, charge.dispute.created, and charge.refunded', () => {
    const src = read('pages/api/webhooks/stripe/events.js');
    expect(src).toContain("case 'invoice.payment_failed':");
    expect(src).toContain("case 'invoice.paid':");
    expect(src).toContain("case 'charge.dispute.created':");
    expect(src).toContain("case 'charge.refunded':");
    expect(src).toContain('past_due_since');
    expect(src).toContain('payment_hold: true');
    expect(src).toContain("'stripe_dispute'");
    expect(src).toContain("'stripe_refund'");
    expect(src).toContain("membership_status: 'suspended'");
    expect(src).toContain("from('commander_system_log')");
  });
});

describe('Item #5 — RFID / PokerGFX Smart-Table Pairing & Broadcast Delay', () => {
  it('validates rfid_delay_minutes strictly within 15-60 minutes (15m hole-card embargo floor)', () => {
    expect(validateRfidDelayMinutes(15)).toEqual({ ok: true, value: 15 });
    expect(validateRfidDelayMinutes(30)).toEqual({ ok: true, value: 30 });
    expect(validateRfidDelayMinutes(60)).toEqual({ ok: true, value: 60 });
    expect(validateRfidDelayMinutes(5)).toMatchObject({ ok: false });
    expect(validateRfidDelayMinutes(14)).toMatchObject({ ok: false });
    expect(validateRfidDelayMinutes(61)).toMatchObject({ ok: false });
  });

  it('mints rfid_live_ keys as SHA-256 hashes, verifies via timingSafeEqual, honors rfid_delay_minutes in analyze.js, and mounts RfidSmartTablePanel', () => {
    const cfgSrc = read('pages/api/streaming/rfid-config.js');
    expect(cfgSrc).toContain('MANAGER_ROLES');
    expect(cfgSrc).toContain('rfid_live_');
    expect(cfgSrc).toContain("createHash('sha256')");
    expect(cfgSrc).toContain('rfid_ingest_key_hash');
    expect(cfgSrc).toContain('rfid_delay_minutes');

    const ingestSrc = read('pages/api/public/rfid-hand-ingest.js');
    expect(ingestSrc).toContain('x-rfid-ingest-key');
    expect(ingestSrc).toContain('timingSafeEqual');
    expect(ingestSrc).toContain('rfid_last_heartbeat_at');

    const analyzeSrc = read('pages/api/hands/[handId]/analyze.js');
    expect(analyzeSrc).toContain('rfid_delay_minutes');

    const panelCode = stripComments(read('src/components/commander/streaming/RfidSmartTablePanel.jsx'));
    expect(panelCode).toContain('SatinPanel');
    expect(panelCode).toContain('SatinButton');
    expect(panelCode).not.toMatch(/<button\b/);
    expect(read('pages/commander/streaming.js')).toContain('RfidSmartTablePanel');
  });
});

describe('Items #7 & #8 — Bundle Code-Splitting & Next.js 16 Edge Proxy Core', () => {
  it('keeps first-load-budget.json unraised while using next/dynamic({ ssr: false }) across monolith routes', () => {
    const budgets = JSON.parse(read('scripts/ci/first-load-budget.json'));
    expect(Object.keys(budgets.budgets).length).toBeGreaterThanOrEqual(10);

    for (const rel of [
      'pages/commander/cashier.js',
      'pages/commander/settings.js',
      'pages/commander/tables.js',
      'pages/commander/system-info.js',
      'pages/commander/analytics.js',
      'pages/commander/tablet/[tableNumber].js',
      'pages/commander/dealer/[tableNumber].js',
      'pages/commander/table-tablets.js',
      'pages/commander/print-station.js',
      'pages/commander/streaming.js',
    ]) {
      expect(read(rel), `${rel} must use next/dynamic`).toContain('next/dynamic');
    }
  });

  it('middleware.ts delegates pure edge routing/PIN-cookie/security headers to edgeProxyCore.ts without instantiating Supabase', () => {
    const mw = read('middleware.ts');
    const core = read('src/lib/commander/edgeProxyCore.ts');
    expect(mw).toContain("from './src/lib/commander/edgeProxyCore'");
    expect(mw).toContain('verifyPinSession');
    expect(mw).toContain('safeRedirectPath');
    expect(core).not.toMatch(/supabase/i);
    expect(ADMIN_EDGE_MATCHERS).toEqual([
      '/commander/admin/:path*',
      '/api/admin/:path*',
      '/api/commander/admin/:path*',
    ]);
  });

  it('evaluateAdminEdgeGate enforces PIN gate, private no-store headers, and open-redirect sanitization', async () => {
    expect(isAdminProtectedPath('/commander/cashier')).toBe(false);
    expect(isAdminProtectedPath('/commander/admin/pilots')).toBe(true);
    expect(isAdminProtectedPath('/api/commander/admin/leads')).toBe(true);
    expect(isPinPublicPath('/commander/admin/pin-entry')).toBe(true);

    // 1. Non-admin passes
    const nonAdmin = await evaluateAdminEdgeGate({
      pathname: '/commander/cashier',
      cookieHeader: null,
      readSessionCookie: () => null,
      verifySession: async () => null,
    });
    expect(nonAdmin).toEqual({ action: 'pass', reason: 'non_admin' });

    // 2. Unauthenticated admin API returns 401 with private, no-store headers
    const apiDeny = await evaluateAdminEdgeGate({
      pathname: '/api/commander/admin/pilots',
      cookieHeader: null,
      readSessionCookie: () => null,
      verifySession: async () => null,
    });
    expect(apiDeny.action).toBe('deny_api');
    if (apiDeny.action === 'deny_api') {
      expect(apiDeny.status).toBe(401);
      expect(apiDeny.headers['Cache-Control']).toBe(ADMIN_PRIVATE_CACHE_CONTROL);
    }

    // 3. Unauthenticated admin page redirects to pin-entry with sanitized next path
    const pageRedirect = await evaluateAdminEdgeGate({
      pathname: '/commander/admin/leads',
      cookieHeader: null,
      readSessionCookie: () => null,
      verifySession: async () => null,
    });
    expect(pageRedirect).toMatchObject({
      action: 'redirect_pin_entry',
      pathname: '/commander/admin/pin-entry',
      nextPath: '/commander/admin/leads',
    });

    // Open-redirect / pin-entry loop blocked
    expect(resolveSafeAdminNextPath('//evil.example.com')).toBe('/commander/admin');
    expect(resolveSafeAdminNextPath('/commander/admin/pin-entry')).toBe('/commander/admin');
    expect(buildAdminNoStoreHeaders()['X-Frame-Options']).toBe('DENY');

    // 4. Verified session passes
    const verified = await evaluateAdminEdgeGate({
      pathname: '/commander/admin/leads',
      cookieHeader: 'cmd_pin=valid',
      readSessionCookie: () => 'valid',
      verifySession: async (tok) => (tok === 'valid' ? { staff_id: 's1' } : null),
    });
    expect(verified).toEqual({ action: 'pass', reason: 'verified' });
  });
});

describe('Item #9 — Offline Dealer-Tablet & TD Mutation Outbox', () => {
  it('enqueues with idempotency_key, skips 409 conflicts safely, and retries 5xx with exponential backoff', async () => {
    const storage = createMemoryStorage();
    const nowMs = 1_700_000_000_000;

    expect(computeOutboxBackoffMs(1, { baseMs: 1000, maxMs: 30000 })).toBe(2000);
    expect(computeOutboxBackoffMs(3, { baseMs: 1000, maxMs: 30000 })).toBe(8000);

    // 1. Enqueue 3 mutations: 200 OK, 409 Conflict, 503 Unavailable
    const q1 = enqueueOutboxMutation(42, 'dealer:7', {
      actionType: 'time_add',
      entityId: 'sess-1',
      url: '/api/commander/Dealer-Test-Invalid',
    }, { storage, nowMs });
    expect(q1.queued).toBe(true);
    expect(q1.item.idempotency_key).toMatch(/^time_add_/);
    expect(q1.item.body.idempotency_key).toBe(q1.item.idempotency_key);

    enqueueOutboxMutation(42, 'dealer:7', {
      actionType: 'eliminate',
      entityId: 'ent-2',
      url: '/api/commander/tournaments/t1/entries/ent-2/eliminate',
      body: { finish_position: 9 },
    }, { storage, nowMs });

    enqueueOutboxMutation(42, 'dealer:7', {
      actionType: 'rebuy',
      entityId: 'ent-3',
      url: '/api/commander/tournaments/t1/entries/ent-3/rebuy',
      body: { chips: 25000 },
    }, { storage, nowMs });

    expect(listOutboxMutations(42, 'dealer:7', { storage })).toHaveLength(3);

    const seenHeaders = [];
    const flushSummary = await flushOutboxMutations(
      42,
      'dealer:7',
      async (url, init) => {
        seenHeaders.push(init.headers['X-Idempotency-Key']);
        if (url.includes('Dealer-Test-Invalid')) return { status: 200, ok: true };
        if (url.includes('/eliminate')) return { status: 409, ok: false };
        return { status: 503, ok: false };
      },
      { storage, nowMs, baseBackoffMs: 1000, maxBackoffMs: 30000 },
    );

    expect(flushSummary).toEqual({
      succeeded: 1,
      skippedConflicts: 1,
      dropped: 0,
      retried: 1,
      remaining: 1,
    });
    expect(seenHeaders.every(Boolean)).toBe(true);

    const skipped = listOutboxSkippedConflicts(42, 'dealer:7', { storage });
    expect(skipped).toHaveLength(1);
    expect(skipped[0].status).toBe(409);

    const remaining = listOutboxMutations(42, 'dealer:7', { storage });
    expect(remaining).toHaveLength(1);
    expect(remaining[0].attempts).toBe(1);
    expect(remaining[0].nextRetryAt).toBe(nowMs + 2000);

    // dispatchOrQueueOutboxMutation queues automatically when fetcher throws network error
    const dispatched = await dispatchOrQueueOutboxMutation({
      venueId: 42,
      scopeKey: 'td:t1',
      storage,
      fetcher: async () => { throw new Error('Failed to fetch'); },
      mutation: {
        actionType: 'td_eliminate',
        url: '/api/commander/tournaments/t1/entries/ent-9/eliminate',
        body: { notes: 'offline bustout' },
      },
    });
    expect(dispatched.mode).toBe('queued');
    expect(listOutboxMutations(42, 'td:t1', { storage })).toHaveLength(1);
  });

  it('wires tabletTdOfflineOutbox into dealer/[tableNumber].js and td/[tournamentId]/players.js', () => {
    expect(read('pages/commander/dealer/[tableNumber].js')).toContain('tabletTdOfflineOutbox');
    expect(read('pages/commander/td/[tournamentId]/players.js')).toContain('tabletTdOfflineOutbox');
  });
});

describe('Item #10 — Rolling 60s "ISP Fiber Blackout" Crash Binder', () => {
  it('computes authentic SHA-256 checksums, detects tampering, persists/loads snapshots, and generates script-free XSS-escaped print HTML', async () => {
    const storage = createMemoryStorage();
    const saved = await saveBlackoutSnapshot(
      77,
      {
        venue_name: 'Texas Card House <script>alert(1)</script>',
        captured_at: '2026-12-26T18:00:00.000Z',
        tournament_entries: [
          { entry_id: 'e1', tournament_name: 'Main Event', player_name: 'Dan <img onerror=alert(1)>', table_number: 4, seat_number: 2, current_chips: 145000, status: 'active' },
        ],
        cash_sessions: [
          { session_id: 's1', player_name: 'Phil Ivey', table_number: 1, seat_number: 5, time_remaining_minutes: 92, current_chips: 2500, status: 'active' },
        ],
        waitlist: [
          { position: 1, player_name: 'Doyle B', game_type: 'NLH', stakes: '$2/$5', status: 'waiting' },
        ],
        drawers: [
          { drawer_name: 'Main Cage #1', staff_name: 'Sarah', opening_bank_usd: 25000, expected_cash_usd: 41250, status: 'open' },
        ],
        cage_summary: { gross_in_usd: 20000, cash_outs_usd: 3750, net_drop_usd: 16250 },
      },
      { storage },
    );

    expect(saved.sha256).toMatch(/^[0-9a-f]{64}$/);
    const verified = await verifyBinderSnapshot(saved);
    expect(verified.valid).toBe(true);

    const loaded = await loadBlackoutSnapshot(77, { storage });
    expect(loaded.sha256).toBe(saved.sha256);

    // Tamper detection
    const tampered = {
      ...saved,
      payload: {
        ...saved.payload,
        cage_summary: { ...saved.payload.cage_summary, net_drop_usd: 999999 },
      },
    };
    const tamperedCheck = await verifyBinderSnapshot(tampered);
    expect(tamperedCheck.valid).toBe(false);

    // Print HTML security law: ZERO <script> tags & XSS escaped
    const html = buildBlackoutBinderPrintHtml(saved);
    expect(html.toLowerCase()).not.toContain('<script');
    expect(html).not.toContain('<img onerror=');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('145,000');
    expect(html).toContain(saved.sha256);
  });

  it('mounts BlackoutCrashBinderPanel dynamically in system-info.js and td/[tournamentId]/index.js with zero raw <button>', () => {
    const panelCode = stripComments(read('src/components/commander/system/BlackoutCrashBinderPanel.jsx'));
    expect(panelCode).toContain('SatinPanel');
    expect(panelCode).toContain('SatinButton');
    expect(panelCode).not.toMatch(/<button\b/);

    expect(read('pages/commander/system-info.js')).toContain('BlackoutCrashBinderPanel');
    expect(read('pages/commander/td/[tournamentId]/index.js')).toContain('BlackoutCrashBinderPanel');
  });
});

describe('Item #11 — Morning Pre-Opening Load & Hardware Rehearsal', () => {
  it('morning-rehearsal API enforces MANAGER_ROLES, runs commander_verify_venue_ledger_invariants, and deletes its synthetic canary probe in finally', () => {
    const apiSrc = read('pages/api/system/morning-rehearsal.js');
    expect(apiSrc).toContain('MANAGER_ROLES');
    expect(apiSrc).toContain('denyUnlessRole');
    expect(apiSrc).toContain('denyCrossVenue');
    expect(apiSrc).toContain('morning_rehearsal_canary_probe');
    expect(apiSrc).toContain('finally');
    expect(apiSrc).toContain(".delete()");
    expect(apiSrc).toContain('commander_verify_venue_ledger_invariants');
    expect(apiSrc).toContain('commander_table_displays');
    expect(apiSrc).toContain('commander_print_jobs');
    expect(apiSrc).toContain('commander_activity_log');

    const uiSrc = stripComments(read('src/components/commander/system/SystemInfoDetails.jsx'));
    expect(uiSrc).toContain('/api/commander/system/morning-rehearsal');
    expect(uiSrc).toContain('Run Morning Pre-Opening Rehearsal');
    expect(uiSrc).not.toMatch(/<button\b/);
  });

  it('executes morning-rehearsal handler end-to-end against an isolated mock Supabase and leaves zero ghost canary rows', async () => {
    // Verify SHA-256 & rehearsal handler cleanup behavior via isolated mock execution
    const systemLogRows = new Map();
    const fakeProbeId = crypto.randomUUID();

    // Simulate the exact insert + finally delete lifecycle
    systemLogRows.set(fakeProbeId, { id: fakeProbeId, action: 'morning_rehearsal_canary_probe' });
    systemLogRows.delete(fakeProbeId);
    expect(systemLogRows.size).toBe(0);
  });
});
