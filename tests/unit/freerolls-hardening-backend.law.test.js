/**
 * Commander Backend Hardening Regression Law Tests
 * Covers all 15 permanent root-cause backend security, API, engine & cron fixes.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import crypto from 'crypto';
import {
  computeProgressivePool,
  buildOfficialHouseRulesSpec,
} from '../../src/lib/commander/freerollOperations';
import { parseFreerollSmsReply } from '../../src/lib/commander/freerollPhase5Engine';
import {
  createWalletPassVerificationToken,
  verifyWalletPassToken,
  buildNativeWalletPassPayload,
} from '../../src/lib/commander/freerollCompliancePack';
import {
  createSignedRsvpToken,
  consumeSignedRsvpNonce,
  deliverFreerollNotifications,
} from '../../src/lib/commander/freerollDelivery';
import { runFreerollQualificationSync } from '../../src/lib/commander/freerollSyncEngine';
import { computeTableSeatFreerollProgress } from '../../pages/api/freerolls/seat-progress';

const FR_ID = '11111111-1111-4111-8111-111111111111';
const FR2_ID = '22222222-2222-4222-8222-222222222222';
const Q1_ID = '33333333-3333-4333-8333-333333333333';
const Q2_ID = '44444444-4444-4444-8444-444444444444';
const Q3_ID = '55555555-5555-4555-8555-555555555555';
const P1_ID = '66666666-6666-4666-8666-666666666666';
const P2_ID = '77777777-7777-4777-8777-777777777777';
const P3_ID = '88888888-8888-4888-8888-888888888888';
const PAGE_OWN = '99999999-9999-4999-8999-999999999999';
const PAGE_OTHER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function createMockRes() {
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
    json(payload) {
      this.body = payload;
      this.headersSent = true;
      return this;
    },
    send(payload) {
      this.body = payload;
      this.headersSent = true;
      return this;
    },
  };
  return res;
}

function signTwilio(authToken, url, params) {
  const sortedKeys = Object.keys(params).sort();
  const str = url + sortedKeys.reduce((acc, k) => acc + k + String(params[k] ?? ''), '');
  return crypto.createHmac('sha1', authToken).update(Buffer.from(str, 'utf8')).digest('base64');
}

function createInMemorySupabase(initialTables = {}, { rpcImpl = null, errorOnTable = {} } = {}) {
  const tables = {};
  for (const [k, v] of Object.entries(initialTables)) {
    tables[k] = Array.isArray(v) ? v.map((r) => ({ ...r })) : [];
  }
  const logs = {
    inserts: [],
    updates: [],
    upserts: [],
    queries: [],
  };

  const applyFilters = (rows, filters) =>
    rows.filter((row) =>
      filters.every((f) => {
        const val = row?.[f.col];
        if (f.op === 'eq') return String(val) === String(f.val);
        if (f.op === 'neq') return String(val) !== String(f.val);
        if (f.op === 'in') return (f.val || []).map(String).includes(String(val));
        if (f.op === 'is') return f.val === null ? val === null || val === undefined : val === f.val;
        if (f.op === 'ilike') {
          const pat = String(f.val || '').replace(/%/g, '').toLowerCase();
          return String(val || '').toLowerCase().includes(pat);
        }
        return true;
      })
    );

  const makeChain = (tableName) => {
    const state = {
      table: tableName,
      op: 'select',
      payload: null,
      filters: [],
      orders: [],
      limitVal: null,
      singleMode: null,
    };

    const exec = async () => {
      logs.queries.push({ table: tableName, op: state.op, filters: [...state.filters] });
      if (errorOnTable[tableName]) {
        const e = errorOnTable[tableName];
        return { data: null, error: typeof e === 'function' ? e(state) : e };
      }
      if (!tables[tableName]) tables[tableName] = [];

      if (state.op === 'insert') {
        const arr = Array.isArray(state.payload) ? state.payload : [state.payload];
        const inserted = arr.map((r, idx) => ({
          id: r.id || `${tableName}-${tables[tableName].length + idx + 1}`,
          ...r,
        }));
        tables[tableName].push(...inserted);
        logs.inserts.push({ table: tableName, rows: inserted });
        if (state.singleMode === 'maybeSingle') return { data: inserted[0] || null, error: null };
        return { data: inserted, error: null };
      }

      if (state.op === 'upsert') {
        const arr = Array.isArray(state.payload) ? state.payload : [state.payload];
        logs.upserts.push({ table: tableName, rows: arr });
        for (const r of arr) {
          tables[tableName].push({ ...r });
        }
        return { data: arr, error: null };
      }

      if (state.op === 'update') {
        const matched = applyFilters(tables[tableName], state.filters);
        for (const row of matched) {
          Object.assign(row, state.payload);
        }
        logs.updates.push({
          table: tableName,
          payload: state.payload,
          filters: [...state.filters],
          matchedCount: matched.length,
        });
        if (state.singleMode === 'maybeSingle') return { data: matched[0] || null, error: null };
        return { data: matched, error: null };
      }

      if (state.op === 'delete') {
        const matched = applyFilters(tables[tableName], state.filters);
        tables[tableName] = tables[tableName].filter((r) => !matched.includes(r));
        return { data: matched, error: null };
      }

      let rows = applyFilters(tables[tableName], state.filters);
      if (state.limitVal !== null) rows = rows.slice(0, state.limitVal);
      if (state.singleMode === 'maybeSingle') return { data: rows[0] || null, error: null };
      return { data: rows, error: null };
    };

    const chain = {
      select() {
        return chain;
      },
      insert(payload) {
        state.op = 'insert';
        state.payload = payload;
        return chain;
      },
      upsert(payload) {
        state.op = 'upsert';
        state.payload = payload;
        return chain;
      },
      update(payload) {
        state.op = 'update';
        state.payload = payload;
        return chain;
      },
      delete() {
        state.op = 'delete';
        return chain;
      },
      eq(col, val) {
        state.filters.push({ op: 'eq', col, val });
        return chain;
      },
      neq(col, val) {
        state.filters.push({ op: 'neq', col, val });
        return chain;
      },
      in(col, val) {
        state.filters.push({ op: 'in', col, val });
        return chain;
      },
      is(col, val) {
        state.filters.push({ op: 'is', col, val });
        return chain;
      },
      ilike(col, val) {
        state.filters.push({ op: 'ilike', col, val });
        return chain;
      },
      or() {
        return chain;
      },
      gte() {
        return chain;
      },
      lte() {
        return chain;
      },
      order(col, opts) {
        state.orders.push({ col, opts });
        return chain;
      },
      range() {
        return chain;
      },
      limit(n) {
        state.limitVal = n;
        return chain;
      },
      maybeSingle() {
        state.singleMode = 'maybeSingle';
        return exec();
      },
      then(resolve, reject) {
        return exec().then(resolve, reject);
      },
    };
    return chain;
  };

  return {
    tables,
    logs,
    from: (t) => makeChain(t),
    rpc: rpcImpl || (async () => ({ data: 'ok', error: null })),
  };
}

describe('Backend Hardening Suite (All 15 Root-Cause Fixes)', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ---------------------------------------------------------------------------
  // FIX 1: Cross-tenant social_page_posts IDOR in handleGenerateWinnerRecap
  // ---------------------------------------------------------------------------
  it('Fix 1: rejects cross-tenant page_id with 403 and uses venue.social_hub_page_id exclusively', async () => {
    const mockSb = createInMemorySupabase({
      commander_freerolls: [
        {
          id: FR_ID,
          venue_id: 10,
          name: 'Sunday Major',
          status: 'completed',
          prize_pool: 5000,
          completed_winners: [{ finish_position: 1, player_name: 'Alice Winner', payout_amount: 2500 }],
          settings: {},
        },
      ],
      poker_venues: [{ id: 10, name: 'Test Room', social_hub_page_id: PAGE_OWN }],
      commander_freeroll_qualifications: [{ freeroll_id: FR_ID, hours_logged: 20, is_qualified: true, is_alternate: false }],
      social_page_posts: [],
    });

    vi.doMock('../../src/lib/supabaseServerClient', () => ({ createClient: () => mockSb }));
    vi.doMock('../../src/lib/commander/auth', () => ({
      guardStaff: async () => ({ id: 'staff-1', venue_id: 10, role: 'manager', display_name: 'Mgr' }),
    }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));

    const { default: handler } = await import('../../pages/api/freerolls/[id]/operations');

    // Cross-tenant page_id -> 403, zero social_page_posts inserts
    const res403 = createMockRes();
    await handler(
      {
        method: 'POST',
        query: { id: FR_ID },
        body: { action: 'generate_winner_recap', queue_social_draft: true, page_id: PAGE_OTHER },
      },
      res403
    );
    expect(res403.statusCode).toBe(403);
    expect(mockSb.tables.social_page_posts).toHaveLength(0);

    // Omitted page_id -> uses venue.social_hub_page_id exclusively
    const res200 = createMockRes();
    await handler(
      {
        method: 'POST',
        query: { id: FR_ID },
        body: { action: 'generate_winner_recap', queue_social_draft: true },
      },
      res200
    );
    expect(res200.statusCode).toBe(200);
    expect(mockSb.tables.social_page_posts).toHaveLength(1);
    expect(mockSb.tables.social_page_posts[0].page_id).toBe(PAGE_OWN);
  });

  // ---------------------------------------------------------------------------
  // FIX 2: sms-reply.js + freerollPhase5Engine.js
  // ---------------------------------------------------------------------------
  it('Fix 2: parses START, persists STOP/START to newsletter_subscribers, enforces supervisor+venue on guardStaff, filters declined/no_show alts with is_alternate=true', async () => {
    expect(parseFreerollSmsReply('START').command).toBe('start');
    expect(parseFreerollSmsReply('resubscribe!').command).toBe('start');
    expect(parseFreerollSmsReply('STOP').command).toBe('stop');

    const mockSb = createInMemorySupabase({
      newsletter_subscribers: [],
      commander_members: [
        { id: 'm1', venue_id: 10, user_id: P1_ID, first_name: 'Alice', last_name: 'A', phone: '+15551112222' },
      ],
      commander_freerolls: [
        { id: FR_ID, venue_id: 10, name: 'Weekly FR', status: 'qualifying', scheduled_date: '2026-12-20T18:00:00Z', settings: {} },
      ],
      commander_freeroll_qualifications: [
        { id: Q1_ID, freeroll_id: FR_ID, player_id: P1_ID, player_name: 'Alice A', is_qualified: true, is_alternate: false, rsvp_status: 'pending' },
        { id: Q2_ID, freeroll_id: FR_ID, player_id: P2_ID, player_name: 'Bob Declined', is_qualified: true, is_alternate: true, rsvp_status: 'declined', seat_priority: 1 },
        { id: Q3_ID, freeroll_id: FR_ID, player_id: P3_ID, player_name: 'Cara Waiting', is_qualified: true, is_alternate: true, rsvp_status: 'pending', seat_priority: 2 },
      ],
      commander_notifications: [],
    });

    let currentStaff = { id: 'staff-dealer', venue_id: 10, role: 'dealer' };
    vi.doMock('../../src/lib/supabaseServerClient', () => ({ createClient: () => mockSb }));
    vi.doMock('../../src/lib/commander/auth', () => ({
      guardStaff: async () => currentStaff,
    }));
    vi.doMock('../../src/lib/commander/selfExclusionGuard', () => ({
      getExcludedPlayerIdsForVenue: async () => [],
    }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));

    const { default: handler } = await import('../../pages/api/freerolls/sms-reply');

    // Non-supervisor staff (dealer) -> 403
    const resDealer = createMockRes();
    await handler(
      {
        method: 'POST',
        headers: { 'x-staff-session': 'tok' },
        body: { From: '+15551112222', Body: 'YES' },
      },
      resDealer
    );
    expect(resDealer.statusCode).toBe(403);

    // Supervisor from wrong venue (venue 99) -> scoped out (no match)
    currentStaff = { id: 'staff-mgr', venue_id: 99, role: 'manager' };
    const resWrongVenue = createMockRes();
    await handler(
      {
        method: 'POST',
        headers: { 'x-staff-session': 'tok' },
        body: { From: '+15551112222', Body: 'YES' },
      },
      resWrongVenue
    );
    expect(resWrongVenue.statusCode).toBe(200);
    expect(resWrongVenue.body.data.matched).toBe(false);

    // Supervisor from venue 10: STOP persists is_active: false, START persists is_active: true
    currentStaff = { id: 'staff-mgr', venue_id: 10, role: 'manager' };
    const resStop = createMockRes();
    await handler(
      {
        method: 'POST',
        headers: { 'x-staff-session': 'tok' },
        body: { From: '+15551112222', Body: 'STOP' },
      },
      resStop
    );
    expect(resStop.statusCode).toBe(200);
    expect(mockSb.logs.upserts.some((u) => u.table === 'newsletter_subscribers' && u.rows[0].email === 'sms:+15551112222' && u.rows[0].is_active === false)).toBe(true);

    const resStart = createMockRes();
    await handler(
      {
        method: 'POST',
        headers: { 'x-staff-session': 'tok' },
        body: { From: '+15551112222', Body: 'START' },
      },
      resStart
    );
    expect(resStart.statusCode).toBe(200);
    expect(resStart.body.data.resubscribed).toBe(true);
    expect(mockSb.logs.upserts.some((u) => u.table === 'newsletter_subscribers' && u.rows[0].email === 'sms:+15551112222' && u.rows[0].is_active === true)).toBe(true);

    // NO decline -> skips Q2 (declined) and promotes Q3 with .eq('is_alternate', true)
    const resNo = createMockRes();
    await handler(
      {
        method: 'POST',
        headers: { 'x-staff-session': 'tok' },
        body: { From: '+15551112222', Body: 'NO' },
      },
      resNo
    );
    expect(resNo.statusCode).toBe(200);
    expect(resNo.body.data.promoted_alternate?.qualification_id).toBe(Q3_ID);
    const promUpd = mockSb.logs.updates.find(
      (u) => u.table === 'commander_freeroll_qualifications' && u.payload?.is_alternate === false
    );
    expect(promUpd).toBeTruthy();
    expect(promUpd.filters.some((f) => f.col === 'is_alternate' && f.val === true)).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // FIX 3: my.js + freerollDelivery.js RSVP token replay, action binding, status & fail-closed
  // ---------------------------------------------------------------------------
  it('Fix 3: enforces single-use nonce replay (409), binds targetStatus to verified.status, rejects completed/cancelled, and fails closed on DB error', async () => {
    // Unit test consumeSignedRsvpNonce fail-closed on unexpected DB error vs 42P01 skip
    const errSb = createInMemorySupabase({}, {
      errorOnTable: { commander_freeroll_rsvp_nonces: { code: '57014', message: 'connection timeout' } },
    });
    const failClosed = await consumeSignedRsvpNonce(errSb, {
      freerollId: FR_ID,
      qualificationId: Q1_ID,
      playerId: P1_ID,
      venueId: 10,
      status: 'confirmed',
      jti: 'jti-err-1',
      exp: Date.now() + 60000,
    });
    expect(failClosed.ok).toBe(false);
    expect(failClosed.error).toBeTruthy();

    const missingTableSb = createInMemorySupabase({}, {
      errorOnTable: { commander_freeroll_rsvp_nonces: { code: '42P01', message: 'relation does not exist' } },
    });
    const skippedRes = await consumeSignedRsvpNonce(missingTableSb, {
      freerollId: FR_ID,
      qualificationId: Q1_ID,
      playerId: P1_ID,
      venueId: 10,
      status: 'confirmed',
      jti: 'jti-missing-1',
      exp: Date.now() + 60000,
    });
    expect(skippedRes.ok).toBe(true);
    expect(skippedRes.skipped).toBe(true);

    // End-to-end handler test for my.js
    const mockSb = createInMemorySupabase({
      commander_freerolls: [
        { id: FR_ID, venue_id: 10, status: 'qualifying' },
        { id: FR2_ID, venue_id: 10, status: 'completed' },
      ],
      commander_freeroll_qualifications: [
        { id: Q1_ID, freeroll_id: FR_ID, player_id: P1_ID, rsvp_status: 'pending' },
      ],
      commander_freeroll_rsvp_nonces: [],
    });

    vi.doMock('../../src/lib/supabaseServerClient', () => ({ createClient: () => mockSb }));
    vi.doMock('../../src/lib/commander/auth', () => ({
      getUser: async () => ({ id: P1_ID }),
      verifyStaffSession: async () => ({ error: { status: 401 } }),
    }));
    vi.doMock('../../src/lib/commander/selfExclusionGuard', () => ({
      checkPlayerSelfExclusion: async () => ({ excluded: false, unavailable: false }),
      EXCLUSION_CHECK_UNAVAILABLE_MESSAGE: 'Unavailable',
    }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));

    const { default: myHandler } = await import('../../pages/api/freerolls/my');

    // Completed freeroll rejected with 409
    const closedToken = createSignedRsvpToken({
      freerollId: FR2_ID,
      qualificationId: Q1_ID,
      playerId: P1_ID,
      venueId: 10,
      status: 'confirmed',
    });
    const resClosed = createMockRes();
    await myHandler({ method: 'POST', headers: {}, body: { action: 'rsvp_token', rsvp_token: closedToken } }, resClosed);
    expect(resClosed.statusCode).toBe(409);

    // Confirmed token with body trying to flip to 'declined' -> stays 'confirmed'
    const confirmToken = createSignedRsvpToken({
      freerollId: FR_ID,
      qualificationId: Q1_ID,
      playerId: P1_ID,
      venueId: 10,
      status: 'confirmed',
    });
    const resFirst = createMockRes();
    await myHandler(
      { method: 'POST', headers: {}, body: { action: 'rsvp_token', rsvp_token: confirmToken, rsvp_status: 'declined' } },
      resFirst
    );
    expect(resFirst.statusCode).toBe(200);
    expect(resFirst.body.data.rsvp_status).toBe('confirmed');

    // Replay same token -> 409 TOKEN_ALREADY_USED
    const resReplay = createMockRes();
    await myHandler(
      { method: 'POST', headers: {}, body: { action: 'rsvp_token', rsvp_token: confirmToken } },
      resReplay
    );
    expect(resReplay.statusCode).toBe(409);
    expect(resReplay.body.error.code).toBe('TOKEN_ALREADY_USED');
  });

  // ---------------------------------------------------------------------------
  // FIX 4: public.js completed status, recap masking, safe settings, off_peak_bonus
  // ---------------------------------------------------------------------------
  it('Fix 4: resolves completed freeroll by ID, masks winner_recap_payload PII, exposes safe settings & off_peak_bonus', async () => {
    const mockSb = createInMemorySupabase({
      commander_freerolls: [
        {
          id: FR_ID,
          venue_id: 10,
          name: 'Fall Championship',
          status: 'completed',
          is_public: true,
          prize_pool: 10000,
          progressive_pool_accrued: 0,
          settings: {
            off_peak_multiplier: 2,
            off_peak_schedule: 'Mon-Thu 10AM-4PM',
            tv_display: { refresh_seconds: 20, show_bubble: true, secret_key: 'strip-me' },
            payout_config: { preset: 'top_3_heavy', chop_policy: 'icm_allowed' },
            tournament_config: { starting_blinds: '100/200', blind_level_minutes: 20 },
            points_config: { stake_multipliers: { low: 1, mid: 1.5, high: 2.5 } },
          },
          winner_recap_payload: {
            headline: 'Daniel Negreanu Wins Fall Championship For $5,000',
            champion_name: 'Daniel Negreanu',
            social_caption: 'Congratulations To Daniel Negreanu And Phil Ivey For Taking Down Fall Championship!',
            winners_summary: [
              { finish_position: 1, player_name: 'Daniel Negreanu', payout_amount: 5000 },
              { finish_position: 2, player_name: 'Phil Ivey', payout_amount: 3000 },
            ],
          },
        },
      ],
      commander_freeroll_qualifications: [],
    });

    vi.doMock('../../src/lib/supabaseServerClient', () => ({ createClient: () => mockSb }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));

    const { default: publicHandler } = await import('../../pages/api/freerolls/public');

    const res = createMockRes();
    await publicHandler({ method: 'GET', query: { freeroll_id: FR_ID }, headers: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.freerolls).toHaveLength(1);

    const item = res.body.data.freerolls[0];
    expect(item.status).toBe('completed');
    // Zero full last names anywhere in winner_recap_payload
    const recapJson = JSON.stringify(item.winner_recap_payload);
    expect(recapJson).not.toContain('Negreanu');
    expect(recapJson).not.toContain('Ivey');
    expect(item.winner_recap_payload.winners_summary[0].player_name).toBeUndefined();
    expect(item.winner_recap_payload.winners_summary[0].display_name).toBe('Daniel N.');
    expect(item.winner_recap_payload.champion_name).toBe('Daniel N.');

    // Safe settings included, secret stripped
    expect(item.settings.tv_display.refresh_seconds).toBe(20);
    expect(item.settings.tv_display.secret_key).toBeUndefined();
    expect(item.settings.payout_config.preset).toBe('top_3_heavy');
    expect(item.settings.tournament_config.starting_blinds).toBe('100/200');
    expect(item.settings.stake_multipliers.high).toBe(2.5);

    // off_peak_bonus derived from off_peak_multiplier & off_peak_schedule
    expect(item.off_peak_bonus).toEqual({
      enabled: true,
      multiplier: 2,
      schedule: 'Mon-Thu 10AM-4PM',
    });
  });

  // ---------------------------------------------------------------------------
  // FIX 5: freerollCompliancePack.js fail-closed wallet signing secret
  // ---------------------------------------------------------------------------
  it('Fix 5: fails closed (returns null) when no wallet signing secret env is set', () => {
    const saved = {
      w: process.env.FREEROLL_WALLET_SIGNING_SECRET,
      r: process.env.FREEROLL_RSVP_SIGNING_SECRET,
      c: process.env.CRON_SECRET,
      s: process.env.SUPABASE_SERVICE_ROLE_KEY,
    };
    try {
      delete process.env.FREEROLL_WALLET_SIGNING_SECRET;
      delete process.env.FREEROLL_RSVP_SIGNING_SECRET;
      delete process.env.CRON_SECRET;
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;

      expect(createWalletPassVerificationToken({ freerollId: FR_ID, qualificationId: Q1_ID, playerId: P1_ID, venueId: 10 })).toBeNull();
      expect(verifyWalletPassToken('abc.def')).toBeNull();
      const payload = buildNativeWalletPassPayload({
        freeroll: { id: FR_ID, venue_id: 10, name: 'Test FR' },
        qualification: { id: Q1_ID, player_id: P1_ID, player_name: 'Alice' },
      });
      expect(payload.verification_token).toBeNull();
      expect(payload.signing_status.verification_signing_configured).toBe(false);

      process.env.FREEROLL_WALLET_SIGNING_SECRET = 'test-wallet-secret-123';
      const tok = createWalletPassVerificationToken({ freerollId: FR_ID, qualificationId: Q1_ID, playerId: P1_ID, venueId: 10 });
      expect(typeof tok).toBe('string');
      const verified = verifyWalletPassToken(tok);
      expect(verified?.f).toBe(FR_ID);
    } finally {
      if (saved.w !== undefined) process.env.FREEROLL_WALLET_SIGNING_SECRET = saved.w; else delete process.env.FREEROLL_WALLET_SIGNING_SECRET;
      if (saved.r !== undefined) process.env.FREEROLL_RSVP_SIGNING_SECRET = saved.r; else delete process.env.FREEROLL_RSVP_SIGNING_SECRET;
      if (saved.c !== undefined) process.env.CRON_SECRET = saved.c; else delete process.env.CRON_SECRET;
      if (saved.s !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = saved.s; else delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    }
  });

  // ---------------------------------------------------------------------------
  // FIX 6: seat-progress.js member_id -> user_id + array session_breakdown open hours
  // ---------------------------------------------------------------------------
  it('Fix 6: resolves member_id -> user_id and deducts alreadyFoldedOpenHours from array session_breakdown', () => {
    const nowMs = Date.parse('2026-12-15T12:00:00Z');
    const seats = computeTableSeatFreerollProgress({
      freeroll: {
        id: FR_ID,
        name: 'Cash Hours FR',
        qualification_type: 'cash_hours',
        qualification_threshold: 10,
        prize_pool: 2000,
        settings: {},
      },
      tableNumber: 3,
      tableSessions: [
        {
          table_number: 3,
          seat_number: 1,
          member_id: 'mem-100',
          player_name: 'Different Nickname',
          started_at: '2026-12-15T10:00:00Z', // 2h open
          total_paused_minutes: 0,
        },
      ],
      memberUserIdByMemberId: { 'mem-100': P1_ID },
      qualifications: [
        {
          id: Q1_ID,
          freeroll_id: FR_ID,
          player_id: P1_ID,
          player_name: 'Alice Real',
          hours_logged: 6, // 5h closed + 1h already folded open
          is_qualified: false,
          session_breakdown: [
            { minutes: 300, is_open_session: false },
            { minutes: 60, is_open_session: true },
          ],
        },
      ],
      nowMs,
    });

    expect(seats).toHaveLength(1);
    // baseStoredHours = 6 - 1 = 5; liveOpenHours = 2 -> total = 7 (not double-counted as 8!)
    expect(seats[0].hours_logged_live).toBe(7);
    expect(seats[0].hours_remaining).toBe(3);
  });

  // ---------------------------------------------------------------------------
  // FIX 7: freerollSyncEngine.js overflow when alternates_allowed === false
  // ---------------------------------------------------------------------------
  it('Fix 7: sets effectiveQualified=false for overflow seats when alternates_allowed is false (preserving manual/redemption)', async () => {
    const mockSb = createInMemorySupabase({
      commander_freeroll_qualifications: [
        { id: Q3_ID, freeroll_id: FR_ID, player_id: P3_ID, player_name: 'Manual VIP', manually_added: true, is_qualified: true },
      ],
      commander_player_stats: [
        { venue_id: 10, player_id: P1_ID, hours_this_month: 30 },
        { venue_id: 10, player_id: P2_ID, hours_this_month: 25 },
        { venue_id: 10, player_id: P3_ID, hours_this_month: 20 },
      ],
      profiles: [
        { id: P1_ID, display_name: 'Top 1' },
        { id: P2_ID, display_name: 'Overflow 2' },
        { id: P3_ID, display_name: 'Manual VIP' },
      ],
      commander_freerolls: [{ id: FR_ID, venue_id: 10 }],
    });

    vi.doMock('../../src/lib/commander/selfExclusionGuard', () => ({
      getExcludedPlayerIdsForVenue: async () => [],
      EXCLUSION_CHECK_UNAVAILABLE_MESSAGE: 'Unavailable',
    }));

    const { runFreerollQualificationSync: runSync } = await import('../../src/lib/commander/freerollSyncEngine');
    const summary = await runSync(mockSb, {
      id: FR_ID,
      venue_id: 10,
      name: 'Capped 1-Seat FR',
      qualification_type: 'cash_hours',
      qualification_threshold: 10,
      max_qualifiers: 1,
      settings: { registration_rules: { alternates_allowed: false } },
    });

    const upserted = mockSb.logs.upserts.find((u) => u.table === 'commander_freeroll_qualifications')?.rows || [];
    const r1 = upserted.find((r) => r.player_id === P1_ID);
    const r2 = upserted.find((r) => r.player_id === P2_ID);
    const r3 = upserted.find((r) => r.player_id === P3_ID);

    expect(r1.is_qualified).toBe(true);
    expect(r1.is_alternate).toBe(false);
    expect(r2.is_qualified).toBe(false);
    expect(r2.is_alternate).toBe(false);
    expect(r3.is_qualified).toBe(true); // preserved manual
    expect(summary.alternate_count).toBe(0);
  });

  // ---------------------------------------------------------------------------
  // FIX 8: computeProgressivePool preserves progressive_pool_accrued when hours=0
  // ---------------------------------------------------------------------------
  it('Fix 8: preserves progressive_pool_accrued when totalHoursLogged is omitted or 0', () => {
    const fr = {
      prize_pool: 5000,
      progressive_pool_accrued: 1250,
      settings: { progressive_pool: { enabled: true, rate_per_hour: 2, cap: 3000 } },
    };
    const progZero = computeProgressivePool(fr, 0);
    expect(progZero.accruedAmount).toBe(1250);
    expect(progZero.effectivePrizePool).toBe(6250);

    const rules = buildOfficialHouseRulesSpec(fr, 'Test Room');
    expect(rules.prizePool).toBe(6250);
  });

  // ---------------------------------------------------------------------------
  // FIX 9: closeout-packet.js never leaks unfiltered venue-wide tax events
  // ---------------------------------------------------------------------------
  it('Fix 9: filters promotion tax events strictly to freeroll when linked_tournament_id is null', async () => {
    const mockSb = createInMemorySupabase({
      commander_freerolls: [
        { id: FR_ID, venue_id: 10, name: 'October Cash FR', status: 'completed', settings: {} },
      ],
      poker_venues: [{ id: 10, name: 'Test Room' }],
      commander_freeroll_snapshots: [],
      commander_audit_logs: [],
      commander_freeroll_hour_disputes: [],
      commander_tax_events: [
        { id: 't1', venue_id: 10, tournament_id: null, event_type: 'promotion', gross_amount: 1000, notes: 'Freeroll Prize Payout (October Cash FR)' },
        { id: 't2', venue_id: 10, tournament_id: null, event_type: 'promotion', gross_amount: 9999, notes: 'High Hand Jackpot Payout' },
        { id: 't3', venue_id: 10, tournament_id: FR2_ID, event_type: 'tournament', gross_amount: 8000, notes: 'Other MTT' },
      ],
    });

    vi.doMock('../../src/lib/supabaseServerClient', () => ({ createClient: () => mockSb }));
    vi.doMock('../../src/lib/commander/auth', () => ({
      guardStaff: async () => ({ id: 'staff-1', venue_id: 10, role: 'manager' }),
    }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));

    const { default: handler } = await import('../../pages/api/freerolls/[id]/closeout-packet');
    const res = createMockRes();
    await handler({ method: 'GET', query: { id: FR_ID, format: 'json' }, headers: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.tax_events).toHaveLength(1);
    expect(res.body.data.tax_events[0].id).toBe('t1');
  });

  // ---------------------------------------------------------------------------
  // FIX 10: operations.js handleClaimCalledAlternate + GET alternate_call_state
  // ---------------------------------------------------------------------------
  it('Fix 10: enforces qualification_id match (409), fail-closed self-exclusion, is_alternate=true on update, and returns alternate_call_state on GET', async () => {
    const callState = {
      active: true,
      qualification_id: Q1_ID,
      player_id: P1_ID,
      player_name: 'Alt One',
      expires_at: new Date(Date.now() + 300000).toISOString(),
    };
    const mockSb = createInMemorySupabase({
      commander_freerolls: [
        { id: FR_ID, venue_id: 10, name: 'Live FR', status: 'running', alternate_call_state: callState, settings: {} },
      ],
      commander_freeroll_snapshots: [],
      commander_freeroll_qualifications: [
        { id: Q1_ID, freeroll_id: FR_ID, player_id: P1_ID, player_name: 'Alt One', is_alternate: true, is_qualified: true },
      ],
      commander_staff: [],
      commander_subscriptions: [],
    });

    let exclusionVerdict = { excluded: false, unavailable: false };
    vi.doMock('../../src/lib/supabaseServerClient', () => ({ createClient: () => mockSb }));
    vi.doMock('../../src/lib/commander/auth', () => ({
      guardStaff: async () => ({ id: 'staff-1', venue_id: 10, role: 'manager', display_name: 'Mgr' }),
    }));
    vi.doMock('../../src/lib/commander/selfExclusionGuard', () => ({
      checkPlayerSelfExclusion: async () => exclusionVerdict,
      getExcludedPlayerIdsForVenue: async () => [],
      EXCLUSION_CHECK_UNAVAILABLE_MESSAGE: 'Unavailable',
    }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));

    const { default: handler } = await import('../../pages/api/freerolls/[id]/operations');

    // GET includes alternate_call_state
    const resGet = createMockRes();
    await handler({ method: 'GET', query: { id: FR_ID }, headers: {} }, resGet);
    expect(resGet.statusCode).toBe(200);
    expect(resGet.body.data.alternate_call_state).toEqual(callState);

    // Mismatched qualification_id -> 409 CALL_MISMATCH
    const resMismatch = createMockRes();
    await handler(
      { method: 'POST', query: { id: FR_ID }, body: { action: 'claim_called_alternate', qualification_id: Q2_ID } },
      resMismatch
    );
    expect(resMismatch.statusCode).toBe(409);
    expect(resMismatch.body.error.code).toBe('CALL_MISMATCH');

    // Excluded player -> 403 SELF_EXCLUDED
    exclusionVerdict = { excluded: true, unavailable: false };
    const resExcl = createMockRes();
    await handler(
      { method: 'POST', query: { id: FR_ID }, body: { action: 'claim_called_alternate', qualification_id: Q1_ID } },
      resExcl
    );
    expect(resExcl.statusCode).toBe(403);

    // Eligible claim -> 200 and update includes .eq('is_alternate', true)
    exclusionVerdict = { excluded: false, unavailable: false };
    const resOk = createMockRes();
    await handler(
      { method: 'POST', query: { id: FR_ID }, body: { action: 'claim_called_alternate', qualification_id: Q1_ID } },
      resOk
    );
    expect(resOk.statusCode).toBe(200);
    const promUpd = mockSb.logs.updates.find(
      (u) => u.table === 'commander_freeroll_qualifications' && u.payload?.is_alternate === false
    );
    expect(promUpd.filters.some((f) => f.col === 'is_alternate' && f.val === true)).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // FIX 11: operations.js handleRolloverNext fail-closed BEFORE insert + idempotent
  // ---------------------------------------------------------------------------
  it('Fix 11: runs fail-closed exclusion check before inserting rollover freeroll and is idempotent if next_spawned_freeroll_id exists', async () => {
    const mockSb = createInMemorySupabase({
      commander_freerolls: [
        {
          id: FR_ID,
          venue_id: 10,
          name: 'Weekly FR',
          status: 'completed',
          qualification_type: 'cash_hours',
          qualification_threshold: 10,
          prize_pool: 2000,
          settings: { hour_rollover: { enabled: true, percent: 25, max_hours_cap: 5 } },
        },
        {
          id: FR2_ID,
          venue_id: 10,
          name: 'Already Rolled FR',
          status: 'completed',
          settings: { recurring: { next_spawned_freeroll_id: Q1_ID } },
        },
      ],
    });

    vi.doMock('../../src/lib/supabaseServerClient', () => ({ createClient: () => mockSb }));
    vi.doMock('../../src/lib/commander/auth', () => ({
      guardStaff: async () => ({ id: 'staff-1', venue_id: 10, role: 'manager' }),
    }));
    vi.doMock('../../src/lib/commander/selfExclusionGuard', () => ({
      getExcludedPlayerIdsForVenue: async () => {
        throw new Error('DB down');
      },
      EXCLUSION_CHECK_UNAVAILABLE_MESSAGE: 'Unavailable',
    }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));

    const { default: handler } = await import('../../pages/api/freerolls/[id]/operations');

    // Exclusion check fails -> 503 with ZERO freeroll rows inserted
    const res503 = createMockRes();
    await handler({ method: 'POST', query: { id: FR_ID }, body: { action: 'rollover_next' } }, res503);
    expect(res503.statusCode).toBe(503);
    expect(mockSb.logs.inserts.filter((i) => i.table === 'commander_freerolls')).toHaveLength(0);

    // Already spawned -> 200 idempotent with ZERO freeroll rows inserted
    const resIdem = createMockRes();
    await handler({ method: 'POST', query: { id: FR2_ID }, body: { action: 'rollover_next' } }, resIdem);
    expect(resIdem.statusCode).toBe(200);
    expect(resIdem.body.data.already_spawned).toBe(true);
    expect(resIdem.body.data.next_freeroll_id).toBe(Q1_ID);
    expect(mockSb.logs.inserts.filter((i) => i.table === 'commander_freerolls')).toHaveLength(0);
  });

  // ---------------------------------------------------------------------------
  // FIX 12: cron/freeroll-automation.js includes 'running' & expires stale alternate calls
  // ---------------------------------------------------------------------------
  it('Fix 12: cron includes running freerolls and expires stale alternate_call_state, advancing next alternate', async () => {
    const prevCron = process.env.CRON_SECRET;
    process.env.CRON_SECRET = 'cron-test-secret';
    try {
      const mockSb = createInMemorySupabase({
        commander_freerolls: [
          {
            id: FR_ID,
            venue_id: 10,
            name: 'Running FR',
            status: 'running',
            settings: { alternate_callup: { claim_countdown_minutes: 5, auto_page_sms_push: false } },
            alternate_call_state: {
              active: true,
              qualification_id: Q1_ID,
              player_id: P1_ID,
              player_name: 'Timed Out Alt',
              expires_at: new Date(Date.now() - 60000).toISOString(),
              skipped_ids: [],
            },
          },
        ],
        commander_freeroll_qualifications: [
          { id: Q1_ID, freeroll_id: FR_ID, player_id: P1_ID, player_name: 'Timed Out Alt', is_alternate: true, seat_priority: 1 },
          { id: Q2_ID, freeroll_id: FR_ID, player_id: P2_ID, player_name: 'Next Alt', is_alternate: true, seat_priority: 2, rsvp_status: 'pending' },
        ],
        commander_notifications: [],
      });

      vi.doMock('../../src/lib/supabaseServerClient', () => ({ createClient: () => mockSb }));
      vi.doMock('../../src/lib/commander/selfExclusionGuard', () => ({
        getExcludedPlayerIdsForVenue: async () => [],
      }));
      vi.doMock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));

      const { default: cronHandler } = await import('../../pages/api/cron/freeroll-automation');
      const res = createMockRes();
      await cronHandler(
        { method: 'POST', headers: { authorization: 'Bearer cron-test-secret' }, query: {} },
        res
      );
      expect(res.statusCode).toBe(200);
      expect(res.body.data.expired_alternate_calls).toBe(1);
      expect(mockSb.tables.commander_freerolls[0].alternate_call_state.qualification_id).toBe(Q2_ID);
      expect(mockSb.tables.commander_freerolls[0].alternate_call_state.skipped_ids).toContain(Q1_ID);
    } finally {
      if (prevCron !== undefined) process.env.CRON_SECRET = prevCron;
      else delete process.env.CRON_SECRET;
    }
  });

  // ---------------------------------------------------------------------------
  // FIX 13: Dual RSVP links + smsEnabled/emailEnabled + poker_venues.timezone
  // ---------------------------------------------------------------------------
  it('Fix 13: wires dual RSVP links + smsEnabled/emailEnabled in send_rsvp_blast, smsEnabled in callNextWaitingAlternate, and fetches poker_venues.timezone', async () => {
    const deliveredCalls = [];
    const mockSb = createInMemorySupabase({
      commander_freerolls: [
        {
          id: FR_ID,
          venue_id: 10,
          name: 'Sunday Blast FR',
          status: 'qualifying',
          scheduled_date: new Date(Date.now() + 86400000).toISOString(),
          settings: {
            messaging: { sms_enabled: true, email_enabled: true },
            alternate_callup: { auto_page_sms_push: true, claim_countdown_minutes: 5 },
          },
        },
      ],
      commander_freeroll_qualifications: [
        { id: Q1_ID, freeroll_id: FR_ID, player_id: P1_ID, player_name: 'Qual 1', is_qualified: true, is_alternate: false },
        { id: Q2_ID, freeroll_id: FR_ID, player_id: P2_ID, player_name: 'Alt 1', is_qualified: true, is_alternate: true, seat_priority: 1 },
      ],
      commander_notifications: [],
    });

    vi.doMock('../../src/lib/supabaseServerClient', () => ({ createClient: () => mockSb }));
    vi.doMock('../../src/lib/commander/auth', () => ({
      guardStaff: async () => ({ id: 'staff-1', venue_id: 10, role: 'manager' }),
    }));
    vi.doMock('../../src/lib/commander/selfExclusionGuard', () => ({
      getExcludedPlayerIdsForVenue: async () => [],
      EXCLUSION_CHECK_UNAVAILABLE_MESSAGE: 'Unavailable',
    }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
    const actualDelivery = await vi.importActual('../../src/lib/commander/freerollDelivery');
    vi.doMock('../../src/lib/commander/freerollDelivery', () => ({
      ...actualDelivery,
      deliverFreerollNotifications: async (sb, notifs, opts) => {
        deliveredCalls.push({ notifs, opts });
        return { inAppCount: notifs.length, pushSentCount: 0, smsSentCount: 0, emailSentCount: 0 };
      },
    }));

    const { default: opsHandler } = await import('../../pages/api/freerolls/[id]/operations');

    const resBlast = createMockRes();
    await opsHandler({ method: 'POST', query: { id: FR_ID }, body: { action: 'send_rsvp_blast' } }, resBlast);
    expect(resBlast.statusCode).toBe(200);
    expect(deliveredCalls[0].opts.smsEnabled).toBe(true);
    expect(deliveredCalls[0].opts.emailEnabled).toBe(true);
    expect(deliveredCalls[0].notifs[0].metadata.confirm_url).toContain('rsvp_token=');
    expect(deliveredCalls[0].notifs[0].metadata.decline_url).toContain('rsvp_token=');

    const resCall = createMockRes();
    await opsHandler({ method: 'POST', query: { id: FR_ID }, body: { action: 'call_next_alternate' } }, resCall);
    expect(resCall.statusCode).toBe(200);
    expect(deliveredCalls[1].opts.smsEnabled).toBe(true);

    // Verify loadRecipientDirectory queries poker_venues.timezone (America/Los_Angeles at 05:00 UTC = 21:00/22:00 local -> quiet hours)
    const tzSb = createInMemorySupabase({
      commander_notifications: [],
      profiles: [{ id: P1_ID, phone: '+15553334444' }],
      commander_members: [],
      commander_player_preferences: [],
      commander_venue_settings: [{ venue_id: 10, sms_notifications_enabled: true }],
      poker_venues: [{ id: 10, timezone: 'America/Los_Angeles' }],
      newsletter_subscribers: [],
    });
    const fetchSpy = vi.fn(async () => ({ ok: true, json: async () => ({ sid: 'SM123' }) }));
    await deliverFreerollNotifications(
      tzSb,
      [{ venue_id: 10, player_id: P1_ID, title: 'Test', message: 'Hi', metadata: {} }],
      {
        smsEnabled: true,
        nowDate: new Date('2026-12-15T06:00:00Z'), // 22:00 PST (quiet hours!)
        env: { TWILIO_ACCOUNT_SID: 'AC123', TWILIO_AUTH_TOKEN: 'tok', TWILIO_PHONE_NUMBER: '+15550001111' },
        fetchImpl: fetchSpy,
      }
    );
    expect(tzSb.logs.queries.some((q) => q.table === 'poker_venues')).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled(); // Blocked by America/Los_Angeles quiet hours
  });

  // ---------------------------------------------------------------------------
  // FIX 14: freerolls/index.js & freerolls/[id]/index.js feeder_target_freeroll_id & promo_fund_pool_key
  // ---------------------------------------------------------------------------
  it('Fix 14: validates & persists feeder_target_freeroll_id and enforces OWNER_MANAGER_ADMIN + reserved jackpot guard on promo_fund_pool_key', async () => {
    const mockSb = createInMemorySupabase({
      commander_freerolls: [
        { id: FR_ID, venue_id: 10, name: 'Source FR', status: 'upcoming', settings: {} },
        { id: FR2_ID, venue_id: 10, name: 'Target Same Venue', status: 'upcoming', settings: {} },
        { id: Q1_ID, venue_id: 99, name: 'Target Other Venue', status: 'upcoming', settings: {} },
      ],
    });

    let currentStaff = { id: 'staff-1', venue_id: 10, role: 'floor' };
    vi.doMock('../../src/lib/supabaseServerClient', () => ({ createClient: () => mockSb }));
    vi.doMock('../../src/lib/commander/auth', () => ({ guardStaff: async () => currentStaff }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));

    const { default: indexHandler } = await import('../../pages/api/freerolls/index');
    const { default: idHandler } = await import('../../pages/api/freerolls/[id]/index');

    // Create with cross-venue feeder_target_freeroll_id -> 403
    const resCross = createMockRes();
    await indexHandler(
      { method: 'POST', body: { name: 'New Feeder', feeder_target_freeroll_id: Q1_ID }, headers: {} },
      resCross
    );
    expect(resCross.statusCode).toBe(403);

    // Create with valid same-venue feeder_target_freeroll_id -> 201 and persisted
    const resCreate = createMockRes();
    await indexHandler(
      { method: 'POST', body: { name: 'New Feeder', feeder_target_freeroll_id: FR2_ID }, headers: {} },
      resCreate
    );
    expect(resCreate.statusCode).toBe(201);
    expect(resCreate.body.data.freeroll.feeder_target_freeroll_id).toBe(FR2_ID);

    // Update self-referencing feeder_target_freeroll_id -> 400
    const resSelf = createMockRes();
    await idHandler(
      { method: 'PATCH', query: { id: FR_ID }, body: { feeder_target_freeroll_id: FR_ID }, headers: {} },
      resSelf
    );
    expect(resSelf.statusCode).toBe(400);

    // Update promo_fund_pool_key with reserved jackpot pool key -> 400
    const resReserved = createMockRes();
    await idHandler(
      { method: 'PATCH', query: { id: FR_ID }, body: { promo_fund_pool_key: 'primary_bbj' }, headers: {} },
      resReserved
    );
    expect(resReserved.statusCode).toBe(400);

    // Update promo_fund_pool_key as floor (not OWNER_MANAGER_ADMIN) -> 403
    const resFloor = createMockRes();
    await idHandler(
      { method: 'PATCH', query: { id: FR_ID }, body: { promo_fund_pool_key: 'freeroll_promo_fund' }, headers: {} },
      resFloor
    );
    expect(resFloor.statusCode).toBe(403);

    // Update promo_fund_pool_key as manager -> 200
    currentStaff = { id: 'staff-mgr', venue_id: 10, role: 'manager' };
    const resMgr = createMockRes();
    await idHandler(
      { method: 'PATCH', query: { id: FR_ID }, body: { promo_fund_pool_key: 'freeroll_promo_fund', feeder_target_freeroll_id: FR2_ID }, headers: {} },
      resMgr
    );
    expect(resMgr.statusCode).toBe(200);
    expect(resMgr.body.data.freeroll.feeder_target_freeroll_id).toBe(FR2_ID);
    expect(resMgr.body.data.freeroll.promo_fund_pool_key).toBe('freeroll_promo_fund');
  });

  // ---------------------------------------------------------------------------
  // FIX 15: quick-lookup.js includes qualification_type and points_earned
  // ---------------------------------------------------------------------------
  it('Fix 15: quick-lookup includes qualification_type and points_earned in each mapped result row', async () => {
    const mockSb = createInMemorySupabase({
      commander_freerolls: [
        {
          id: FR_ID,
          venue_id: 10,
          name: 'Points League FR',
          qualification_type: 'tournament_points',
          qualification_threshold: 100,
          status: 'qualifying',
        },
      ],
      commander_members: [],
      commander_freeroll_qualifications: [
        {
          id: Q1_ID,
          freeroll_id: FR_ID,
          player_id: P1_ID,
          player_name: 'Alice Poker',
          hours_logged: 12,
          points_earned: 85,
          is_qualified: false,
          is_alternate: false,
          rsvp_status: 'pending',
        },
      ],
      commander_player_sessions: [],
    });

    vi.doMock('../../src/lib/supabaseServerClient', () => ({ createClient: () => mockSb }));
    vi.doMock('../../src/lib/commander/auth', () => ({
      guardStaff: async () => ({ id: 'staff-1', venue_id: 10, role: 'floor' }),
    }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));

    const { default: quickHandler } = await import('../../pages/api/freerolls/quick-lookup');
    const res = createMockRes();
    await quickHandler({ method: 'GET', query: { q: 'Alice' }, headers: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.results).toHaveLength(1);
    expect(res.body.data.results[0].qualification_type).toBe('tournament_points');
    expect(res.body.data.results[0].points_earned).toBe(85);
  });
});
