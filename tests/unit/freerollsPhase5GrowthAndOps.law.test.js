/**
 * Club Commander Free Rolls Phase 5: Growth, SMS Replies, Feeder Ladders,
 * Referrals, Ironman Streaks, Alternate Call-Up Countdown, Dry-Run Simulator,
 * Historical Turnout Optimizer & Winner Spotlight Recap Law Suite
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import {
  parseFreerollSmsReply,
  computeReferralAndIronmanBonuses,
  simulateFreerollEventDay,
  computeHistoricalTurnoutAndOptimizer,
  buildWinnerSpotlightRecap,
} from '../../src/lib/commander/freerollPhase5Engine';
import { runFreerollQualificationSync } from '../../src/lib/commander/freerollSyncEngine';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const FR_ID = '11111111-1111-4111-8111-111111111111';
const TARGET_FR_ID = '11111111-1111-4111-8111-222222222222';
const NEXT_FR_ID = '11111111-1111-4111-8111-333333333333';
const OTHER_VENUE_FR_ID = '11111111-1111-4111-8111-444444444444';
const PRIOR_1_ID = '11111111-1111-4111-8111-555555555551';
const PRIOR_2_ID = '11111111-1111-4111-8111-555555555552';
const T_ID = '22222222-2222-4222-8222-222222222222';
const Q1_ID = '33333333-3333-4333-8333-333333333331';
const Q2_ID = '33333333-3333-4333-8333-333333333332';
const Q3_ID = '33333333-3333-4333-8333-333333333333';
const P1_ID = '44444444-4444-4444-8444-444444444441';
const P2_ID = '44444444-4444-4444-8444-444444444442';
const P3_ID = '44444444-4444-4444-8444-444444444443';
const EXCLUDED_ID = '99999999-9999-4999-8999-999999999999';
const PAGE_ID = '88888888-8888-4888-8888-888888888888';

const mockDb = vi.hoisted(() => ({
  staff: null,
  tables: {},
  rpcs: {},
  staffActions: [],
  deliveredNotifs: [],
  excludedIds: [],
  exclusionUnavailable: false,
  writeCount: 0,
  idCounter: 1,
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  LIMITS: { write: {}, read: {} },
  applyRateLimit: () => true,
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: () => {},
}));

vi.mock('../../src/lib/commander/serviceRoleKey', () => ({
  requireServiceRoleKey: () => 'test-service-role-key',
}));

vi.mock('../../src/lib/commander/selfExclusionGuard', () => ({
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE: 'Exclusion Check Temporarily Unavailable',
  checkPlayerSelfExclusion: async (_sb, { playerId }) => {
    if (mockDb.exclusionUnavailable) return { excluded: false, unavailable: true };
    return {
      excluded: mockDb.excludedIds.includes(String(playerId)),
      unavailable: false,
    };
  },
  getExcludedPlayerIdsForVenue: async () => {
    if (mockDb.exclusionUnavailable) {
      throw new Error('self-exclusion db unavailable');
    }
    return [...mockDb.excludedIds];
  },
}));

vi.mock('../../src/lib/commander/staffAudit', () => ({
  STAFF_ACTION_EVENT: 'staff_action',
  buildStaffActivityRow: (row) => row,
  recordStaffAction: vi.fn(async (payload) => {
    mockDb.staffActions.push(payload);
  }),
}));

vi.mock('../../src/lib/commander/audit', () => ({
  logAudit: vi.fn(async () => null),
  logAction: vi.fn(async () => null),
}));

vi.mock('../../src/lib/commander/freerollDelivery', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    deliverFreerollNotifications: vi.fn(async (_sb, notifs) => {
      const list = Array.isArray(notifs) ? notifs : [];
      mockDb.deliveredNotifs.push(...list);
      return { inAppCount: list.length, pushSentCount: list.length };
    }),
  };
});

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: async (_req, res) => {
    if (!mockDb.staff) {
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Auth Required' } });
      return null;
    }
    return mockDb.staff;
  },
}));

function createInMemorySupabase() {
  return {
    async rpc(fnName, args) {
      if (typeof mockDb.rpcs[fnName] === 'function') {
        return mockDb.rpcs[fnName](args);
      }
      return { data: null, error: { code: 'PGRST202', message: `RPC ${fnName} not mocked` } };
    },
    from(table) {
      let op = 'select';
      let payload = null;
      const filters = [];
      const orders = [];
      let limitVal = null;

      const applyFilters = (rows) =>
        rows.filter((r) =>
          filters.every((fn) => {
            try {
              return fn(r);
            } catch {
              return false;
            }
          })
        );

      const applyOrders = (rows) => {
        if (!orders.length) return rows;
        return [...rows].sort((a, b) => {
          for (const { col, ascending } of orders) {
            const va = a?.[col];
            const vb = b?.[col];
            if (va === vb) continue;
            if (va === null || va === undefined) return 1;
            if (vb === null || vb === undefined) return -1;
            if (typeof va === 'number' && typeof vb === 'number') {
              return ascending ? va - vb : vb - va;
            }
            const sa = String(va);
            const sb = String(vb);
            if (sa !== sb) return ascending ? (sa < sb ? -1 : 1) : (sa > sb ? -1 : 1);
          }
          return 0;
        });
      };

      const execute = () => {
        const list = (mockDb.tables[table] ||= []);
        if (op === 'select') {
          let result = applyOrders(applyFilters(list));
          if (limitVal !== null) result = result.slice(0, limitVal);
          return { data: result, error: null };
        }
        if (op === 'insert' || op === 'upsert') {
          mockDb.writeCount += 1;
          const items = Array.isArray(payload) ? payload : [payload];
          const inserted = [];
          for (const item of items) {
            if (op === 'upsert' && table === 'commander_freeroll_qualifications' && item.player_id) {
              const idx = list.findIndex(
                (r) => String(r.freeroll_id) === String(item.freeroll_id) && String(r.player_id) === String(item.player_id)
              );
              if (idx >= 0) {
                list[idx] = { ...list[idx], ...item };
                inserted.push(list[idx]);
                continue;
              }
            }
            const nextId =
              item.id ||
              `77777777-7777-4777-8777-${String(mockDb.idCounter++).padStart(12, '0')}`;
            const row = { ...item, id: nextId };
            list.push(row);
            inserted.push(row);
          }
          return { data: Array.isArray(payload) ? inserted : inserted[0], error: null };
        }
        if (op === 'update') {
          mockDb.writeCount += 1;
          const matched = applyFilters(list);
          for (const r of matched) {
            Object.assign(r, payload);
          }
          return { data: matched, error: null };
        }
        if (op === 'delete') {
          mockDb.writeCount += 1;
          const matched = applyFilters(list);
          const matchedSet = new Set(matched);
          mockDb.tables[table] = list.filter((r) => !matchedSet.has(r));
          return { data: matched, error: null };
        }
        return { data: null, error: null };
      };

      const builder = {
        select() {
          return builder;
        },
        insert(p) {
          op = 'insert';
          payload = p;
          return builder;
        },
        upsert(p) {
          op = 'upsert';
          payload = p;
          return builder;
        },
        update(p) {
          op = 'update';
          payload = p;
          return builder;
        },
        delete() {
          op = 'delete';
          return builder;
        },
        eq(col, val) {
          filters.push((r) => String(r?.[col]) === String(val));
          return builder;
        },
        neq(col, val) {
          filters.push((r) => String(r?.[col]) !== String(val));
          return builder;
        },
        in(col, vals) {
          const set = new Set((vals || []).map((v) => String(v)));
          filters.push((r) => set.has(String(r?.[col])));
          return builder;
        },
        ilike(col, pattern) {
          const needle = String(pattern || '').replace(/%/g, '').toLowerCase();
          filters.push((r) => String(r?.[col] || '').toLowerCase().includes(needle));
          return builder;
        },
        gte(col, val) {
          filters.push((r) => r?.[col] >= val);
          return builder;
        },
        lte(col, val) {
          filters.push((r) => r?.[col] <= val);
          return builder;
        },
        or(expr) {
          const clauses = String(expr || '').split(',').map((s) => s.trim());
          filters.push((r) =>
            clauses.some((cl) => {
              const parts = cl.split('.');
              if (parts.length >= 3 && parts[1] === 'eq') {
                return String(r?.[parts[0]]) === String(parts.slice(2).join('.'));
              }
              return true;
            })
          );
          return builder;
        },
        order(col, opts = {}) {
          orders.push({ col, ascending: opts.ascending !== false });
          return builder;
        },
        limit(n) {
          limitVal = Number(n);
          return builder;
        },
        range(from, to) {
          limitVal = to - from + 1;
          return builder;
        },
        maybeSingle() {
          const res = execute();
          if (res.error) return Promise.resolve(res);
          const item = Array.isArray(res.data) ? res.data[0] || null : res.data || null;
          return Promise.resolve({ data: item, error: null });
        },
        single() {
          const res = execute();
          if (res.error) return Promise.resolve(res);
          const item = Array.isArray(res.data) ? res.data[0] || null : res.data || null;
          return Promise.resolve({ data: item, error: null });
        },
        then(resolve, reject) {
          return Promise.resolve(execute()).then(resolve, reject);
        },
      };
      return builder;
    },
  };
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => createInMemorySupabase(),
}));

function makeReqRes({ method = 'POST', query = {}, body = {}, headers = {}, url = '' } = {}) {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    headersSent: false,
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.body = data;
      this.headersSent = true;
      return this;
    },
    send(data) {
      this.body = data;
      this.headersSent = true;
      return this;
    },
  };
  const req = { method, query, body, headers, url };
  return { req, res };
}

function signTwilio(authToken, url, params) {
  const sortedKeys = Object.keys(params || {}).sort();
  const paramString = sortedKeys.reduce((acc, k) => acc + k + String(params[k] ?? ''), '');
  return crypto
    .createHmac('sha1', authToken)
    .update(Buffer.from(url + paramString, 'utf8'))
    .digest('base64');
}

beforeEach(() => {
  mockDb.staff = { id: 'staff-1', user_id: 'staff-u1', venue_id: 10, role: 'manager', display_name: 'Floor Manager' };
  mockDb.tables = {};
  mockDb.rpcs = {};
  mockDb.staffActions = [];
  mockDb.deliveredNotifs = [];
  mockDb.excludedIds = [];
  mockDb.exclusionUnavailable = false;
  mockDb.writeCount = 0;
  mockDb.idCounter = 1;
});

describe('Phase 5 Pure Engine: parseFreerollSmsReply', () => {
  it('parses YES/NO/DEFER/STOP and unknown variants accurately', () => {
    expect(parseFreerollSmsReply('YES!').command).toBe('confirmed');
    expect(parseFreerollSmsReply('y').command).toBe('confirmed');
    expect(parseFreerollSmsReply('Confirm').command).toBe('confirmed');
    expect(parseFreerollSmsReply('in').command).toBe('confirmed');

    expect(parseFreerollSmsReply('NO').command).toBe('declined');
    expect(parseFreerollSmsReply('n').command).toBe('declined');
    expect(parseFreerollSmsReply('Decline').command).toBe('declined');
    expect(parseFreerollSmsReply('out').command).toBe('declined');
    expect(parseFreerollSmsReply('drop').command).toBe('declined');

    expect(parseFreerollSmsReply('DEFER').command).toBe('defer');
    expect(parseFreerollSmsReply('next').command).toBe('defer');
    expect(parseFreerollSmsReply('postpone').command).toBe('defer');

    expect(parseFreerollSmsReply('STOP').command).toBe('stop');
    expect(parseFreerollSmsReply('unsubscribe').command).toBe('stop');

    expect(parseFreerollSmsReply('maybe later').command).toBe('unknown');
    expect(parseFreerollSmsReply('').command).toBe('unknown');
  });
});

describe('Phase 5 Pure Engine: Referral & Ironman Streak Bonuses + Sync Wiring', () => {
  it('calculates Bring-a-Friend referral cap and Consecutive-Week Ironman streak bonus', () => {
    const settings = {
      referral_bonus: {
        enabled: true,
        min_referee_hours: 4,
        bonus_chips_per_referral: 2500,
        max_bonus_chips: 5000,
      },
      ironman_streak: {
        enabled: true,
        min_consecutive_weeks: 3,
        bonus_chips_per_streak: 1500,
        max_bonus_chips: 6000,
      },
    };

    const allRows = [
      { player_id: P1_ID, hours_logged: 20, referred_by_player_id: null },
      // Self-referral must be ignored
      { player_id: P1_ID, hours_logged: 10, referred_by_player_id: P1_ID },
      // Qualified referees (3 >= 4 hrs, 1 below threshold)
      { player_id: P2_ID, hours_logged: 6, referred_by_player_id: P1_ID },
      { player_id: P3_ID, hours_logged: 4.5, referred_by_player_id: P1_ID },
      { player_id: 'p4', hours_logged: 5, referred_by_player_id: P1_ID },
      { player_id: 'p5', hours_logged: 2, referred_by_player_id: P1_ID },
    ];

    const priorSeriesRows = [
      { freeroll_id: PRIOR_2_ID, scheduled_date: '2026-12-08T18:00:00Z', player_id: P1_ID, is_qualified: true },
      { freeroll_id: PRIOR_1_ID, scheduled_date: '2026-12-01T18:00:00Z', player_id: P1_ID, is_qualified: true },
    ];

    const res = computeReferralAndIronmanBonuses({
      qualificationRow: { player_id: P1_ID, is_qualified: true, is_alternate: false },
      allRows,
      priorSeriesRows,
      settings,
    });

    expect(res.referral_count).toBe(3);
    expect(res.referral_bonus_chips).toBe(5000); // capped at max_bonus_chips
    expect(res.streak_weeks).toBe(3);
    expect(res.ironman_bonus_chips).toBe(1500);
    expect(res.total_phase5_bonus_chips).toBe(6500);
  });

  it('wires referral_bonus_chips, streak_weeks, and ironman_bonus_chips during runFreerollQualificationSync', async () => {
    const sb = createInMemorySupabase();
    mockDb.tables.commander_freerolls = [
      { id: PRIOR_2_ID, venue_id: 10, status: 'completed', parent_series_id: PRIOR_1_ID, scheduled_date: '2026-12-08T18:00:00Z' },
      { id: PRIOR_1_ID, venue_id: 10, status: 'completed', parent_series_id: null, scheduled_date: '2026-12-01T18:00:00Z' },
      { id: FR_ID, venue_id: 10, status: 'qualifying', parent_series_id: PRIOR_1_ID },
    ];
    mockDb.tables.commander_freeroll_qualifications = [
      { id: 'prior-q2', freeroll_id: PRIOR_2_ID, player_id: P1_ID, is_qualified: true, is_alternate: false },
      { id: 'prior-q1', freeroll_id: PRIOR_1_ID, player_id: P1_ID, is_qualified: true, is_alternate: false },
      { id: Q2_ID, freeroll_id: FR_ID, player_id: P2_ID, referred_by_player_id: P1_ID, bonus_chips: 0 },
    ];
    mockDb.tables.commander_player_stats = [
      { venue_id: 10, player_id: P1_ID, hours_this_month: 25, total_hours: 25 },
      { venue_id: 10, player_id: P2_ID, hours_this_month: 6, total_hours: 6 },
    ];
    mockDb.tables.profiles = [
      { id: P1_ID, display_name: 'Ironman Alex' },
      { id: P2_ID, display_name: 'Referee Sam' },
    ];

    const freeroll = {
      id: FR_ID,
      venue_id: 10,
      name: 'Weekly Ironman Freeroll',
      parent_series_id: PRIOR_1_ID,
      qualification_type: 'cash_hours',
      qualification_threshold: 10,
      qualification_period: 'monthly',
      settings: {
        referral_bonus: { enabled: true, min_referee_hours: 4, bonus_chips_per_referral: 2000, max_bonus_chips: 8000 },
        ironman_streak: { enabled: true, min_consecutive_weeks: 3, bonus_chips_per_streak: 1500, max_bonus_chips: 6000 },
      },
    };

    const syncRes = await runFreerollQualificationSync(sb, freeroll);
    expect(syncRes.synced_count).toBe(2);

    const p1Row = mockDb.tables.commander_freeroll_qualifications.find(
      (r) => r.freeroll_id === FR_ID && r.player_id === P1_ID
    );
    expect(p1Row).toBeTruthy();
    expect(p1Row.referral_bonus_chips).toBe(2000);
    expect(p1Row.streak_weeks).toBe(3);
    expect(p1Row.ironman_bonus_chips).toBe(1500);
    expect(p1Row.bonus_chips).toBeGreaterThanOrEqual(3500);
  });
});

describe('Phase 5 API: Two-Way SMS Reply Webhook (/api/freerolls/sms-reply)', () => {
  const AUTH_TOKEN = 'twilio-test-secret-token';

  it('rejects missing or invalid Twilio signatures fail-closed with 403', async () => {
    process.env.TWILIO_AUTH_TOKEN = AUTH_TOKEN;
    const { default: handler } = await import('../../pages/api/freerolls/sms-reply');

    const { req: reqMissing, res: resMissing } = makeReqRes({
      method: 'POST',
      headers: { host: 'smarter.poker' },
      body: { From: '+15551112222', Body: 'YES' },
    });
    await handler(reqMissing, resMissing);
    expect(resMissing.statusCode).toBe(403);
    expect(resMissing.body.error.code).toBe('MISSING_SIGNATURE');

    const { req: reqBad, res: resBad } = makeReqRes({
      method: 'POST',
      headers: { host: 'smarter.poker', 'x-twilio-signature': 'bad-signature' },
      body: { From: '+15551112222', Body: 'YES' },
    });
    await handler(reqBad, resBad);
    expect(resBad.statusCode).toBe(403);
    expect(resBad.body.error.code).toBe('INVALID_SIGNATURE');
  });

  it('handles YES confirmation, NO decline with automatic alternate promotion, DEFER via RPC, and STOP without mutating seats', async () => {
    process.env.TWILIO_AUTH_TOKEN = AUTH_TOKEN;
    const { default: handler } = await import('../../pages/api/freerolls/sms-reply');
    const url = 'https://smarter.poker/api/commander/freerolls/sms-reply';

    mockDb.tables.commander_members = [
      { id: 'm1', venue_id: 10, user_id: P1_ID, first_name: 'Alice', last_name: 'A', phone: '(555) 111-2222' },
    ];
    mockDb.tables.commander_freerolls = [
      {
        id: FR_ID,
        venue_id: 10,
        name: 'Sunday $5K Freeroll',
        status: 'qualifying',
        scheduled_date: '2026-12-20T18:00:00Z',
        settings: { double_qualifier_policy: 'defer_next' },
      },
      {
        id: NEXT_FR_ID,
        venue_id: 10,
        name: 'Next Sunday $5K Freeroll',
        status: 'upcoming',
        scheduled_date: '2026-12-27T18:00:00Z',
        settings: {},
      },
    ];
    mockDb.tables.commander_freeroll_qualifications = [
      { id: Q1_ID, freeroll_id: FR_ID, player_id: P1_ID, player_name: 'Alice A', is_qualified: true, is_alternate: false, rsvp_status: 'pending' },
      { id: Q2_ID, freeroll_id: FR_ID, player_id: P2_ID, player_name: 'Alt Bob', is_qualified: true, is_alternate: true, seat_priority: 1, points_earned: 200, hours_logged: 20 },
    ];

    // 1. YES -> confirmed + TwiML
    const yesBody = { From: '+15551112222', Body: 'YES', MessageSid: 'SM1' };
    const { req: reqYes, res: resYes } = makeReqRes({
      method: 'POST',
      url: '/api/commander/freerolls/sms-reply',
      headers: {
        host: 'smarter.poker',
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': signTwilio(AUTH_TOKEN, url, yesBody),
      },
      body: yesBody,
    });
    await handler(reqYes, resYes);
    expect(resYes.statusCode).toBe(200);
    expect(resYes.headers['content-type']).toContain('text/xml');
    expect(resYes.body).toContain('<Response><Message>');
    expect(mockDb.tables.commander_freeroll_qualifications[0].rsvp_status).toBe('confirmed');

    // 2. NO -> declined + top waiting alternate promoted + notified
    const noBody = { From: '+15551112222', Body: 'NO' };
    const { req: reqNo, res: resNo } = makeReqRes({
      method: 'POST',
      url: '/api/commander/freerolls/sms-reply',
      headers: {
        host: 'smarter.poker',
        'x-twilio-signature': signTwilio(AUTH_TOKEN, url, noBody),
      },
      body: noBody,
    });
    await handler(reqNo, resNo);
    expect(resNo.statusCode).toBe(200);
    expect(mockDb.tables.commander_freeroll_qualifications[0].rsvp_status).toBe('declined');
    expect(mockDb.tables.commander_freeroll_qualifications[1].is_alternate).toBe(false);
    expect(mockDb.tables.commander_freeroll_qualifications[1].is_qualified).toBe(true);
    expect(mockDb.deliveredNotifs.some((n) => n.player_id === P2_ID)).toBe(true);

    // 3. DEFER -> calls commander_freeroll_defer_or_voucher RPC with p_mode: 'defer'
    const rpcCalls = [];
    mockDb.rpcs.commander_freeroll_defer_or_voucher = (args) => {
      rpcCalls.push(args);
      return { data: 'ok', error: null };
    };
    const deferBody = { From: '+15551112222', Body: 'DEFER' };
    const { req: reqDefer, res: resDefer } = makeReqRes({
      method: 'POST',
      url: '/api/commander/freerolls/sms-reply',
      headers: {
        host: 'smarter.poker',
        'x-twilio-signature': signTwilio(AUTH_TOKEN, url, deferBody),
      },
      body: deferBody,
    });
    await handler(reqDefer, resDefer);
    expect(resDefer.statusCode).toBe(200);
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]).toMatchObject({
      p_venue_id: 10,
      p_freeroll_id: FR_ID,
      p_qualification_id: Q1_ID,
      p_mode: 'defer',
      p_target_freeroll_id: NEXT_FR_ID,
    });

    // 4. STOP -> compliant opt-out without mutating seats
    const writesBeforeStop = mockDb.writeCount;
    const stopBody = { From: '+15551112222', Body: 'STOP' };
    const { req: reqStop, res: resStop } = makeReqRes({
      method: 'POST',
      url: '/api/commander/freerolls/sms-reply',
      headers: {
        host: 'smarter.poker',
        'x-twilio-signature': signTwilio(AUTH_TOKEN, url, stopBody),
      },
      body: stopBody,
    });
    await handler(reqStop, resStop);
    expect(resStop.statusCode).toBe(200);
    expect(resStop.body.data.opted_out).toBe(true);
    // STOP persists a single TCPA opt-out row to newsletter_subscribers without mutating qualification seats
    expect(mockDb.writeCount).toBe(writesBeforeStop + 1);
  });
});

describe('Phase 5 Operations: Feeder Ladder, Alternate Call-Up Countdown & Winner Recap', () => {
  it('advances top finishers to same-venue feeder target, blocks excluded players, and auto-triggers on chop & sync', async () => {
    const { default: handler } = await import('../../pages/api/freerolls/[id]/operations');
    mockDb.excludedIds = [EXCLUDED_ID];
    mockDb.tables.commander_freerolls = [
      {
        id: FR_ID,
        venue_id: 10,
        name: 'Weekly Feeder',
        status: 'running',
        prize_pool: 2000,
        feeder_target_freeroll_id: TARGET_FR_ID,
        settings: {
          feeder_ladder: { enabled: true, target_freeroll_id: TARGET_FR_ID, top_n_advance: 2, advance_bonus_chips: 3000 },
        },
      },
      {
        id: TARGET_FR_ID,
        venue_id: 10,
        name: 'Monthly Championship',
        status: 'qualifying',
        settings: { stack_config: { base_chips: 20000 } },
      },
      {
        id: OTHER_VENUE_FR_ID,
        venue_id: 99,
        name: 'Other Club Finale',
        status: 'qualifying',
        settings: {},
      },
    ];
    mockDb.tables.commander_freeroll_qualifications = [
      { id: Q1_ID, freeroll_id: FR_ID, player_id: P1_ID, player_name: 'Winner One', is_qualified: true, is_alternate: false },
      { id: Q2_ID, freeroll_id: FR_ID, player_id: EXCLUDED_ID, player_name: 'Banned Two', is_qualified: true, is_alternate: false },
    ];

    // Cross-venue feeder target must be rejected with 403
    const { req: reqCross, res: resCross } = makeReqRes({
      method: 'POST',
      query: { id: FR_ID },
      body: {
        action: 'advance_feeder_seats',
        target_freeroll_id: OTHER_VENUE_FR_ID,
        winners: [{ finish_position: 1, player_id: P1_ID, player_name: 'Winner One' }],
      },
    });
    await handler(reqCross, resCross);
    expect(resCross.statusCode).toBe(403);

    // Final table chop auto-advances eligible top finishers & filters excluded player
    const { req: reqChop, res: resChop } = makeReqRes({
      method: 'POST',
      query: { id: FR_ID },
      body: {
        action: 'record_final_table_chop',
        method: 'icm',
        remaining_players: [
          { player_id: P1_ID, player_name: 'Winner One', chips: 60000 },
          { player_id: EXCLUDED_ID, player_name: 'Banned Two', chips: 40000 },
        ],
        remaining_payouts: [1200, 800],
      },
    });
    await handler(reqChop, resChop);
    expect(resChop.statusCode).toBe(200);
    expect(resChop.body.data.feeder_advancement.advanced_count).toBe(1);
    expect(resChop.body.data.feeder_advancement.excluded_blocked_count).toBe(1);

    const targetQual = mockDb.tables.commander_freeroll_qualifications.find(
      (r) => r.freeroll_id === TARGET_FR_ID && r.player_id === P1_ID
    );
    expect(targetQual).toBeTruthy();
    expect(targetQual.is_qualified).toBe(true);
    expect(targetQual.bonus_chips).toBe(3000);

    const sourceQual = mockDb.tables.commander_freeroll_qualifications.find((r) => r.id === Q1_ID);
    expect(sourceQual.advanced_to_freeroll_id).toBe(TARGET_FR_ID);
  });

  it('runs the full alternate call-up countdown lifecycle: call -> expire (skip to next) -> claim', async () => {
    const { default: handler } = await import('../../pages/api/freerolls/[id]/operations');
    mockDb.tables.commander_freerolls = [
      {
        id: FR_ID,
        venue_id: 10,
        name: 'Saturday Freeroll',
        status: 'running',
        alternate_call_state: null,
        settings: { alternate_callup: { enabled: true, claim_countdown_minutes: 5 } },
      },
    ];
    mockDb.tables.commander_freeroll_qualifications = [
      { id: Q1_ID, freeroll_id: FR_ID, player_id: P1_ID, player_name: 'Alt First', is_qualified: true, is_alternate: true, seat_priority: 1 },
      { id: Q2_ID, freeroll_id: FR_ID, player_id: P2_ID, player_name: 'Alt Second', is_qualified: true, is_alternate: true, seat_priority: 2 },
    ];

    // 1. call_next_alternate -> calls Q1_ID
    const { req: reqCall, res: resCall } = makeReqRes({
      method: 'POST',
      query: { id: FR_ID },
      body: { action: 'call_next_alternate' },
    });
    await handler(reqCall, resCall);
    expect(resCall.statusCode).toBe(200);
    expect(resCall.body.data.alternate_call_state.active).toBe(true);
    expect(resCall.body.data.alternate_call_state.qualification_id).toBe(Q1_ID);
    expect(mockDb.deliveredNotifs.some((n) => n.player_id === P1_ID)).toBe(true);

    // 2. expire_called_alternate -> skips Q1_ID and calls Q2_ID immediately
    const { req: reqExp, res: resExp } = makeReqRes({
      method: 'POST',
      query: { id: FR_ID },
      body: { action: 'expire_called_alternate' },
    });
    await handler(reqExp, resExp);
    expect(resExp.statusCode).toBe(200);
    expect(resExp.body.data.alternate_call_state.active).toBe(true);
    expect(resExp.body.data.alternate_call_state.qualification_id).toBe(Q2_ID);
    expect(resExp.body.data.alternate_call_state.skipped_ids).toContain(Q1_ID);

    // 3. claim_called_alternate -> promotes Q2_ID and clears active call
    const { req: reqClaim, res: resClaim } = makeReqRes({
      method: 'POST',
      query: { id: FR_ID },
      body: { action: 'claim_called_alternate' },
    });
    await handler(reqClaim, resClaim);
    expect(resClaim.statusCode).toBe(200);
    expect(resClaim.body.data.alternate_call_state.active).toBe(false);
    const q2 = mockDb.tables.commander_freeroll_qualifications.find((r) => r.id === Q2_ID);
    expect(q2.is_alternate).toBe(false);
    expect(q2.is_qualified).toBe(true);
  });

  it('generates and persists winner spotlight recap and optional social draft post', async () => {
    const { default: handler } = await import('../../pages/api/freerolls/[id]/operations');
    mockDb.tables.poker_venues = [
      { id: 10, name: 'The Lodge Card Club', social_hub_page_id: PAGE_ID },
    ];
    mockDb.tables.commander_freerolls = [
      {
        id: FR_ID,
        venue_id: 10,
        name: 'Monthly $10K Freeroll',
        status: 'completed',
        prize_pool: 10000,
        completed_payout_total: 10000,
        completed_winners: [
          { finish_position: 1, player_id: P1_ID, player_name: 'Champ Dana', payout_amount: 4000 },
          { finish_position: 2, player_id: P2_ID, player_name: 'Runner-Up Ray', payout_amount: 2500 },
        ],
        chop_agreement: { method: 'icm' },
        settings: {},
      },
      {
        id: NEXT_FR_ID,
        venue_id: 10,
        name: 'Next Month $10K Freeroll',
        status: 'upcoming',
        scheduled_date: '2027-01-15T18:00:00Z',
        prize_pool: 10000,
      },
    ];
    mockDb.tables.commander_freeroll_qualifications = [
      { id: Q1_ID, freeroll_id: FR_ID, hours_logged: 42.5, is_qualified: true, is_alternate: false },
      { id: Q2_ID, freeroll_id: FR_ID, hours_logged: 31.5, is_qualified: true, is_alternate: false },
    ];

    const { req, res } = makeReqRes({
      method: 'POST',
      query: { id: FR_ID },
      body: { action: 'generate_winner_recap', queue_social_draft: true },
    });
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    const recap = res.body.data.winner_recap_payload;
    expect(recap.champion_name).toBe('Champ Dana');
    expect(recap.champion_payout).toBe(4000);
    expect(recap.total_hours_logged).toBe(74);
    expect(recap.chop_method).toBe('ICM');
    expect(recap.next_event_teaser).toContain('Next Month $10K Freeroll');
    expect(res.body.data.social_draft_id).toBeTruthy();
    expect(mockDb.tables.social_page_posts).toHaveLength(1);
    expect(mockDb.tables.social_page_posts[0].visibility).toBe('admins');
  });
});

describe('Phase 5 APIs: Dry-Run Simulator (/simulate) & Historical Optimizer (/optimizer)', () => {
  it('simulates event-day with ZERO DB writes and generates a 24-player sample cohort when empty', async () => {
    const { default: handler } = await import('../../pages/api/freerolls/[id]/simulate');
    mockDb.tables.commander_freerolls = [
      {
        id: FR_ID,
        venue_id: 10,
        name: 'Dry-Run Test Freeroll',
        qualification_type: 'cash_hours',
        qualification_threshold: 20,
        prize_pool: 5000,
        settings: {},
      },
    ];
    mockDb.tables.commander_freeroll_qualifications = [];

    const writesBefore = mockDb.writeCount;
    const { req, res } = makeReqRes({
      method: 'POST',
      query: { id: FR_ID },
      body: {
        overrides: {
          qualification_threshold: 16,
          prize_pool: 8000,
          seats_per_table: 8,
          base_chips: 20000,
        },
      },
    });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(mockDb.writeCount).toBe(writesBefore);
    expect(res.body.data.is_dry_run).toBe(true);
    expect(res.body.data.sample_used).toBe(true);
    expect(res.body.data.tracked_count).toBe(24);
    expect(res.body.data.qualified_count).toBeGreaterThan(0);
    expect(res.body.data.total_chips_in_play).toBeGreaterThan(0);
    expect(res.body.data.payout_breakdown.length).toBeGreaterThan(0);
    expect(res.body.data.tax_flags).toBeTruthy();
    expect(res.body.data.projected_roi).toBeTruthy();
  });

  it('computes calibrated turnout rates when >= 2 past events exist and falls back to 92%/55% when < 2', async () => {
    const freeroll = {
      id: FR_ID,
      venue_id: 10,
      name: 'Optimizer Freeroll',
      qualification_threshold: 20,
      prize_pool: 5000,
      settings: {},
    };
    const currentRows = [
      { id: Q1_ID, is_qualified: true, is_alternate: false, rsvp_status: 'confirmed', hours_logged: 24 },
      { id: Q2_ID, is_qualified: true, is_alternate: false, rsvp_status: 'pending', hours_logged: 21 },
      { id: Q3_ID, is_qualified: false, is_alternate: false, rsvp_status: 'pending', hours_logged: 18 },
    ];

    const uncalibrated = computeHistoricalTurnoutAndOptimizer({
      freeroll,
      historicalSnapshots: [],
      historicalEvents: [],
      currentRows,
      scenarioThreshold: 25,
    });
    expect(uncalibrated.calibration.calibrated).toBe(false);
    expect(uncalibrated.calibration.confirmed_show_rate).toBe(0.92);
    expect(uncalibrated.calibration.pending_show_rate).toBe(0.55);
    expect(uncalibrated.scenarios).toHaveLength(4);

    // Now test via API handler with 2 completed historical snapshots
    const { default: handler } = await import('../../pages/api/freerolls/[id]/optimizer');
    mockDb.tables.commander_freerolls = [
      freeroll,
      { id: PRIOR_1_ID, venue_id: 10, status: 'completed', scheduled_date: '2026-12-01T18:00:00Z' },
      { id: PRIOR_2_ID, venue_id: 10, status: 'completed', scheduled_date: '2026-12-08T18:00:00Z' },
    ];
    mockDb.tables.commander_freeroll_snapshots = [
      {
        id: 'snap-1',
        freeroll_id: PRIOR_1_ID,
        venue_id: 10,
        qualified_count: 10,
        roster_snapshot: Array.from({ length: 10 }, (_, i) => ({
          is_qualified: true,
          is_alternate: false,
          rsvp_status: i < 6 ? 'confirmed' : 'pending',
          checked_in_at: i < 8 ? '2026-12-01T17:45:00Z' : null,
        })),
      },
      {
        id: 'snap-2',
        freeroll_id: PRIOR_2_ID,
        venue_id: 10,
        qualified_count: 10,
        roster_snapshot: Array.from({ length: 10 }, (_, i) => ({
          is_qualified: true,
          is_alternate: false,
          rsvp_status: i < 6 ? 'confirmed' : 'pending',
          checked_in_at: i < 7 ? '2026-12-08T17:45:00Z' : null,
        })),
      },
    ];
    mockDb.tables.commander_freeroll_qualifications = currentRows.map((r) => ({ ...r, freeroll_id: FR_ID }));

    const { req, res } = makeReqRes({
      method: 'POST',
      query: { id: FR_ID },
      body: { scenario_threshold: 18 },
    });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.data.calibration.calibrated).toBe(true);
    expect(res.body.data.calibration.sample_event_count).toBe(2);
    expect(res.body.data.calibration.overall_show_rate).toBe(0.75);
    expect(res.body.data.scenarios.some((s) => s.threshold === 18)).toBe(true);
    expect(res.body.data.recommended_scenario).toBeTruthy();
  });
});

describe('Phase 5 Static Repository Law Guards', () => {
  const OWNED_FILES = [
    'src/lib/commander/freerollPhase5Engine.js',
    'pages/api/freerolls/sms-reply.js',
    'pages/api/freerolls/[id]/simulate.js',
    'pages/api/freerolls/[id]/optimizer.js',
    'pages/api/freerolls/[id]/operations.js',
    'src/lib/commander/freerollSyncEngine.js',
  ];

  it('enforces zero .toISOString().slice(...), zero .limit(> 1000), and zero em-dashes across all owned files', () => {
    for (const rel of OWNED_FILES) {
      const src = read(rel);
      expect(src, `${rel} must not use .toISOString().slice(`).not.toMatch(/\.toISOString\(\)\.slice\(/);
      expect(src, `${rel} must not contain em-dash`).not.toContain('\u2014');
      const limitMatches = [...src.matchAll(/\.limit\(\s*(\d+)\s*\)/g)];
      for (const m of limitMatches) {
        expect(Number(m[1]), `${rel} has .limit(${m[1]}) > 1000`).toBeLessThanOrEqual(1000);
      }
    }
  });
});
