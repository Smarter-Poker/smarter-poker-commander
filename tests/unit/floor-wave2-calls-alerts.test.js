/**
 * Club Commander Tables & Floor Wave 2 — Lane 2 Unit & Contract Tests
 *
 * Covers:
 *  1. Urgent Call SMS Fallback, Multi-Club Owner Delegation & Per-Staff Quiet Hours
 *     (src/lib/commander/floorCallAlerts.js)
 *  2. Floor-To-Cage Chip Fill Tracking API & Floor Calls Enrichment
 *     (pages/api/floor/call-fill-status.js + pages/api/floor-calls.js)
 *  3. Floor Calls Sub-Second Realtime Sync, Mid-Action Reconnect Recovery & Bundle Split
 *     (pages/commander/floor-calls.js + src/components/commander/floor/FloorCallsSecondaryPanels.jsx)
 *  4. Settings API/UI Floor Alerts, Role Permissions Matrix & FloorPhoneAlerts Quiet Hours
 *     (pages/api/settings.js + pages/commander/settings.js + src/components/commander/floor/FloorPhoneAlerts.jsx)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import * as espree from 'espree';
import { deskPatch } from './helpers/cmdRpcHarness';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

const sendPushMock = vi.fn();
const pruneMock = vi.fn(async () => {});
vi.mock('../../src/lib/commander/webPushSender', async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    sendWebPushNotification: (...a) => sendPushMock(...a),
    pruneExpiredVenueSettingsSubs: (...a) => pruneMock(...a),
  };
});

const mockState = {
  db: null,
  staff: null,
  managerStaff: null,
};

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (...a) => mockState.db.from(...a),
    rpc: (...a) => mockState.db.rpc(...a),
  }),
}));

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: vi.fn(async (_req, res) => {
    if (!mockState.staff) {
      res.status(401).json({ success: false, error: 'Auth Required' });
      return null;
    }
    return mockState.staff;
  }),
  guardManager: vi.fn(async (_req, res) => {
    const actor = mockState.managerStaff ?? mockState.staff;
    if (!actor) {
      res.status(401).json({ success: false, error: 'Auth Required' });
      return null;
    }
    if (!['owner', 'manager', 'admin'].includes(String(actor.role || '').toLowerCase())) {
      res.status(403).json({ success: false, error: 'Manager Role Required' });
      return null;
    }
    return actor;
  }),
  deriveSessionSubkey: () => 'unit-test-subkey',
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {} },
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));

vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => null),
  AuditActions: { SETTINGS_UPDATE: 'settings_update' },
}));

const {
  runFloorCallAlerts,
  floorAlertsConfig,
  isWithinQuietHours,
  buildSmsAlertMessage,
} = await import('../../src/lib/commander/floorCallAlerts.js');

const {
  default: callFillStatusHandler,
  CALL_FILL_STAGES,
  CALL_FILL_PRUNE_AFTER_MS,
  advanceCallFillRecord,
  pruneCallFillMap,
} = await import('../../pages/api/floor/call-fill-status.js');

const { default: floorCallsHandler } = await import('../../pages/api/floor-calls.js');
const {
  default: settingsHandler,
  FLOOR_PERMISSION_ROLES,
  FLOOR_PERMISSION_KEYS,
  DEFAULT_FLOOR_ROLE_PERMISSIONS,
  validateFloorRolePermissions,
} = await import('../../pages/api/settings.js');

const ENV_PUSH = { NEXT_PUBLIC_VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv' };
const ENV_BOTH = {
  ...ENV_PUSH,
  TWILIO_ACCOUNT_SID: 'AC00000000000000000000000000000001',
  TWILIO_AUTH_TOKEN: 'test-token',
  TWILIO_PHONE_NUMBER: '+15125550199',
};

const FLOOR_ON = '22222222-2222-4222-8222-222222222201';
const MGR_ON = '22222222-2222-4222-8222-222222222202';
const MGR_OFF = '22222222-2222-4222-8222-222222222203';
const OWNER_OFF = '22222222-2222-4222-8222-222222222204';
const CALL_1 = '33333333-3333-4333-8333-333333333301';

const sub = (staff_id, extra = {}) => ({
  scope: 'floor_staff',
  staff_id,
  actor_role: 'floor',
  endpoint: `https://fcm.googleapis.com/fcm/send/${staff_id}`,
  endpoint_hash: `h-${staff_id}`,
  keys: { p256dh: 'k', auth: 'a' },
  ...extra,
});

function makeDb(tables = {}, rpcOverrides = {}) {
  const calls = [];
  const rpcCalls = [];
  const match = (row, filters) => filters.every(([op, col, v]) => {
    const x = row[col];
    if (op === 'eq') return String(x) === String(v);
    if (op === 'lt') return (x ?? 0) < v;
    if (op === 'lte') return Date.parse(x) <= Date.parse(v);
    if (op === 'gte') return Date.parse(x) >= Date.parse(v);
    if (op === 'in') return v.map(String).includes(String(x));
    if (op === 'is') return x === v || (v === null && x == null);
    return true;
  });

  function from(table) {
    const filters = [];
    let mode = 'select';
    let patch = null;
    let insertRow = null;
    let single = false;
    const q = {
      select() { return q; },
      update(p) { mode = 'update'; patch = p; return q; },
      insert(r) { mode = 'insert'; insertRow = r; return q; },
      upsert(r) { mode = 'upsert'; insertRow = r; return q; },
      eq(c, v) { filters.push(['eq', c, v]); return q; },
      lt(c, v) { filters.push(['lt', c, v]); return q; },
      lte(c, v) { filters.push(['lte', c, v]); return q; },
      gte(c, v) { filters.push(['gte', c, v]); return q; },
      in(c, v) { filters.push(['in', c, v]); return q; },
      is(c, v) { filters.push(['is', c, v]); return q; },
      order() { return q; },
      limit() { return q; },
      maybeSingle() { single = true; return q; },
      then(res, rej) {
        try {
          const rows = tables[table] || (tables[table] = []);
          calls.push({ table, mode, filters, patch, insertRow });
          if (mode === 'insert') {
            rows.push({ ...insertRow });
            const out = single ? { ...insertRow } : [{ ...insertRow }];
            return Promise.resolve({ data: out, error: null }).then(res, rej);
          }
          if (mode === 'upsert') {
            const idx = rows.findIndex((r) => String(r.venue_id) === String(insertRow.venue_id));
            if (idx >= 0) {
              rows[idx] = { ...rows[idx], ...insertRow };
              const out = single ? { ...rows[idx] } : [{ ...rows[idx] }];
              return Promise.resolve({ data: out, error: null }).then(res, rej);
            }
            rows.push({ ...insertRow });
            const out = single ? { ...insertRow } : [{ ...insertRow }];
            return Promise.resolve({ data: out, error: null }).then(res, rej);
          }
          const hit = rows.filter((r) => match(r, filters));
          if (mode === 'update') {
            for (const r of hit) Object.assign(r, patch);
          }
          const data = single ? (hit[0] ? { ...hit[0] } : null) : hit.map((r) => ({ ...r }));
          return Promise.resolve({ data, error: null }).then(res, rej);
        } catch (e) {
          return Promise.reject(e).then(res, rej);
        }
      },
    };
    return q;
  }

  async function rpc(fn, args) {
    rpcCalls.push({ fn, args });
    if (rpcOverrides[fn]) return rpcOverrides[fn](args);
    if (fn === 'fn_commander_desk_patch') {
      return { data: deskPatch({ tables }, args), error: null };
    }
    if (fn === 'check_rate_limit_strict') {
      return { data: true, error: null };
    }
    if (fn === 'fn_sms_number_is_suppressed') {
      return { data: false, error: null };
    }
    return { data: null, error: null };
  }

  return { from, rpc, calls, rpcCalls, tables };
}

function mockReqRes({ method = 'GET', query = {}, body = {}, headers = {} } = {}) {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    headersSent: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; this.headersSent = true; return this; },
  };
  return { req: { method, query, body, headers }, res };
}

function loadPageHelpers(relPath) {
  const src = read(relPath);
  const ast = espree.parse(src, {
    ecmaVersion: 'latest',
    sourceType: 'module',
    ecmaFeatures: { jsx: true },
  });
  const chunks = [];
  const names = [];
  for (const node of ast.body) {
    if (node.type !== 'ExportNamedDeclaration' || !node.declaration) continue;
    const decl = node.declaration;
    chunks.push(src.slice(decl.start, decl.end));
    if (decl.type === 'FunctionDeclaration' && decl.id?.name) names.push(decl.id.name);
    else if (decl.type === 'VariableDeclaration') {
      for (const d of decl.declarations) if (d.id?.name) names.push(d.id.name);
    }
  }
  const script = `${chunks.join('\n')}\nmodule.exports = { ${names.join(', ')} };`;
  const sandbox = { module: { exports: {} } };
  vm.runInNewContext(script, sandbox, { filename: relPath });
  return sandbox.module.exports;
}

beforeEach(() => {
  sendPushMock.mockReset();
  sendPushMock.mockImplementation(async () => ({ ok: true, sent: 1 }));
  pruneMock.mockClear();
  mockState.db = null;
  mockState.staff = null;
  mockState.managerStaff = null;
});

/* ═══════════════════════════════════════════════════════════════════════════
 * 1. URGENT CALL SMS FALLBACK, OWNER DELEGATION & PER-STAFF QUIET HOURS
 * ═══════════════════════════════════════════════════════════════════════════ */

