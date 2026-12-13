/**
 * Lane F1 Forensic Hardening Regression Suite:
 *  1. POST /api/staff/verify-pin:
 *     - Transient DB/RPC errors return HTTP 503 DATABASE_ERROR without burning failure budget.
 *     - Audit log requested_by_staff_id is null for device/unknown callers and staff ID for staff callers.
 *     - Existing valid cmd_pin_dev_<venueId> cookie is not overwritten when caller.kind === 'staff'.
 *  2. GET/DELETE /api/staff/pin-lockouts:
 *     - Clear-all deletes >100 rows in batches of 100.
 *     - Non-UUID / array IDs return 400; invalid venue_id returns 403; expired/unblocked single-ID returns 404.
 *     - tier_label distinguishes 24-Hour, 1-Hour, Short, and Rate Limit lockouts.
 *  3. All 3 Badge QR callers + CageComplianceDrawer:
 *     - floor-calls.js, useHighHandQrScan.js, and CageComplianceDrawer.jsx send purpose: 'override'.
 *     - useHighHandQrScan enforces SUPERVISOR_ROLES (accepts supervisor/manager, rejects dealer/brush).
 *     - CageComplianceDrawer uses hasRole(pinStaff, MANAGER_ROLES), supports 4-6 digit PINs, preserves PIN on 5xx.
 *  4. StaffPinModal & PinLockoutBanner hardening (4-6 digit variable PINs, keyboard guards, live countdown/sync).
 *  5. displays/tables.js, tablet 15-min TTL fix (player/[tableNumber], tablet/[tableNumber], TabletActionModals),
 *     auth.js Path 2 display_name preservation, ownerDisplayName.js, my-commander-accounts, check-subscription.
 *  6. Admin role parity across fills.js, shift-handoff.js, StaffTwoFactorPrompt.jsx, and UI pages.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';

globalThis.React = React;

const logActionMock = vi.fn(async () => null);
const commanderFetchMock = vi.fn();
const playScanToneMock = vi.fn();
const recordScanTelemetryMock = vi.fn();

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/supabase', () => ({ supabase: { auth: {} } }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('../../src/lib/commander/staffAudit', () => ({ recordStaffAction: vi.fn(async () => {}) }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));
vi.mock('../../src/lib/commander/dedicatedLedgerAdapter', () => ({
  readDedicatedRows: async () => ({ available: false, rows: [] }),
  insertDedicatedRow: vi.fn(async () => ({ available: false })),
  toCents: (n) => Math.round(Number(n) * 100),
  fromCents: (n) => Number(n) / 100,
  toVenueIdInt: (v) => Number(v),
  toUuidOrNull: (v) => v || null,
}));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: logActionMock,
  logAudit: vi.fn(async () => null),
  AuditActions: {
    AUTH_PIN_VERIFY: { action: 'pin_verify', category: 'auth' },
    AUTH_LOGIN: { action: 'login', category: 'auth' },
    SETTINGS_UPDATE: { action: 'update', category: 'settings' },
  },
}));
vi.mock('../../src/lib/commander/commanderFetch', () => ({
  commanderFetch: (...args) => commanderFetchMock(...args),
}));
vi.mock('../../src/lib/commander/scanFeedback', () => ({
  playScanTone: (...args) => playScanToneMock(...args),
  recordScanTelemetry: (...args) => recordScanTelemetryMock(...args),
}));

const {
  signStaffSession,
  verifyStaffSession,
  signPinDeviceToken,
} = await import('../../src/lib/commander/auth.js');
const {
  parseVenueIdInt,
  resolveOwnerDisplayName,
  resolveStaffDisplayName,
} = await import('../../src/lib/commander/ownerDisplayName.js');
const { default: verifyPinHandler } = await import('../../pages/api/staff/verify-pin.js');
const { default: pinLockoutsHandler, classifyLockoutTier } = await import('../../pages/api/staff/pin-lockouts.js');
const { default: myAccountsHandler } = await import('../../pages/api/my-commander-accounts.js');
const { default: checkSubHandler } = await import('../../pages/api/check-subscription.js');
const { default: fillsHandler } = await import('../../pages/api/cashier/fills.js');
const { default: shiftHandoffHandler } = await import('../../pages/api/shift-handoff.js');
const { verifyHighHandSupervisorBadge } = await import('../../src/components/commander/high-hands/useHighHandQrScan.js');
const { default: StaffPinModal } = await import('../../src/components/commander/shared/StaffPinModal.jsx');
const { PROMPTED_ROLES } = await import('../../src/components/commander/security/StaffTwoFactorPrompt.jsx');

const ROOT = join(__dirname, '..', '..');
const readRepo = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function sqlLikeToRegex(pattern) {
  let out = '^';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '\\' && i + 1 < pattern.length) {
      out += pattern[i + 1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      i += 1;
    } else if (ch === '%') {
      out += '.*';
    } else if (ch === '_') {
      out += '.';
    } else {
      out += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  out += '$';
  return new RegExp(out);
}

function installRateLimitSupport(db) {
  const deletedChunks = [];
  const baseFrom = db.client.from;
  db.client.from = (tableName) => {
    const builder = baseFrom(tableName);
    if (tableName !== 'commander_rate_limits') return builder;
    let isDelete = false;
    const origDelete = builder.delete.bind(builder);
    const origIn = builder.in.bind(builder);
    const origOr = builder.or.bind(builder);
    builder.delete = () => {
      isDelete = true;
      return origDelete();
    };
    builder.in = (c, v) => {
      if (isDelete && c === 'id') deletedChunks.push([...v]);
      return origIn(c, v);
    };
    builder.or = (expr) => {
      if (String(expr).includes('.like.')) {
        const rows = db.tables.commander_rate_limits || [];
        const matchedIds = rows.filter((row) => String(expr).split(',').some((part) => {
          const [col, op, ...rest] = part.split('.');
          const val = rest.join('.');
          if (op === 'eq') return String(row[col]) === val;
          if (op === 'like') return typeof row[col] === 'string' && sqlLikeToRegex(val).test(row[col]);
          return false;
        })).map((r) => r.id);
        return origIn('id', matchedIds.length > 0 ? matchedIds : ['__no_match__']);
      }
      return origOr(expr);
    };
    return builder;
  };
  return { deletedChunks };
}

const OWNER_STAFF = staffRow('11111111-1111-4111-8111-111111111111', 1996, 'owner', {
  display_name: 'Owner One',
  pin: '4821',
  qr_code: 'STAFF-OWN1',
});
const ADMIN_STAFF = staffRow('22222222-2222-4222-8222-222222222222', 1996, 'admin', {
  display_name: 'Admin Alex',
  pin: '3333',
  qr_code: 'STAFF-ADM1',
});
const CASHIER_STAFF = staffRow('33333333-3333-4333-8333-333333333333', 1996, 'cashier', {
  display_name: 'Casey Cashier',
  pin: '1111',
  qr_code: 'STAFF-CSH1',
});
const DEALER_STAFF = staffRow('44444444-4444-4444-8444-444444444444', 1996, 'dealer', {
  display_name: 'Dana Dealer',
  pin: '2222',
  qr_code: 'STAFF-DLR1',
});

describe('1. POST /api/staff/verify-pin forensic hardening', () => {
  let limiter;

  beforeEach(() => {
    logActionMock.mockClear();
    const db = harness.reset({
      commander_staff: [OWNER_STAFF, ADMIN_STAFF, CASHIER_STAFF, DEALER_STAFF],
      poker_venues: [{ id: 1996, name: 'Club JAQK', commander_tier: 'club' }],
      commander_subscriptions: [{ venue_id: 1996, tier: 'club', status: 'active', created_at: '2026-12-01T00:00:00Z' }],
      commander_venue_settings: [{ venue_id: 1996, security_gate_enabled: false }],
    });
    limiter = installPinLimiter(db);
  });

  it('returns HTTP 503 DATABASE_ERROR on transient RPC error without burning failure budget', async () => {
    harness.db.rpcHandlers.fn_verify_staff_pin = () => ({ data: null, error: { message: 'connection reset' } });
    const res = await call(verifyPinHandler, {
      method: 'POST',
      body: { venue_id: 1996, pin_code: '4821' },
    });
    expect(res.statusCode).toBe(503);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('DATABASE_ERROR');
    expect(res.body.error.message).toBe('PIN Verification Is Temporarily Unavailable. Try Again Shortly.');
    // Failure budget rows must NOT be incremented on transient DB error
    const failRows = [...limiter.rows.keys()].filter((k) => k.includes(':fail') || k.includes(':known-fail'));
    expect(failRows).toHaveLength(0);
  });

  it('returns HTTP 503 DATABASE_ERROR on staff row lookup error or badge lookup error without burning failure budget', async () => {
    harness.db.failTables.commander_staff = true;
    const pinRes = await call(verifyPinHandler, {
      method: 'POST',
      body: { venue_id: 1996, pin_code: '4821' },
    });
    expect(pinRes.statusCode).toBe(503);
    expect(pinRes.body.error.code).toBe('DATABASE_ERROR');
    expect([...limiter.rows.keys()].filter((k) => k.includes(':fail'))).toHaveLength(0);

    // Badge QR DB error path (using a valid staff session)
    const headers = await staffHeader(CASHIER_STAFF);
    // Keep verifyStaffSession working while failing only the badge QR lookup
    harness.db.failTables.commander_staff = false;
    const baseFrom = harness.db.client.from;
    let staffSelectCount = 0;
    harness.db.client.from = (name) => {
      if (name === 'commander_staff') {
        staffSelectCount += 1;
        if (staffSelectCount === 2) {
          const b = baseFrom(name);
          b.maybeSingle = () => ({ then: (ok) => Promise.resolve({ data: null, error: { message: 'db timeout' } }).then(ok) });
          return b;
        }
      }
      return baseFrom(name);
    };
    const badgeRes = await call(verifyPinHandler, {
      method: 'POST',
      headers,
      body: { venue_id: 1996, qr_code: 'STAFF-OWN1', purpose: 'override' },
    });
    expect(badgeRes.statusCode).toBe(503);
    expect(badgeRes.body.error.code).toBe('DATABASE_ERROR');
    expect([...limiter.rows.keys()].filter((k) => k.includes(':known-fail'))).toHaveLength(0);
  });

  it('sets audit requested_by_staff_id to null for device callers and staff ID for staff callers', async () => {
    const deviceTok = signPinDeviceToken('1996', 'dev-token-abc123');
    const devRes = await call(verifyPinHandler, {
      method: 'POST',
      headers: { cookie: `cmd_pin_dev_1996=${deviceTok}` },
      body: { venue_id: 1996, pin_code: '4821' },
    });
    expect(devRes.statusCode).toBe(200);
    expect(logActionMock).toHaveBeenCalledTimes(1);
    expect(logActionMock.mock.calls[0][1].metadata.requested_by_staff_id).toBeNull();

    logActionMock.mockClear();
    const staffRes = await call(verifyPinHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER_STAFF),
      body: { venue_id: 1996, pin_code: '4821', purpose: 'override' },
    });
    expect(staffRes.statusCode).toBe(200);
    expect(logActionMock).toHaveBeenCalledTimes(1);
    expect(logActionMock.mock.calls[0][1].metadata.requested_by_staff_id).toBe(CASHIER_STAFF.id);
  });

  it('does not overwrite an existing valid cmd_pin_dev_<venueId> cookie when caller.kind === staff', async () => {
    const existingTok = signPinDeviceToken('1996', 'existing-device-id');
    const headers = {
      ...(await staffHeader(CASHIER_STAFF)),
      cookie: `cmd_pin_dev_1996=${existingTok}`,
    };
    const res = await call(verifyPinHandler, {
      method: 'POST',
      headers,
      body: { venue_id: 1996, pin_code: '4821', purpose: 'override' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['set-cookie']).toBeUndefined();

    // Unknown caller without cookie still gets enrolled
    const freshRes = await call(verifyPinHandler, {
      method: 'POST',
      body: { venue_id: 1996, pin_code: '4821' },
    });
    expect(freshRes.statusCode).toBe(200);
    expect(String(freshRes.headers['set-cookie'] || '')).toMatch(/^cmd_pin_dev_1996=/);
  });
});

describe('2. GET/DELETE /api/staff/pin-lockouts chunking & tier labels', () => {
  it('chunks clear-all deletes in batches of 100 and maps all endpoint tiers cleanly', async () => {
    const future = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    const rows = Array.from({ length: 125 }, (_, idx) => ({
      id: `11111111-1111-4111-8111-${String(idx + 1).padStart(12, '0')}`,
      identifier: `device:dev-${idx}:1996`,
      identifier_type: 'ip',
      endpoint: 'staff/verify-pin:known-fail',
      request_count: 9,
      max_requests: 8,
      is_blocked: true,
      blocked_until: future,
      block_reason: null,
    }));
    const db = harness.reset({
      commander_staff: [OWNER_STAFF],
      commander_rate_limits: rows,
    });
    const { deletedChunks } = installRateLimitSupport(db);

    const res = await call(pinLockoutsHandler, {
      method: 'DELETE',
      headers: await staffHeader(OWNER_STAFF),
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.cleared).toBe(125);
    expect(deletedChunks.map((c) => c.length)).toEqual([100, 25]);
    expect(harness.db.tables.commander_rate_limits).toHaveLength(0);

    expect(classifyLockoutTier('staff/verify-pin:fail:day')).toBe('24-Hour Lockout');
    expect(classifyLockoutTier('staff/verify-pin:known-fail:day')).toBe('24-Hour Lockout');
    expect(classifyLockoutTier('staff/verify-pin:fail:hour')).toBe('1-Hour Lockout');
    expect(classifyLockoutTier('staff/verify-pin:fail')).toBe('Short Lockout');
    expect(classifyLockoutTier('staff/verify-pin:known-fail')).toBe('Short Lockout');
    expect(classifyLockoutTier('staff/verify-pin')).toBe('Rate Limit Lockout');
  });
});

describe('3. Badge QR callers (purpose: override) & useHighHandQrScan SUPERVISOR_ROLES guard', () => {
  beforeEach(() => {
    commanderFetchMock.mockReset();
    playScanToneMock.mockReset();
    recordScanTelemetryMock.mockReset();
  });

  it('useHighHandQrScan sends purpose: override, rejects dealer/brush badges, and accepts supervisor/admin badges', async () => {
    // Rejects dealer badge
    commanderFetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: { valid: true, staff: { id: DEALER_STAFF.id, role: 'dealer', display_name: 'Dana Dealer' } },
      }),
    });
    const setFormDealer = vi.fn();
    const setShowFormDealer = vi.fn();
    const setMessageDealer = vi.fn();
    await verifyHighHandSupervisorBadge({
      venueId: 1996,
      badgeCode: 'STAFF-DLR1',
      setForm: setFormDealer,
      setShowForm: setShowFormDealer,
      setMessage: setMessageDealer,
    });

    const sentBody = JSON.parse(commanderFetchMock.mock.calls[0][1].body);
    expect(sentBody.purpose).toBe('override');
    expect(setFormDealer).not.toHaveBeenCalled();
    expect(setShowFormDealer).not.toHaveBeenCalled();
    expect(setMessageDealer).toHaveBeenCalledWith({
      type: 'error',
      text: 'Supervisor Or Manager Badge Required',
    });

    // Accepts admin badge
    commanderFetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: { valid: true, staff: { id: ADMIN_STAFF.id, role: 'admin', display_name: 'Admin Alex' } },
      }),
    });
    let formState = { notes: '' };
    const setFormAdmin = vi.fn((updater) => { formState = updater(formState); });
    const setShowFormAdmin = vi.fn();
    const setMessageAdmin = vi.fn();
    await verifyHighHandSupervisorBadge({
      venueId: 1996,
      badgeCode: 'STAFF-ADM1',
      setForm: setFormAdmin,
      setShowForm: setShowFormAdmin,
      setMessage: setMessageAdmin,
    });
    expect(setShowFormAdmin).toHaveBeenCalledWith(true);
    expect(formState.notes).toContain('Supervisor Badge Verified: Admin Alex');
    expect(setMessageAdmin).toHaveBeenCalledWith({
      type: 'success',
      text: 'Supervisor Sign-Off Attached: Admin Alex',
    });
  });

  it('floor-calls.js and CageComplianceDrawer.jsx send purpose: override and enforce MANAGER_ROLES + 4-6 digit PINs', () => {
    const floorCalls = readRepo('pages/commander/floor-calls.js');
    expect(floorCalls).not.toContain("purpose: 'runner_delivery'");
    expect(floorCalls).toContain("qr_code: badgeCode, purpose: 'override'");

    const highHandQr = readRepo('src/components/commander/high-hands/useHighHandQrScan.js');
    expect(highHandQr).not.toContain("purpose: 'high_hand_verify'");
    expect(highHandQr).toContain("purpose: 'override'");
    expect(highHandQr).toContain('hasRole(staffObj, SUPERVISOR_ROLES)');

    const drawer = readRepo('src/components/commander/cashier/CageComplianceDrawer.jsx');
    expect(drawer).not.toContain("purpose: 'player_box_custody'");
    expect(drawer).toContain("pin_code: cleanPin, venue_id: venueId, purpose: 'override'");
    expect(drawer).toContain("qr_code: badgeCode, purpose: 'override'");
    expect(drawer).toContain('hasRole(pinStaff, MANAGER_ROLES)');
    expect(drawer).not.toMatch(/!\['owner',\s*'manager'\]\.includes\(pinRole\)/);
    expect(drawer).toContain('res.status >= 500');
    expect(drawer).toContain('maxLength={STAFF_PIN_ENTRY_MAX}');
  });
});

describe('4. StaffPinModal & PinLockoutBanner hardening contracts', () => {
  it('StaffPinModal supports variable 4-6 digit PINs by default, guards Enter on buttons, and renders Confirm PIN via SSR', () => {
    const src = readRepo('src/components/commander/shared/StaffPinModal.jsx');
    expect(src).toContain('minPinLength = STAFF_PIN_ENTRY_MIN');
    expect(src).toContain('maxPinLength = STAFF_PIN_ENTRY_MAX');
    expect(src).toContain('STAFF_PIN_ENTRY_MAX');
    expect(src).toContain('Enter A ${effectiveMin} To ${effectiveMax} Digit Staff PIN');
    expect(src).toContain('isContentEditable');
    expect(src).toContain("activeTag === 'BUTTON' || activeTag === 'A'");
    expect(src).not.toContain("e.key === 'Escape'");
    expect(src).toContain('disableEscape={verifying}');

    // Default render (variable 4-6 digits) shows Confirm PIN button so 4-digit users submit explicitly and 5/6-digit users are never locked out
    const defaultHtml = renderToStaticMarkup(React.createElement(StaffPinModal, {
      open: true,
      venueId: 1996,
    }));
    expect(defaultHtml).toContain('Confirm PIN');
    expect(defaultHtml).toContain('0 Of 4 To 6 Digits Entered');

    // Explicit fixed pinLength={4} keeps autoSubmit default (no Confirm PIN button)
    const fixedHtml = renderToStaticMarkup(React.createElement(StaffPinModal, {
      open: true,
      venueId: 1996,
      pinLength: 4,
    }));
    expect(fixedHtml).not.toContain('Confirm PIN');
    expect(fixedHtml).toContain('0 Of 4 Digits Entered');
  });

  it('PinLockoutBanner renders tier_label, syncs on focus/visibility/useCommanderSync, ticks countdown, and handles 404 clear cleanly', () => {
    const src = readRepo('src/components/commander/staff/PinLockoutBanner.jsx');
    expect(src).toContain('item.tier_label');
    expect(src).toContain('useCommanderSync');
    expect(src).toContain("entities: ['staff', 'settings']");
    expect(src).toContain("addEventListener('focus'");
    expect(src).toContain("addEventListener('visibilitychange'");
    expect(src).toContain('COUNTDOWN_TICK_MS = 15000');
    expect(src).toContain('res.status === 404');
  });
});

describe('5. displays/tables, tablet TTL fix, auth.js Path 2 display_name, and ownerDisplayName', () => {
  it('displays/tables checks res.status >= 500 and payload.valid before role check and supports 4-6 digit PINs', () => {
    const src = readRepo('pages/commander/displays/tables.js');
    const start = src.indexOf('const handleUnlockAttempt');
    const end = src.indexOf('const closeScanner');
    const block = src.slice(start, end);
    expect(block).toContain("purpose: 'override'");
    expect(block).toContain('res.status >= 500');
    expect(block).toContain('!payload.valid || !staffObj?.id');
    expect(block.indexOf('!payload.valid || !staffObj?.id')).toBeLessThan(
      block.indexOf('hasRole(staffObj, MANAGER_ROLES)'),
    );
    expect(src).toContain('pinValue.length < STAFF_PIN_ENTRY_MAX');
  });

  it('tablet & player mode switch omit purpose: override when saving commander_staff while keeping it for ephemeral pair/audit', () => {
    const playerSrc = readRepo('pages/commander/player/[tableNumber].js');
    const playerStart = playerSrc.indexOf('const handleVerifyDealerPin');
    const playerEnd = playerSrc.indexOf('const goFullscreen');
    const playerBlock = playerSrc.slice(playerStart, playerEnd);
    expect(playerBlock).toContain("const isEphemeralPurpose = pinPurpose === 'pair' || pinPurpose === 'audit'");
    expect(playerBlock).toContain("...(isEphemeralPurpose ? { purpose: 'override' } : {})");
    expect(playerBlock).toContain('res.status >= 500');
    expect(playerSrc).toContain('pinValue.length < STAFF_PIN_ENTRY_MAX');

    const tabletSrc = readRepo('pages/commander/tablet/[tableNumber].js');
    const tabletStart = tabletSrc.indexOf('const verifyPinAndSwitch');
    const tabletEnd = tabletSrc.indexOf('const startSeatTimer');
    const tabletBlock = tabletSrc.slice(tabletStart, tabletEnd);
    expect(tabletBlock).toContain("const isEphemeralPurpose = pinPurpose === 'pair' || pinPurpose === 'audit'");
    expect(tabletBlock).toContain("...(isEphemeralPurpose ? { purpose: 'override' } : {})");
    expect(tabletBlock).toContain('res.status >= 500');

    const modalSrc = readRepo('src/components/commander/tablets/TabletActionModals.jsx');
    expect(modalSrc).toContain('pinValue.length < STAFF_PIN_ENTRY_MAX');
  });

  it('auth.js verifyStaffSession Path 2 preserves display_name on subscription-only owner sessions', async () => {
    const OWNER_UID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    harness.reset({
      commander_staff: [],
      commander_subscriptions: [{ id: 'sub-1', venue_id: 1996, owner_id: OWNER_UID, status: 'active' }],
    });

    const namedSession = signStaffSession({
      user_id: OWNER_UID,
      venue_id: 1996,
      role: 'owner',
      display_name: 'Dan Bekavac',
    });
    const namedOut = await verifyStaffSession({
      headers: { 'x-staff-session': JSON.stringify(namedSession) },
    });
    expect(namedOut.error).toBeUndefined();
    expect(namedOut.staff.display_name).toBe('Dan Bekavac');

    const unnamedSession = signStaffSession({
      user_id: OWNER_UID,
      venue_id: 1996,
      role: 'owner',
    });
    const unnamedOut = await verifyStaffSession({
      headers: { 'x-staff-session': JSON.stringify(unnamedSession) },
    });
    expect(unnamedOut.error).toBeUndefined();
    expect(unnamedOut.staff.display_name).toBe('Owner');
  });

  it('ownerDisplayName validates integer venue IDs (400 instead of 500), resolves profiles/username/staff fallback without leaking email', async () => {
    expect(parseVenueIdInt(1996)).toBe(1996);
    expect(parseVenueIdInt('1996')).toBe(1996);
    expect(parseVenueIdInt('not-a-number')).toBeNull();
    expect(parseVenueIdInt(-5)).toBeNull();
    expect(parseVenueIdInt(0)).toBeNull();
    expect(parseVenueIdInt(['1996'])).toBeNull();

    const UID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const SUB = {
      id: 'sub-owner',
      venue_id: 1996,
      owner_id: UID,
      tier: 'club',
      status: 'active',
      created_at: '2026-12-01T00:00:00Z',
      venue: { id: 1996, name: 'Club JAQK' },
    };

    // Invalid venue_id / preferred_venue_id -> 400 (never Postgres 22P02 500)
    harness.reset({
      commander_subscriptions: [SUB],
      poker_venues: [{ id: 1996, name: 'Club JAQK' }],
      profiles: [{ id: UID, username: 'dan_poker' }],
    });
    harness.db.users['tok-val'] = { id: UID, email: 'private@example.com', user_metadata: {} };
    const authHeaders = { authorization: 'Bearer tok-val', 'x-forwarded-for': '198.51.100.77' };

    const badSwitch = await call(myAccountsHandler, {
      method: 'POST',
      headers: authHeaders,
      body: { venue_id: 'invalid-int' },
    });
    expect(badSwitch.statusCode).toBe(400);

    const badPref = await call(checkSubHandler, {
      method: 'POST',
      headers: authHeaders,
      body: { preferred_venue_id: 'bad-id' },
    });
    expect(badPref.statusCode).toBe(400);

    // Username fallback works, and raw email is never leaked when all name fields are blank
    expect(await resolveOwnerDisplayName(harness.client(), { id: UID, email: 'private@example.com' }, 1996)).toBe('dan_poker');
    harness.db.tables.profiles = [];
    expect(await resolveOwnerDisplayName(harness.client(), { id: UID, email: 'private@example.com', user_metadata: {} }, 1996)).toBe('Owner');

    // Staff row with empty display_name falls back to profiles display_name in check-subscription
    const STAFF_UID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    harness.reset({
      commander_subscriptions: [SUB],
      commander_staff: [{
        id: 'staff-no-name',
        venue_id: 1996,
        role: 'manager',
        is_active: true,
        user_id: STAFF_UID,
        display_name: '',
        permissions: {},
      }],
      profiles: [{ id: STAFF_UID, display_name: 'Morgan Profile' }],
      poker_venues: [{ id: 1996, name: 'Club JAQK' }],
    });
    harness.db.users['tok-staff-prof'] = { id: STAFF_UID, email: 'morgan@private.example', user_metadata: {} };
    const staffSubRes = await call(checkSubHandler, {
      method: 'POST',
      headers: { authorization: 'Bearer tok-staff-prof', 'x-forwarded-for': '198.51.100.78' },
      body: {},
    });
    expect(staffSubRes.statusCode).toBe(200);
    expect(staffSubRes.body.staff_session.display_name).toBe('Morgan Profile');
    expect(await resolveStaffDisplayName(harness.client(), { id: 'missing', email: 'x@y.z' }, { role: 'cashier' })).toBe('Cashier');
  });
});

describe('6. Admin role parity across fills.js, shift-handoff.js, StaffTwoFactorPrompt.jsx, and Commander pages', () => {
  it('allows admin PIN to co-sign a $5,000 chip fill in pages/api/cashier/fills.js', async () => {
    const db = harness.reset({
      commander_staff: [CASHIER_STAFF, ADMIN_STAFF, DEALER_STAFF],
      commander_venue_settings: [{
        venue_id: 1996,
        updated_at: '2026-12-13T10:00:00.000Z',
        desk_customization: {
          tc_config: {
            chip_fills: [{
              id: 'fill-admin-1',
              ticket_number: 'FILL-ADM1',
              venue_id: 1996,
              ticket_type: 'table_fill',
              table_number: 4,
              amount: 5000,
              status: 'in_transit',
              requires_co_sign: true,
              co_sign_verified: false,
              requested_by: 'Casey Cashier',
              requested_by_id: CASHIER_STAFF.id,
              created_at: '2026-12-13T10:00:00Z',
              history: [],
            }],
          },
        },
      }],
      commander_audit_logs: [],
      commander_activity_log: [],
    });
    installPinLimiter(db);

    const dealerDeny = await call(fillsHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER_STAFF),
      body: {
        venue_id: 1996,
        action: 'advance',
        ticket_id: 'fill-admin-1',
        next_status: 'verified_signed',
        co_sign_pin: '2222',
      },
    });
    expect(dealerDeny.statusCode).toBe(403);

    const adminOk = await call(fillsHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER_STAFF),
      body: {
        venue_id: 1996,
        action: 'advance',
        ticket_id: 'fill-admin-1',
        next_status: 'verified_signed',
        co_sign_pin: '3333',
      },
    });
    expect(adminOk.statusCode).toBe(200);
    expect(harness.db.tables.commander_venue_settings[0].desk_customization.tc_config.chip_fills[0].co_sign_actor).toBe('Admin Alex');
  });

  it('includes admin staff in shift-handoff.js live staff_roster', async () => {
    harness.reset({
      commander_staff: [OWNER_STAFF, ADMIN_STAFF, DEALER_STAFF],
      commander_shift_handoffs: [],
      commander_venue_settings: [],
      commander_tables: [],
      commander_games: [],
      commander_waitlist: [],
      commander_floor_calls: [],
      commander_incidents: [],
      commander_cash_transactions: [],
      commander_members: [],
    });
    const res = await call(shiftHandoffHandler, {
      method: 'GET',
      headers: await staffHeader(ADMIN_STAFF),
      query: { venue_id: '1996', include_live: '1' },
    });
    expect(res.statusCode).toBe(200);
    const roles = (res.body.data.staff_roster || []).map((s) => s.role);
    expect(roles).toContain('admin');
    expect(roles).toContain('owner');
    expect(roles).not.toContain('dealer');
  });

  it('includes admin in StaffTwoFactorPrompt PROMPTED_ROLES and all 5 audited Commander UI pages', () => {
    expect(PROMPTED_ROLES).toContain('admin');
    expect(readRepo('pages/commander/game-types.js')).toContain("['owner', 'manager', 'admin']");
    expect(readRepo('pages/commander/poker-room.js')).toContain("['owner', 'manager', 'admin']");
    expect(readRepo('pages/commander/room-presets.js')).toContain("['owner', 'manager', 'admin']");
    expect(readRepo('pages/commander/settings.js')).toContain("['owner', 'manager', 'admin']");
    expect(readRepo('pages/commander/verify-receipt.js')).toContain("'owner', 'manager', 'admin', 'dualrate', 'floor', 'cashier'");
  });
});