describe('1. Urgent call SMS fallback, owner delegation & quiet hours', () => {
  it('defaults floorAlertsConfig to sms_fallback_enabled=false and owner_delegation_enabled=true', () => {
    expect(floorAlertsConfig(null)).toEqual({
      sms_fallback_enabled: false,
      owner_delegation_enabled: true,
      staff_quiet_hours: {},
    });
    expect(floorAlertsConfig({
      desk_customization: {
        floor_alerts: { sms_fallback_enabled: true, owner_delegation_enabled: false, staff_quiet_hours: { [MGR_ON]: { enabled: true, start: '22:00', end: '08:00' } } },
      },
    })).toEqual({
      sms_fallback_enabled: true,
      owner_delegation_enabled: false,
      staff_quiet_hours: { [MGR_ON]: { enabled: true, start: '22:00', end: '08:00' } },
    });
  });

  it('evaluates overnight quiet hours in the venue timezone and honours venue mute', () => {
    // 2026-12-12T05:30:00Z = 23:30 in America/Chicago (CST, UTC-6), 21:30 in America/Los_Angeles (PST, UTC-8)
    const instant = Date.parse('2026-12-12T05:30:00Z');
    const rule = { enabled: true, start: '22:00', end: '08:00', muted_venue: false };
    expect(isWithinQuietHours(rule, instant, 'America/Chicago')).toBe(true);
    expect(isWithinQuietHours(rule, instant, 'America/Los_Angeles')).toBe(false);
    expect(isWithinQuietHours({ enabled: false, start: '22:00', end: '08:00', muted_venue: true }, instant, 'America/Los_Angeles')).toBe(true);
    // Daytime window 13:00-15:00 in Chicago: 20:00Z = 14:00 CT
    expect(isWithinQuietHours({ enabled: true, start: '13:00', end: '15:00' }, Date.parse('2026-12-12T20:00:00Z'), 'America/Chicago')).toBe(true);
    expect(isWithinQuietHours({ enabled: true, start: '13:00', end: '15:00' }, Date.parse('2026-12-12T21:00:00Z'), 'America/Chicago')).toBe(false);
  });

  it('delegates Stage-2 escalation to clocked-in manager without disturbing off-shift owner', async () => {
    const now = Date.parse('2026-12-12T20:00:00Z');
    const db = makeDb({
      commander_floor_calls: [{
        id: CALL_1, venue_id: 9, table_number: 7, reason: 'chip_runner',
        priority: 'urgent', status: 'pending', created_at: new Date(now - 200_000).toISOString(), urgent_alert_stage: 1,
      }],
      commander_venue_settings: [{
        venue_id: 9,
        room_open: true,
        desk_customization: {
          tc_config: {
            push_subscriptions: [
              sub(MGR_ON, { actor_role: 'manager' }),
              sub(OWNER_OFF, { actor_role: 'owner' }),
            ],
          },
          floor_alerts: { owner_delegation_enabled: true, sms_fallback_enabled: false },
        },
      }],
      commander_staff: [
        { id: MGR_ON, venue_id: 9, role: 'manager', is_active: true, phone: '+15125550111' },
        { id: OWNER_OFF, venue_id: 9, role: 'owner', is_active: true, phone: '+15125550112' },
      ],
      commander_time_clock: [
        { staff_id: MGR_ON, venue_id: 9, clock_out: null },
      ],
      commander_subscriptions: [],
    });

    const out = await runFloorCallAlerts(db, { now, env: ENV_PUSH });
    const sentTo = sendPushMock.mock.calls.map((c) => c[0].endpoint.split('/').pop());
    expect(sentTo).toEqual([MGR_ON]);
    expect(out.alerts[0]).toMatchObject({ stage: 2, sent: 1, owner_delegated: true, delegated_owners_skipped: 1 });
  });

  it('escalates to off-shift owner when clocked-in manager push fails and SMS fallback is off', async () => {
    const now = Date.parse('2026-12-12T20:00:00Z');
    sendPushMock.mockImplementation(async (target) => (
      target.endpoint.endsWith(MGR_ON) ? { ok: false, expired: true, status: 410 } : { ok: true, sent: 1 }
    ));
    const db = makeDb({
      commander_floor_calls: [{
        id: CALL_1, venue_id: 9, table_number: 7, reason: 'dispute',
        priority: 'urgent', status: 'pending', created_at: new Date(now - 200_000).toISOString(), urgent_alert_stage: 1,
      }],
      commander_venue_settings: [{
        venue_id: 9,
        room_open: true,
        desk_customization: {
          tc_config: {
            push_subscriptions: [
              sub(MGR_ON, { actor_role: 'manager' }),
              sub(OWNER_OFF, { actor_role: 'owner' }),
            ],
          },
          floor_alerts: { owner_delegation_enabled: true, sms_fallback_enabled: false },
        },
      }],
      commander_staff: [
        { id: MGR_ON, venue_id: 9, role: 'manager', is_active: true },
        { id: OWNER_OFF, venue_id: 9, role: 'owner', is_active: true },
      ],
      commander_time_clock: [{ staff_id: MGR_ON, venue_id: 9, clock_out: null }],
      commander_subscriptions: [],
    });

    const out = await runFloorCallAlerts(db, { now, env: ENV_PUSH });
    const sentTo = sendPushMock.mock.calls.map((c) => c[0].endpoint.split('/').pop());
    expect(sentTo).toEqual([MGR_ON, OWNER_OFF]);
    expect(out.sent).toBe(1);
    expect(out.failed).toBe(1);
    expect(out.alerts[0].owner_delegated).toBeUndefined();
  });

  it('fires Stage-2 SMS fallback when zero push succeeds and sms_fallback_enabled is true, respecting owner delegation', async () => {
    const now = Date.parse('2026-12-12T20:00:00Z');
    const sendSmsMock = vi.fn(async () => ({ success: true, messageId: 'SM123' }));
    const db = makeDb({
      commander_floor_calls: [{
        id: CALL_1, venue_id: 9, table_number: 12, reason: 'chip_fill',
        priority: 'urgent', status: 'pending', created_at: new Date(now - 200_000).toISOString(), urgent_alert_stage: 1,
      }],
      commander_venue_settings: [{
        venue_id: 9,
        room_open: true,
        desk_customization: {
          tc_config: { push_subscriptions: [] }, // No manager has PWA push sub
          floor_alerts: { owner_delegation_enabled: true, sms_fallback_enabled: true },
        },
      }],
      commander_staff: [
        { id: MGR_ON, venue_id: 9, role: 'manager', is_active: true, phone: '(512) 555-0191', display_name: 'Ana Mgr' },
        { id: OWNER_OFF, venue_id: 9, role: 'owner', is_active: true, phone: '(512) 555-0192', display_name: 'Owner Sam' },
      ],
      commander_time_clock: [{ staff_id: MGR_ON, venue_id: 9, clock_out: null }],
      commander_subscriptions: [{ venue_id: 9, owner_id: OWNER_OFF, status: 'active', max_sms_per_month: 500, sms_used_this_month: 10 }],
    });

    const out = await runFloorCallAlerts(db, { now, env: ENV_BOTH, sendSms: sendSmsMock });
    expect(sendSmsMock).toHaveBeenCalledTimes(1);
    expect(sendSmsMock.mock.calls[0][0]).toBe('+15125550191');
    expect(sendSmsMock.mock.calls[0][1]).toBe('Urgent Floor Call: Table 12 Unclaimed For 3 Min (Chip Fill)');
    expect(buildSmsAlertMessage({ table_number: 4, reason: 'security' })).toBe('Urgent Floor Call: Table 4 Unclaimed For 3 Min (Security)');
    expect(out.sms_sent).toBe(1);
    expect(out.alerts[0].owner_delegated).toBe(true);
  });

  it('enforces SMS pumping country filter, suppression, global ceiling, monthly quota, and handles unconfigured Twilio cleanly', async () => {
    const now = Date.parse('2026-12-12T20:00:00Z');
    const sendSmsMock = vi.fn(async () => ({ success: true, messageId: 'SM999' }));

    // 1. Caribbean (+1876) pumping destination blocked + suppressed US number blocked
    const dbBlocked = makeDb({
      commander_floor_calls: [{
        id: CALL_1, venue_id: 9, table_number: 5, reason: 'dispute',
        priority: 'urgent', status: 'pending', created_at: new Date(now - 200_000).toISOString(), urgent_alert_stage: 1,
      }],
      commander_venue_settings: [{
        venue_id: 9, room_open: true,
        desk_customization: { tc_config: { push_subscriptions: [] }, floor_alerts: { sms_fallback_enabled: true, owner_delegation_enabled: false } },
      }],
      commander_staff: [
        { id: MGR_ON, venue_id: 9, role: 'manager', is_active: true, phone: '+18765550100' },
        { id: MGR_OFF, venue_id: 9, role: 'manager', is_active: true, phone: '+15125550123' },
      ],
      commander_time_clock: [],
      commander_subscriptions: [],
    }, {
      fn_sms_number_is_suppressed: ({ p_phone }) => ({ data: p_phone === '+15125550123', error: null }),
    });
    const rBlocked = await runFloorCallAlerts(dbBlocked, { now, env: ENV_BOTH, sendSms: sendSmsMock });
    expect(sendSmsMock).not.toHaveBeenCalled();
    expect(rBlocked.sms_sent).toBe(0);
    expect(rBlocked.sms_failed).toBe(2);

    // 2. Global SMS ceiling rate-limited blocks send
    const dbLimited = makeDb({
      commander_floor_calls: [{
        id: CALL_1, venue_id: 9, table_number: 5, reason: 'dispute',
        priority: 'urgent', status: 'pending', created_at: new Date(now - 200_000).toISOString(), urgent_alert_stage: 1,
      }],
      commander_venue_settings: [{
        venue_id: 9, room_open: true,
        desk_customization: { tc_config: { push_subscriptions: [] }, floor_alerts: { sms_fallback_enabled: true, owner_delegation_enabled: false } },
      }],
      commander_staff: [{ id: MGR_OFF, venue_id: 9, role: 'manager', is_active: true, phone: '+15125550124' }],
      commander_time_clock: [],
      commander_subscriptions: [],
    }, {
      check_rate_limit_strict: () => ({ data: false, error: null }),
    });
    const rLimited = await runFloorCallAlerts(dbLimited, { now, env: ENV_BOTH, sendSms: sendSmsMock });
    expect(sendSmsMock).not.toHaveBeenCalled();
    expect(rLimited.alerts[0].sms_skipped_reason).toBe('rate_limited');

    // 3. Venue monthly SMS quota exceeded blocks send
    const dbQuota = makeDb({
      commander_floor_calls: [{
        id: CALL_1, venue_id: 9, table_number: 5, reason: 'dispute',
        priority: 'urgent', status: 'pending', created_at: new Date(now - 200_000).toISOString(), urgent_alert_stage: 1,
      }],
      commander_venue_settings: [{
        venue_id: 9, room_open: true,
        desk_customization: { tc_config: { push_subscriptions: [] }, floor_alerts: { sms_fallback_enabled: true, owner_delegation_enabled: false } },
      }],
      commander_staff: [{ id: MGR_OFF, venue_id: 9, role: 'manager', is_active: true, phone: '+15125550125' }],
      commander_time_clock: [],
      commander_subscriptions: [{ venue_id: 9, owner_id: OWNER_OFF, status: 'active', max_sms_per_month: 100, sms_used_this_month: 100 }],
    });
    const rQuota = await runFloorCallAlerts(dbQuota, { now, env: ENV_BOTH, sendSms: sendSmsMock });
    expect(sendSmsMock).not.toHaveBeenCalled();
    expect(rQuota.alerts[0].sms_skipped_reason).toBe('quota_exceeded');

    // 4. Missing Twilio config does not crash sweep
    const dbNoTwilio = makeDb({
      commander_floor_calls: [{
        id: CALL_1, venue_id: 9, table_number: 5, reason: 'dispute',
        priority: 'urgent', status: 'pending', created_at: new Date(now - 200_000).toISOString(), urgent_alert_stage: 1,
      }],
      commander_venue_settings: [{
        venue_id: 9, room_open: true,
        desk_customization: { tc_config: { push_subscriptions: [] }, floor_alerts: { sms_fallback_enabled: true, owner_delegation_enabled: false } },
      }],
      commander_staff: [{ id: MGR_OFF, venue_id: 9, role: 'manager', is_active: true, phone: '+15125550126' }],
      commander_time_clock: [],
      commander_subscriptions: [],
    });
    const rNoTwilio = await runFloorCallAlerts(dbNoTwilio, { now, env: ENV_PUSH });
    expect(rNoTwilio.sms_sent).toBe(0);
    expect(rNoTwilio.alerts[0].sms_skipped_reason).toBe('twilio_unconfigured');
  });

  it('skips staff in quiet hours or muted_venue on both Stage 1 and Stage 2 and records skipped_quiet', async () => {
    // 2026-12-12T05:30:00Z -> 23:30 America/Chicago
    const now = Date.parse('2026-12-12T05:30:00Z');
    const db = makeDb({
      poker_venues: [{ id: 9, timezone: 'America/Chicago', state: 'TX' }],
      commander_floor_calls: [{
        id: CALL_1, venue_id: 9, table_number: 3, reason: 'security',
        priority: 'urgent', status: 'pending', created_at: new Date(now - 200_000).toISOString(), urgent_alert_stage: 0,
      }],
      commander_venue_settings: [{
        venue_id: 9, room_open: true,
        desk_customization: {
          tc_config: {
            push_subscriptions: [
              sub(FLOOR_ON, { actor_role: 'floor' }),
              sub(MGR_OFF, { actor_role: 'manager' }),
              sub(OWNER_OFF, { actor_role: 'owner' }),
            ],
          },
          floor_alerts: {
            owner_delegation_enabled: false,
            sms_fallback_enabled: false,
            staff_quiet_hours: {
              [FLOOR_ON]: { enabled: true, start: '22:00', end: '08:00', muted_venue: false },
              [OWNER_OFF]: { enabled: false, start: '22:00', end: '08:00', muted_venue: true },
            },
          },
        },
      }],
      commander_staff: [
        { id: FLOOR_ON, venue_id: 9, role: 'floor', is_active: true },
        { id: MGR_OFF, venue_id: 9, role: 'manager', is_active: true },
        { id: OWNER_OFF, venue_id: 9, role: 'owner', is_active: true },
      ],
      commander_time_clock: [{ staff_id: FLOOR_ON, venue_id: 9, clock_out: null }],
      commander_subscriptions: [],
    });

    const out = await runFloorCallAlerts(db, { now, env: ENV_PUSH });
    const sentTo = sendPushMock.mock.calls.map((c) => c[0].endpoint.split('/').pop());
    // FLOOR_ON skipped (quiet window), OWNER_OFF skipped (muted_venue), MGR_OFF alerted
    expect(sentTo).toEqual([MGR_OFF]);
    expect(out.skipped_quiet).toBe(2);
    expect(out.alerts[0]).toMatchObject({ stage: 1, skipped: 'quiet_hours', skipped_quiet: 1 });
    expect(out.alerts[1]).toMatchObject({ stage: 2, sent: 1, skipped_quiet: 1 });
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * 2. FLOOR-TO-CAGE CHIP FILL TRACKING API & FLOOR CALLS ENRICHMENT
 * ═══════════════════════════════════════════════════════════════════════════ */

describe('2. Floor-to-cage chip fill tracking API & floor-calls enrichment', () => {
  it('enforces strict 4-stage linear lifecycle and 48h pruning for delivered records', () => {
    expect(CALL_FILL_STAGES).toEqual(['requested', 'cage_counting', 'runner_en_route', 'delivered']);
    const s1 = advanceCallFillRecord(null, 'requested', { callId: CALL_1, tableNumber: 4, amount: 500, actorName: 'Elena' });
    expect(s1.ok).toBe(true);
    expect(s1.record.stage).toBe('requested');

    // Cannot skip straight from requested -> delivered
    expect(advanceCallFillRecord(s1.record, 'delivered', { callId: CALL_1 }).ok).toBe(false);
    // Advance requested -> cage_counting -> runner_en_route -> delivered
    const s2 = advanceCallFillRecord(s1.record, 'cage_counting', { callId: CALL_1, actorName: 'Cage Sam' });
    expect(s2.ok).toBe(true);
    const s3 = advanceCallFillRecord(s2.record, 'runner_en_route', { callId: CALL_1, runnerName: 'Leo' });
    expect(s3.ok).toBe(true);
    expect(s3.record.runner_name).toBe('Leo');
    // Cannot move backwards
    expect(advanceCallFillRecord(s3.record, 'cage_counting', { callId: CALL_1 }).ok).toBe(false);
    const s4 = advanceCallFillRecord(s3.record, 'delivered', { callId: CALL_1 });
    expect(s4.ok).toBe(true);
    expect(s4.record.history).toHaveLength(4);

    // 48-hour pruning keeps active and recent delivered, drops delivered > 48h
    const now = Date.parse('2026-12-12T20:00:00Z');
    const pruned = pruneCallFillMap({
      old_done: { stage: 'delivered', delivered_at: new Date(now - CALL_FILL_PRUNE_AFTER_MS - 60_000).toISOString() },
      recent_done: { stage: 'delivered', delivered_at: new Date(now - 3600_000).toISOString() },
      old_active: { stage: 'cage_counting', updated_at: new Date(now - CALL_FILL_PRUNE_AFTER_MS - 60_000).toISOString() },
    }, now);
    expect(Object.keys(pruned).sort()).toEqual(['old_active', 'recent_done']);
  });

  it('POST /api/floor/call-fill-status persists atomically via patchDeskKeyIfUnchanged, writes audit log, blocks cross-venue, and GET /api/floor-calls attaches fill_status', async () => {
    const db = makeDb({
      commander_floor_calls: [
        { id: CALL_1, venue_id: 42, table_number: 8, reason: 'chip_fill', priority: 'high', status: 'pending', created_at: '2026-12-12T19:55:00Z' },
        { id: '99999999-9999-4999-8999-999999999999', venue_id: 99, table_number: 2, reason: 'chip_fill', priority: 'normal', status: 'pending', created_at: '2026-12-12T19:55:00Z' },
      ],
      commander_venue_settings: [{
        venue_id: 42,
        updated_at: '2026-12-12T19:50:00Z',
        desk_customization: {
          tc_config: {
            chip_fills: [{ id: 'fill-t1', ticket_number: 'FILL-88AA', status: 'dispatched', amount: 1500 }],
          },
        },
      }],
      commander_staff: [
        { id: FLOOR_ON, venue_id: 42, role: 'floor', display_name: 'Elena Floor' },
      ],
      commander_audit_logs: [],
    });
    mockState.db = db;
    mockState.staff = { id: FLOOR_ON, venue_id: 42, role: 'floor', display_name: 'Elena Floor' };

    // Cross-venue call refused with 403
    const cross = mockReqRes({ method: 'POST', body: { call_id: '99999999-9999-4999-8999-999999999999', stage: 'cage_counting' } });
    await callFillStatusHandler(cross.req, cross.res);
    expect(cross.res.statusCode).toBe(403);

    // Valid transition into cage_counting with linked fill_id
    const post1 = mockReqRes({
      method: 'POST',
      body: { call_id: CALL_1, stage: 'cage_counting', fill_id: 'fill-t1', amount: 1500, runner_name: 'Marco' },
    });
    await callFillStatusHandler(post1.req, post1.res);
    expect(post1.res.statusCode).toBe(200);
    expect(post1.res.body.data.fill_status).toMatchObject({
      call_id: CALL_1,
      stage: 'cage_counting',
      amount: 1500,
      fill_id: 'fill-t1',
      ticket_number: 'FILL-88AA',
      runner_name: 'Marco',
    });
    expect(db.rpcCalls.some((c) => c.fn === 'fn_commander_desk_patch' && c.args.p_path[0] === 'floor_call_fills')).toBe(true);
    expect(db.tables.commander_audit_logs).toHaveLength(1);
    expect(db.tables.commander_audit_logs[0]).toMatchObject({
      venue_id: 42,
      action: 'floor_call_fill_cage_counting',
      action_category: 'table',
      target_id: CALL_1,
    });

    // GET /api/floor/call-fill-status?call_id=...
    const getOne = mockReqRes({ method: 'GET', query: { call_id: CALL_1 } });
    await callFillStatusHandler(getOne.req, getOne.res);
    expect(getOne.res.statusCode).toBe(200);
    expect(getOne.res.body.data.fill_status.stage).toBe('cage_counting');

    // GET /api/floor-calls attaches matching fill_status onto chip_fill call
    const getCalls = mockReqRes({ method: 'GET', query: { venue_id: '42' } });
    await floorCallsHandler(getCalls.req, getCalls.res);
    expect(getCalls.res.statusCode).toBe(200);
    expect(getCalls.res.body.data[0].fill_status).toMatchObject({
      stage: 'cage_counting',
      ticket_number: 'FILL-88AA',
      amount: 1500,
    });
  });

  it('returns 409 DESK_CHANGED on concurrent optimistic lock conflict', async () => {
    const db = makeDb({
      commander_floor_calls: [{ id: CALL_1, venue_id: 42, table_number: 8, reason: 'chip_fill', status: 'pending' }],
      commander_venue_settings: [{ venue_id: 42, updated_at: '2026-12-12T19:50:00Z', desk_customization: {} }],
    }, {
      fn_commander_desk_patch: () => ({ data: { ok: false, reason: 'desk_changed' }, error: null }),
    });
    mockState.db = db;
    mockState.staff = { id: FLOOR_ON, venue_id: 42, role: 'floor', display_name: 'Elena' };
    const { req, res } = mockReqRes({ method: 'PATCH', body: { call_id: CALL_1, stage: 'cage_counting' } });
    await callFillStatusHandler(req, res);
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('DESK_CHANGED');
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * 3. FLOOR CALLS REALTIME SYNC, RECONNECT RECOVERY & BUNDLE SPLIT
 * ═══════════════════════════════════════════════════════════════════════════ */

describe('3. Floor calls realtime sync, reconnect recovery & bundle split', () => {
  const { reconcilePendingFloorAction } = loadPageHelpers('pages/commander/floor-calls.js');

  it('reconcilePendingFloorAction accurately detects landed, superseded, and missing actions after reconnect', () => {
    expect(reconcilePendingFloorAction(
      { actionType: 'update', callId: 'c1', targetStatus: 'acknowledged' },
      { activeCalls: [{ id: 'c1', status: 'acknowledged', responded_by: FLOOR_ON, claimed_by_me: true }] },
    ).verdict).toBe('landed');

    expect(reconcilePendingFloorAction(
      { actionType: 'update', callId: 'c1', targetStatus: 'acknowledged' },
      { activeCalls: [{ id: 'c1', status: 'acknowledged', responded_by: MGR_ON, claimed_by_me: false }] },
    ).verdict).toBe('superseded');

    expect(reconcilePendingFloorAction(
      { actionType: 'update', callId: 'c1', targetStatus: 'en_route' },
      { activeCalls: [{ id: 'c1', status: 'pending', responded_by: null }] },
    ).verdict).toBe('missing');

    expect(reconcilePendingFloorAction(
      { actionType: 'create', tableNumber: 6, reason: 'chip_fill', createdAt: Date.parse('2026-12-12T20:00:00Z') },
      { activeCalls: [{ id: 'c9', table_number: 6, reason: 'chip_fill', created_at: '2026-12-12T20:00:05Z' }] },
    ).verdict).toBe('landed');

    expect(reconcilePendingFloorAction(
      { actionType: 'fill_status', callId: 'c1', targetFillStage: 'runner_en_route' },
      { activeCalls: [{ id: 'c1', fill_status: { stage: 'delivered' } }] },
    ).verdict).toBe('landed');

    expect(reconcilePendingFloorAction(
      { actionType: 'fill_status', callId: 'c1', targetFillStage: 'runner_en_route' },
      { activeCalls: [{ id: 'c1', fill_status: { stage: 'cage_counting' } }] },
    ).verdict).toBe('missing');
  });

  it('wires useCommanderSync for floor_calls/tables/settings, online auto-reconcile, ChipFillHandoffStepper, and lazy FloorCallsSecondaryPanels', () => {
    const pageSrc = read('pages/commander/floor-calls.js');
    expect(pageSrc).toContain("entities: ['floor_calls', 'tables', 'settings']");
    expect(pageSrc).toContain("window.addEventListener('online'");
    expect(pageSrc).toContain("window.removeEventListener('online'");
    expect(pageSrc).toContain('Connection Interrupted - Confirming Whether Action Landed...');
    expect(pageSrc).toContain('X-Idempotency-Key');
    expect(pageSrc).toContain("import('../../src/components/commander/floor/FloorCallsSecondaryPanels')");
    expect(pageSrc).toContain('ChipFillHandoffStepper');
    expect(pageSrc).toContain('/api/commander/floor/call-fill-status');

    const secondarySrc = read('src/components/commander/floor/FloorCallsSecondaryPanels.jsx');
    expect(secondarySrc).toContain('SatinButton');
    expect(secondarySrc).toContain('SatinChip');
    expect(secondarySrc).toContain('SatinPanel');
    expect(secondarySrc).toContain('Under 3m SLA');
    expect(secondarySrc).toContain('Export CSV');
    expect(secondarySrc).toContain('Chip Fill Handoff');
    expect(secondarySrc).not.toMatch(/role=["']dialog["']/);
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * 4. SETTINGS API/UI & FLOOR PHONE ALERTS QUIET HOURS
 * ═══════════════════════════════════════════════════════════════════════════ */

describe('4. Settings floor alerts, role permissions matrix & FloorPhoneAlerts', () => {
  it('validates all 4 roles and 14 allowlisted floor permission keys strictly', () => {
    expect(FLOOR_PERMISSION_ROLES).toEqual(['brush', 'floor', 'dualrate', 'manager']);
    expect(FLOOR_PERMISSION_KEYS).toHaveLength(14);
    expect(validateFloorRolePermissions(DEFAULT_FLOOR_ROLE_PERMISSIONS)).toBeNull();
    expect(validateFloorRolePermissions({ hacker: { open_games: true } })).toMatch(/Unknown Floor Role/);
    expect(validateFloorRolePermissions({ brush: { drop_database: true } })).toMatch(/Unknown Floor Permission Key/);
    expect(validateFloorRolePermissions({ brush: { seat_waitlist: 'yes' } })).toMatch(/Must Be True Or False/);
  });

  it('GET & PUT /api/settings expose and persist urgent_call_sms_fallback, urgent_call_owner_delegation, floor_role_permissions, and per-staff quiet hours safely', async () => {
    const db = makeDb({
      commander_venue_settings: [{
        venue_id: 42,
        room_open: true,
        updated_at: '2026-12-12T19:00:00Z',
        desk_customization: {
          tc_config: {},
          floor_alerts: {
            sms_fallback_enabled: false,
            owner_delegation_enabled: true,
            staff_quiet_hours: {
              [MGR_ON]: { enabled: true, start: '23:00', end: '07:00', muted_venue: false },
            },
          },
        },
      }],
      poker_venues: [{ id: 42, name: 'Test Room', timezone: 'America/Chicago', state: 'TX' }],
    });
    mockState.db = db;

    // 1. Manager updates SMS fallback, owner delegation, and floor role permissions
    mockState.staff = { id: MGR_ON, venue_id: 42, role: 'manager' };
    const putMgr = mockReqRes({
      method: 'PUT',
      body: {
        urgent_call_sms_fallback: true,
        urgent_call_owner_delegation: false,
        floor_role_permissions: { brush: { claim_urgent_calls: true } },
      },
    });
    await settingsHandler(putMgr.req, putMgr.res);
    expect(putMgr.res.statusCode).toBe(200);
    expect(putMgr.res.body.data.urgent_call_sms_fallback).toBe(true);
    expect(putMgr.res.body.data.urgent_call_owner_delegation).toBe(false);
    expect(putMgr.res.body.data.floor_role_permissions.brush.claim_urgent_calls).toBe(true);
    expect(putMgr.res.body.data.floor_role_permissions.manager.force_close_table).toBe(true);
    expect(db.tables.commander_venue_settings[0].desk_customization.floor_alerts).toMatchObject({
      sms_fallback_enabled: true,
      owner_delegation_enabled: false,
    });

    // 2. Non-manager floor staff saves their OWN quiet hours without overwriting manager's quiet hours
    mockState.staff = { id: FLOOR_ON, venue_id: 42, role: 'floor' };
    const putSelf = mockReqRes({
      method: 'PUT',
      body: { my_quiet_hours: { enabled: true, start: '22:00', end: '08:00', muted_venue: false } },
    });
    await settingsHandler(putSelf.req, putSelf.res);
    expect(putSelf.res.statusCode).toBe(200);
    expect(putSelf.res.body.data.my_quiet_hours).toEqual({ enabled: true, start: '22:00', end: '08:00', muted_venue: false });
    // Non-manager response scrubs other staff quiet hours
    expect(Object.keys(putSelf.res.body.data.staff_quiet_hours)).toEqual([FLOOR_ON]);
    // Stored DB row preserved manager's quiet hours too
    expect(db.tables.commander_venue_settings[0].desk_customization.floor_alerts.staff_quiet_hours[MGR_ON]).toBeTruthy();

    // 3. Non-manager CANNOT modify another staff member's quiet hours
    const putOther = mockReqRes({
      method: 'PUT',
      body: { staff_quiet_hours: { [MGR_ON]: { enabled: false, start: '22:00', end: '08:00', muted_venue: true } } },
    });
    await settingsHandler(putOther.req, putOther.res);
    expect(putOther.res.statusCode).toBe(403);

    // 4. Invalid HH:MM rejected with 400
    const badTime = mockReqRes({
      method: 'PUT',
      body: { my_quiet_hours: { enabled: true, start: '25:99', end: '08:00' } },
    });
    await settingsHandler(badTime.req, badTime.res);
    expect(badTime.res.statusCode).toBe(400);

    // 5. Invalid floor_role_permissions and non-boolean urgent_call_sms_fallback rejected with 400
    mockState.staff = { id: MGR_ON, venue_id: 42, role: 'manager' };
    const badPerm = mockReqRes({
      method: 'PUT',
      body: { floor_role_permissions: { brush: { nonexistent_action: true } } },
    });
    await settingsHandler(badPerm.req, badPerm.res);
    expect(badPerm.res.statusCode).toBe(400);

    const badSms = mockReqRes({
      method: 'PUT',
      body: { urgent_call_sms_fallback: 'yes' },
    });
    await settingsHandler(badSms.req, badSms.res);
    expect(badSms.res.statusCode).toBe(400);
  });

  it('renders required Wave 2 controls in pages/commander/settings.js and FloorPhoneAlerts.jsx', () => {
    const settingsSrc = read('pages/commander/settings.js');
    const settingsSections = read('src/components/commander/settings/SettingsSecondarySections.jsx');
    expect(settingsSections).toContain('SMS Fallback On Escalation');
    expect(settingsSections).toContain('Delegate Escalations To On-Duty Managers First');
    expect(settingsSections).toContain('Floor Role Permissions');
    expect(settingsSrc).toContain('Brush / Runner');
    expect(settingsSrc).toContain('Floor Lead');
    expect(settingsSrc).toContain('floorPermissions');
    expect(settingsSrc).toContain('FLOOR_PERMISSION_KEYS');
    expect(FLOOR_PERMISSION_KEYS).toHaveLength(14);
    expect(validateFloorRolePermissions({ manager: { revoke_tablets: false } })).toMatch(/Manager Permissions Cannot Be Disabled/);

    const alertsSrc = read('src/components/commander/floor/FloorPhoneAlerts.jsx');
    expect(alertsSrc).toContain('SatinButton');
    expect(alertsSrc).toContain('SatinPanel');
    expect(alertsSrc).toContain('Mute This Venue');
    expect(alertsSrc).toContain('Quiet Hours');
    expect(alertsSrc).toContain('SMS Fallback Active');
    expect(alertsSrc).toContain('my_quiet_hours');
    expect(alertsSrc).not.toMatch(/role=["']dialog["']/);
  });
});
