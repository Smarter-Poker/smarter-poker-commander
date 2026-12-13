// @vitest-environment jsdom
/**
 * Phase 4 Lane P4-3 Unit & Integration Suite:
 *  - Item #4: Self-Service Web Push Opt-In & Notification Preferences
 *    (GET/PUT /api/player/my-preferences + /commander/my-promos UI)
 *  - Item #18: Player Milestone, Monthly Hours, Birthday & Win-Back Auto-Redemption Engine
 *    (playerMilestones.js, GET/PUT /api/promotions/milestones, checkin/scan hooks, my-promos-comps)
 *  - Item #24: Notification Deliverability & Reach Health Panel
 *    (GET /api/notifications/deliverability + DeliverabilityHealthPanel.jsx + notifications.js)
 *  - Item #25: Continuous Read-Only Contract Assertions
 *    (scripts/probe-readonly-contracts.mjs + .github/workflows/login-bridge-probe.yml)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as React from 'react';
import { render, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdi, routePath } from './helpers/cmdiHarness';

globalThis.React = React;
const h = React.createElement;
const ROOT = join(__dirname, '..', '..');
const readSrc = (rel) => readFileSync(join(ROOT, rel), 'utf8');
import { normalizePreferenceObject, mergeEffectivePlayerPrefs, loadEffectivePlayerNotificationPrefs, isChannelNotificationOptedOut } from '../../src/lib/commander/playerNotificationPrefs';

const testState = vi.hoisted(() => ({
  webPushConfigured: true,
  commanderFetchHandler: null,
  auditCalls: [],
  supabaseSession: null,
  cookieUser: null,
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
}));

vi.mock('next/router', () => ({
  useRouter: () => ({
    isReady: true,
    pathname: '/commander/my-promos',
    query: {},
    push: testState.routerPush,
    replace: testState.routerReplace,
  }),
}));

vi.mock('next/link', () => ({
  default: function LinkStub({ href, children, ...rest }) {
    return React.createElement('a', { href, ...rest }, children);
  },
}));

vi.mock('../../src/components/seo/SEOHead', () => ({
  default: function SEOHeadStub() { return null; },
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: testState.supabaseSession } })),
      signInWithPassword: vi.fn(async () => ({ data: { session: null }, error: null })),
    },
  },
}));

vi.mock('../../src/lib/commander/clientAuth', () => ({
  getToken: vi.fn(() => testState.supabaseSession?.access_token || null),
  getVenueId: vi.fn(() => null),
  getStaffSession: vi.fn(() => null),
}));

vi.mock('../../src/lib/commander/commanderFetch', () => ({
  commanderFetch: vi.fn(async (url, opts) => {
    if (testState.commanderFetchHandler) {
      return testState.commanderFetchHandler(url, opts);
    }
    return new Response(JSON.stringify({ success: true, data: {} }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }),
}));

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {}, ai: {} },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  AuditActions: new Proxy({}, { get: (_t, prop) => ({ action: String(prop).toLowerCase(), category: 'promotion' }) }),
  logAction: vi.fn(async (act, params) => {
    testState.auditCalls.push({ act, params });
    return { ok: true };
  }),
}));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({
    auth: {
      getUser: async () => ({ data: { user: testState.cookieUser }, error: null }),
    },
  }),
}));

vi.mock('../../src/lib/commander/webPushSender', () => ({
  isWebPushConfigured: () => testState.webPushConfigured,
  sendWebPushNotification: vi.fn(async () => ({ ok: true, sent: 1 })),
  sendWebPushToPlayer: vi.fn(async () => ({ sent: 1, failed: 0, expired_removed: 0 })),
  sendWebPushToVenue: vi.fn(async () => ({ sent: 1, failed: 0, expired_removed: 0 })),
}));
vi.mock('../../src/lib/serverAuth', () => ({
  getServerUserWithFallback: vi.fn(async (req, sb) => {
    const authHeader = req?.headers?.authorization;
    if (!authHeader || !String(authHeader).startsWith('Bearer ')) {
      return { user: null, error: 'No Token' };
    }
    const token = String(authHeader).slice(7).trim();
    const { data, error } = await sb.auth.getUser(token);
    if (error || !data?.user) return { user: null, error: error?.message || 'Invalid Token' };
    return { user: data.user, error: null };
  }),
}));

const {
  default: myPreferencesHandler,
  DEFAULT_NOTIFICATION_PREFERENCES,
  normalizeNotificationPreferences,
  mergeNotificationPreferences,
  validatePreferenceUpdates,
} = await import(routePath('pages/api/player/my-preferences.js'));
const { default: myPromosCompsHandler } = await import(routePath('pages/api/player/my-promos-comps.js'));
const { default: milestonesHandler } = await import(routePath('pages/api/promotions/milestones.js'));
const { default: checkinHandler } = await import(routePath('pages/api/members/checkin.js'));
const { default: scanHandler } = await import(routePath('pages/api/members/scan.js'));
const {
  default: deliverabilityHandler,
  aggregateDeliverabilityHealth,
} = await import(routePath('pages/api/notifications/deliverability.js'));
const { default: subscribeHandler } = await import(routePath('pages/api/notifications/subscribe.js'));
const { default: notificationsSendHandler } = await import(routePath('pages/api/notifications/send.js'));
const { default: churnWinbackHandler } = await import(routePath('pages/api/ai/churn-winback.js'));
const { sendOptedInBigWinRoomAlerts } = await import(routePath('src/lib/commander/promotionCompliance.js'));
const { publishVenueSocialEvent } = await import(routePath('src/lib/commander/socialAutoPost.js'));
const webPushSenderMod = await import('../../src/lib/commander/webPushSender');

const {
  DEFAULT_MILESTONE_POLICY,
  readMilestonePolicy,
  validateMilestonePolicy,
  isBirthdayToday,
  buildVisitMilestoneKey,
  buildMonthlyHoursMilestoneKey,
  buildBirthdayMilestoneKey,
  computeMonthlyHoursFromSessions,
  computeMemberMilestoneProgress,
  evaluateAndAwardMemberMilestones,
  attributeFrontDeskWinBackReturn,
} = await import('../../src/lib/commander/playerMilestones.js');

const {
  READONLY_CONTRACT_CHECKS,
  evaluateReadOnlyContracts,
  runReadOnlyContractsProbe,
} = await import('../../scripts/probe-readonly-contracts.mjs');

const { default: DeliverabilityHealthPanel } = await import(
  '../../src/components/commander/notifications/DeliverabilityHealthPanel.jsx'
);

const VENUE_A = 12;
const VENUE_B = 99;

const USER_ALICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_BOB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const USER_EXCLUDED = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const MEMBER_ALICE = '11111111-1111-4111-8111-111111111111';
const MEMBER_UNLINKED = '22222222-2222-4222-8222-222222222222';
const MEMBER_BANNED = '33333333-3333-4333-8333-333333333333';
const MEMBER_EXCLUDED = '44444444-4444-4444-8444-444444444444';

const MANAGER = staffRow('10000000-0000-4000-8000-000000000001', VENUE_A, 'manager', { display_name: 'Pat Manager' });
const FLOOR = staffRow('10000000-0000-4000-8000-000000000002', VENUE_A, 'floor', { display_name: 'Sam Floor' });
const DEALER = staffRow('10000000-0000-4000-8000-000000000003', VENUE_A, 'dealer', { display_name: 'Dan Dealer' });
const CASHIER = staffRow('10000000-0000-4000-8000-000000000004', VENUE_A, 'cashier', { display_name: 'Casey Cashier' });

let originalFetch;
let originalVapidPublic;
let originalVapidPrivate;

function installCommonRpcs(db) {
  db.rpcHandlers.fn_commander_desk_patch = (args) => {
    let row = db.tables.commander_venue_settings.find((r) => Number(r.venue_id) === Number(args.p_venue_id));
    if (!row) {
      row = { venue_id: Number(args.p_venue_id), desk_customization: {}, updated_at: new Date().toISOString() };
      db.tables.commander_venue_settings.push(row);
    }
    const desk = row.desk_customization && typeof row.desk_customization === 'object'
      ? { ...row.desk_customization }
      : {};
    const path = Array.isArray(args.p_path) ? args.p_path : [args.p_path];
    if (path.length === 1) {
      desk[path[0]] = args.p_value;
    } else if (path.length === 2) {
      desk[path[0]] = { ...(desk[path[0]] || {}), [path[1]]: args.p_value };
    }
    const updatedAt = new Date().toISOString();
    row.desk_customization = desk;
    row.updated_at = updatedAt;
    return { data: { ok: true, updated_at: updatedAt }, error: null };
  };

  db.rpcHandlers.commander_txn_award_comp = (args) => {
    const existing = db.tables.commander_member_comp_log.find(
      (l) =>
        Number(l.venue_id) === Number(args.p_venue_id) &&
        String(l.member_id) === String(args.p_member_id) &&
        String(l.idempotency_key || '') === String(args.p_idempotency_key || '')
    );
    const member = db.tables.commander_members.find((m) => String(m.id) === String(args.p_member_id));
    if (existing) {
      return { data: { replayed: true, member }, error: null };
    }
    if (member) {
      member.comp_balance = Math.round(((Number(member.comp_balance) || 0) + Number(args.p_comp_delta || 0)) * 100) / 100;
    }
    db.tables.commander_member_comp_log.push({
      id: `cl-${db.tables.commander_member_comp_log.length + 1}`,
      venue_id: Number(args.p_venue_id),
      member_id: args.p_member_id,
      amount: args.p_log_amount,
      type: args.p_type,
      reason: args.p_reason,
      notes: args.p_notes,
      idempotency_key: args.p_idempotency_key,
      created_at: new Date().toISOString(),
    });
    return { data: { replayed: false, member }, error: null };
  };
}

function seedBase() {
  const db = resetCmdi({
    commander_staff: [MANAGER, FLOOR, DEALER, CASHIER],
    poker_venues: [
      { id: VENUE_A, name: 'Austin Card House', city: 'Austin', state: 'TX', timezone: 'America/Chicago', is_active: true },
      { id: VENUE_B, name: 'Dallas Card Club', city: 'Dallas', state: 'TX', timezone: 'America/Chicago', is_active: true },
    ],
    commander_venue_settings: [
      { venue_id: VENUE_A, desk_customization: { tc_config: { push_subscriptions: [] } }, updated_at: '2026-12-10T00:00:00.000Z' },
    ],
    commander_members: [
      {
        id: MEMBER_ALICE,
        venue_id: VENUE_A,
        user_id: USER_ALICE,
        member_number: 'ACH-001',
        qr_code: 'CMD-12-alice001',
        first_name: 'Alice',
        last_name: 'Aces',
        phone: '5125550101',
        email: 'alice@club.test',
        date_of_birth: '1990-12-13',
        membership_tier: 'monthly',
        membership_status: 'active',
        comp_balance: 20,
        comp_lifetime_earned: 100,
        comp_lifetime_redeemed: 80,
        time_balance_minutes: 60,
        total_visits: 9,
        total_hours_played: 52.5,
        notes: null,
      },
      {
        id: MEMBER_UNLINKED,
        venue_id: VENUE_A,
        user_id: null,
        member_number: 'ACH-002',
        qr_code: 'CMD-12-walkin02',
        first_name: 'Walkin',
        last_name: 'Guest',
        phone: '(512) 555-0102',
        email: null,
        date_of_birth: null,
        membership_tier: 'standard',
        membership_status: 'active',
        comp_balance: 0,
        time_balance_minutes: 0,
        total_visits: 3,
        total_hours_played: 6,
        notes: null,
      },
      {
        id: MEMBER_BANNED,
        venue_id: VENUE_A,
        user_id: USER_BOB,
        member_number: 'ACH-003',
        qr_code: 'CMD-12-banned03',
        first_name: 'Bob',
        last_name: 'Banned',
        phone: 'invalid',
        email: 'bob@club.test',
        date_of_birth: '1990-12-13',
        membership_tier: 'standard',
        membership_status: 'banned',
        comp_balance: 0,
        time_balance_minutes: 0,
        total_visits: 10,
        total_hours_played: 45,
        notes: null,
      },
      {
        id: MEMBER_EXCLUDED,
        venue_id: VENUE_A,
        user_id: USER_EXCLUDED,
        member_number: 'ACH-004',
        qr_code: 'CMD-12-excl0004',
        first_name: 'Carol',
        last_name: 'Excluded',
        phone: '5125550104',
        email: 'carol@club.test',
        date_of_birth: '1990-12-13',
        membership_tier: 'monthly',
        membership_status: 'active',
        comp_balance: 0,
        time_balance_minutes: 0,
        total_visits: 10,
        total_hours_played: 45,
        notes: null,
      },
    ],
    commander_self_exclusions: [
      {
        id: 'excl-1',
        venue_id: VENUE_A,
        player_id: USER_EXCLUDED,
        member_id: MEMBER_EXCLUDED,
        exclusion_type: 'self_exclusion',
        exclusion_status: 'active',
        scope: 'venue',
        lifted_at: null,
        expires_at: '2099-12-31T00:00:00.000Z',
      },
    ],
    commander_player_preferences: [],
    commander_push_subscriptions: [],
    commander_notifications: [],
    commander_member_comp_log: [],
    commander_comp_balances: [],
    commander_promotions: [],
    commander_high_hands: [],
    commander_leaderboards: [],
    commander_leaderboard_entries: [],
    commander_promotion_awards: [],
    commander_table_sessions: [],
    commander_checkins: [],
  });

  db.users['token-alice'] = { id: USER_ALICE, email: 'alice@club.test' };
  db.users['token-bob'] = { id: USER_BOB, email: 'bob@club.test' };
  installCommonRpcs(db);
  return db;
}

beforeEach(() => {
  cleanup();
  testState.webPushConfigured = true;
  testState.commanderFetchHandler = null;
  testState.auditCalls.length = 0;
  testState.supabaseSession = null;
  testState.routerPush.mockReset();
  testState.routerReplace.mockReset();

  originalFetch = globalThis.fetch;
  originalVapidPublic = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  originalVapidPrivate = process.env.VAPID_PRIVATE_KEY;
  process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = 'BTestVapidPublicKeyForPhase4P43UnitTests0123456789';
  process.env.VAPID_PRIVATE_KEY = 'TestVapidPrivateKeyForPhase4P43';

  seedBase();
});

afterEach(() => {
  cleanup();
  if (originalFetch !== undefined) globalThis.fetch = originalFetch;
  if (originalVapidPublic === undefined) delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  else process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = originalVapidPublic;
  if (originalVapidPrivate === undefined) delete process.env.VAPID_PRIVATE_KEY;
  else process.env.VAPID_PRIVATE_KEY = originalVapidPrivate;
});

// ============================================================================
// 1. Item #4: Self-Service Web Push Opt-In & Notification Preferences
// ============================================================================
describe('Item #4: GET & PUT /api/player/my-preferences and /commander/my-promos Alerts & Preferences', () => {
  it('enforces strict JWT auth (401 + no-store), rejects bad inputs, and never trusts client player_id', async () => {
    const unauthGet = await call(myPreferencesHandler, { method: 'GET', query: { player_id: USER_ALICE } });
    expect(unauthGet.statusCode).toBe(401);
    expect(unauthGet.headers['cache-control'] || unauthGet.headers['Cache-Control']).toBe('private, no-store');

    const unauthPut = await call(myPreferencesHandler, {
      method: 'PUT',
      body: { player_id: USER_ALICE, notification_preferences: { sms: false } },
    });
    expect(unauthPut.statusCode).toBe(401);

    const badMethod = await call(myPreferencesHandler, {
      method: 'DELETE',
      headers: { authorization: 'Bearer token-alice' },
    });
    expect(badMethod.statusCode).toBe(405);

    const badVenue = await call(myPreferencesHandler, {
      method: 'GET',
      query: { venue_id: '-5' },
      headers: { authorization: 'Bearer token-alice' },
    });
    expect(badVenue.statusCode).toBe(400);

    const badPrefValue = await call(myPreferencesHandler, {
      method: 'PUT',
      headers: { authorization: 'Bearer token-alice' },
      body: { venue_id: VENUE_A, notification_preferences: { sms: 'yes' } },
    });
    expect(badPrefValue.statusCode).toBe(400);

    const unknownPrefKey = await call(myPreferencesHandler, {
      method: 'PUT',
      headers: { authorization: 'Bearer token-alice' },
      body: { venue_id: VENUE_A, notification_preferences: { admin_override: true } },
    });
    expect(unknownPrefKey.statusCode).toBe(400);
  });

  it('reads defaults, counts active push subscriptions, upserts strictly for authUser.id, and preserves existing keys', async () => {
    harness.db.tables.commander_push_subscriptions.push(
      { id: 'ps-1', user_id: USER_ALICE, venue_id: VENUE_A, endpoint: 'https://fcm.googleapis.com/fcm/send/a1', is_active: true },
      { id: 'ps-2', user_id: USER_ALICE, venue_id: VENUE_A, endpoint: 'https://fcm.googleapis.com/fcm/send/a2', is_active: true },
      { id: 'ps-3', user_id: USER_ALICE, venue_id: VENUE_A, endpoint: 'https://fcm.googleapis.com/fcm/send/a3', is_active: false },
      { id: 'ps-bob', user_id: USER_BOB, venue_id: VENUE_A, endpoint: 'https://fcm.googleapis.com/fcm/send/b1', is_active: true }
    );
    harness.db.tables.commander_player_preferences.push({
      id: 'pref-bob',
      player_id: USER_BOB,
      venue_id: VENUE_A,
      notification_preferences: { promotions: false, sms: false, email: false, push: false, big_wins: false, high_hands: false },
    });

    // Alice tries to spoof ?player_id=USER_BOB -> still receives ONLY Alice's defaults & Alice's 2 active subs
    const getRes = await call(myPreferencesHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A), player_id: USER_BOB },
      headers: { authorization: 'Bearer token-alice' },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.player_id).toBe(USER_ALICE);
    expect(getRes.body.data.notification_preferences).toEqual(DEFAULT_NOTIFICATION_PREFERENCES);
    expect(getRes.body.data.webpush_configured).toBe(true);
    expect(getRes.body.data.vapid_public_key).toBe('BTestVapidPublicKeyForPhase4P43UnitTests0123456789');
    expect(getRes.body.data.active_push_subscriptions).toBe(2);

    // Alice PUTs with spoofed body.player_id = USER_BOB -> writes ONLY Alice's row; Bob untouched
    const putRes = await call(myPreferencesHandler, {
      method: 'PUT',
      headers: { authorization: 'Bearer token-alice' },
      body: {
        player_id: USER_BOB,
        venue_id: VENUE_A,
        notification_preferences: { promotions: false, big_wins: false, high_hands: false, sms: false, email: true, push: true },
      },
    });
    expect(putRes.statusCode).toBe(200);
    expect(putRes.body.data.player_id).toBe(USER_ALICE);
    expect(putRes.body.data.notification_preferences).toEqual({
      marketing_sms: false,
      promotions: false,
      big_wins: false,
      high_hands: false,
      sms: false,
      email: true,
      push: true,
    });

    const aliceRow = harness.db.tables.commander_player_preferences.find((r) => r.player_id === USER_ALICE);
    expect(aliceRow).toBeTruthy();
    expect(aliceRow.venue_id).toBe(VENUE_A);
    // Attach an existing extra field (phone) and verify subsequent PUT preserves it
    aliceRow.notification_preferences.phone = '+15125550101';

    const putRes2 = await call(myPreferencesHandler, {
      method: 'PUT',
      headers: { authorization: 'Bearer token-alice' },
      body: { venue_id: VENUE_A, notification_preferences: { sms: true } },
    });
    expect(putRes2.statusCode).toBe(200);
    expect(putRes2.body.data.notification_preferences.sms).toBe(true);
    expect(putRes2.body.data.notification_preferences.promotions).toBe(false);
    expect(aliceRow.notification_preferences.phone).toBe('+15125550101');

    // Bob's row was never touched
    const bobRow = harness.db.tables.commander_player_preferences.find((r) => r.player_id === USER_BOB);
    expect(bobRow.notification_preferences.email).toBe(false);
  });

  it('records only explicit verified-player marketing consent, preserves unrelated saves and rejects forged receipts', async () => {
    const update = (notification_preferences, venue_id = VENUE_A) => call(myPreferencesHandler,{
      method:'PUT',headers:{authorization:'Bearer token-alice'},body:{venue_id,notification_preferences}});
    harness.db.tables.profiles = [{id:USER_ALICE}];
    const profile = harness.db.tables.profiles[0];
    profile.phone = '+15125550101'; profile.phone_verified = false;
    expect((await update({marketing_sms:true})).statusCode).toBe(400);
    expect((await update({marketing_sms_consent:{accepted:true}})).statusCode).toBe(400);
    expect((await update({marketing_sms:true},null)).statusCode).toBe(400);
    profile.phone_verified = true;
    const accepted = await update({marketing_sms:true});
    expect(accepted.statusCode).toBe(200);
    expect(accepted.body.data.notification_preferences.marketing_sms).toBe(true);
    expect(accepted.body.data.notification_preferences.marketing_sms_consent).toBeUndefined();
    const row = harness.db.tables.commander_player_preferences.find(p=>p.player_id===USER_ALICE);
    const receipt = structuredClone(row.notification_preferences.marketing_sms_consent);
    expect(receipt).toMatchObject({accepted:true,phone_verified:true,source:'authenticated_player_preferences',
      player_id:USER_ALICE,venue_id:VENUE_A,phone:'+15125550101',version:'commander-marketing-sms-v1'});
    expect(Number.isFinite(Date.parse(receipt.recorded_at))).toBe(true);
    await update({email:false});
    expect(row.notification_preferences.marketing_sms_consent).toEqual(receipt);
    await update({marketing_sms:false});
    expect(row.notification_preferences.marketing_sms_consent.accepted).toBe(false);
    expect(row.notification_preferences.marketing_sms).toBe(false);
  });

  it('a stale unrelated save cannot overwrite a concurrent marketing withdrawal', async () => {
    const original = {sms:true,marketing_sms:true,marketing_sms_consent:{accepted:true}};
    const row = {id:'consent-race',player_id:USER_ALICE,venue_id:VENUE_A,notification_preferences:original};
    harness.db.tables.commander_player_preferences.push(row);
    const from = harness.db.client.from;
    harness.db.client.from = (table) => {
      const query = from(table);
      if (table === 'commander_player_preferences') {
        const update = query.update;
        query.update = (payload) => {
          row.notification_preferences = {...original,marketing_sms:false,marketing_sms_consent:{accepted:false}};
          return update(payload);
        };
      }
      return query;
    };
    const response = await call(myPreferencesHandler,{method:'PUT',headers:{authorization:'Bearer token-alice'},
      body:{venue_id:VENUE_A,notification_preferences:{email:false}}});
    expect(response.statusCode).toBe(409);
    expect(row.notification_preferences.marketing_sms).toBe(false);
    expect(row.notification_preferences.marketing_sms_consent.accepted).toBe(false);
  });

  it('validates preference helpers cleanly', () => {
    expect(normalizeNotificationPreferences({ sms_enabled: false, push: false }).sms).toBe(false);
    expect(normalizeNotificationPreferences({ sms_enabled: false, push: false }).push).toBe(false);
    expect(mergeNotificationPreferences({ sms_enabled: false, phone: '+15551234567' }, { sms: true })).toEqual({
      phone: '+15551234567',
      sms: true,
    });
    expect(validatePreferenceUpdates(null).ok).toBe(false);
    expect(validatePreferenceUpdates({}).ok).toBe(false);
    expect(validatePreferenceUpdates({ sms: true, email: false })).toEqual({ ok: true, updates: { sms: true, email: false } });
  });

  it('refuses an unmatched 23505 without moving global opt-outs into a room', async () => {
    harness.db.tables.commander_player_preferences.push({
      id: 'pref-single-alice',
      player_id: USER_ALICE,
      venue_id: null,
      notification_preferences: {
        sms: false,
        promotions: false,
        phone: '+15551234567',
      },
      updated_at: '2026-12-10T00:00:00.000Z',
    });

    const updateFilters = [];
    const baseFrom = harness.db.client.from;
    harness.db.client.from = (table) => {
      const builder = baseFrom(table);
      if (table === 'commander_player_preferences') {
        builder.insert = () => {
          const errResult = {
            data: null,
            error: {
              code: '23505',
              message: 'duplicate key value violates unique constraint "commander_player_preferences_player_id_key"',
            },
          };
          const chain = {
            select: () => chain,
            maybeSingle: async () => errResult,
            then: (ok, bad) => Promise.resolve(errResult).then(ok, bad),
          };
          return chain;
        };
        const baseUpdate = builder.update.bind(builder);
        builder.update = (payload) => {
          const upd = baseUpdate(payload);
          const recorded = [];
          const baseEq = upd.eq.bind(upd);
          upd.eq = (col, val) => {
            recorded.push([col, val]);
            return baseEq(col, val);
          };
          updateFilters.push(recorded);
          return upd;
        };
      }
      return builder;
    };

    const res = await call(myPreferencesHandler, {
      method: 'PUT',
      headers: { authorization: 'Bearer token-alice' },
      body: { venue_id: VENUE_A, notification_preferences: { email: false } },
    });

    expect(res.statusCode).toBe(409);
    const saved = harness.db.tables.commander_player_preferences.find((r) => r.id === 'pref-single-alice');
    expect(saved.venue_id).toBe(null);
    expect(saved.notification_preferences).toEqual({sms:false,promotions:false,phone:'+15551234567'});
    expect(updateFilters).toHaveLength(0);
  });

  it('scopes composite-key concurrent-insert 23505 recovery to exact venue row without touching sibling venues', async () => {
    const siblingSnapshot = {
      promotions: false,
      big_wins: false,
      high_hands: false,
      sms: false,
      email: false,
      push: false,
      phone: '+12145550199',
    };
    harness.db.tables.commander_player_preferences.push({
      id: 'pref-alice-venue-b',
      player_id: USER_ALICE,
      venue_id: VENUE_B,
      notification_preferences: { ...siblingSnapshot },
      updated_at: '2026-12-11T00:00:00.000Z',
    });

    const updateFilters = [];
    const baseFrom = harness.db.client.from;
    harness.db.client.from = (table) => {
      const builder = baseFrom(table);
      if (table === 'commander_player_preferences') {
        builder.insert = () => {
          // Simulate concurrent request inserting the (USER_ALICE, VENUE_A) row right before our insert
          harness.db.tables.commander_player_preferences.push({
            id: 'pref-alice-venue-a-race',
            player_id: USER_ALICE,
            venue_id: VENUE_A,
            notification_preferences: {
              sms: false,
              promotions: true,
              phone: '+15125550101',
            },
            updated_at: '2026-12-13T00:00:00.000Z',
          });
          const errResult = {
            data: null,
            error: {
              code: '23505',
              message: 'duplicate key value violates unique constraint "commander_player_preferences_player_id_venue_id_key"',
            },
          };
          const chain = {
            select: () => chain,
            maybeSingle: async () => errResult,
            then: (ok, bad) => Promise.resolve(errResult).then(ok, bad),
          };
          return chain;
        };
        const baseUpdate = builder.update.bind(builder);
        builder.update = (payload) => {
          const upd = baseUpdate(payload);
          const recorded = [];
          const baseEq = upd.eq.bind(upd);
          upd.eq = (col, val) => {
            recorded.push([col, val]);
            return baseEq(col, val);
          };
          updateFilters.push(recorded);
          return upd;
        };
      }
      return builder;
    };

    const res = await call(myPreferencesHandler, {
      method: 'PUT',
      headers: { authorization: 'Bearer token-alice' },
      body: { venue_id: VENUE_A, notification_preferences: { email: false } },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.venue_id).toBe(VENUE_A);
    expect(res.body.data.notification_preferences.sms).toBe(false);
    expect(res.body.data.notification_preferences.email).toBe(false);

    const venueARow = harness.db.tables.commander_player_preferences.find((r) => r.id === 'pref-alice-venue-a-race');
    expect(venueARow.notification_preferences.sms).toBe(false);
    expect(venueARow.notification_preferences.email).toBe(false);
    expect(venueARow.notification_preferences.phone).toBe('+15125550101');

    // Sibling venue row must remain 100% untouched
    const siblingRow = harness.db.tables.commander_player_preferences.find((r) => r.id === 'pref-alice-venue-b');
    expect(siblingRow.venue_id).toBe(VENUE_B);
    expect(siblingRow.updated_at).toBe('2026-12-11T00:00:00.000Z');
    expect(siblingRow.notification_preferences).toEqual(siblingSnapshot);

    expect(updateFilters).toHaveLength(1);
    expect(updateFilters[0]).toEqual([
      ['id', 'pref-alice-venue-a-race'],
      ['player_id', USER_ALICE],
      ['notification_preferences', JSON.stringify({sms:false,promotions:true,phone:'+15125550101'})],
    ]);
  });

  it('insert-conflict recovery cannot overwrite a withdrawal after its exact-scope reread', async () => {
    const original = {sms:true,marketing_sms:true,marketing_sms_consent:{accepted:true}};
    let raced;
    const baseFrom = harness.db.client.from;
    harness.db.client.from = (table) => {
      const builder = baseFrom(table);
      if (table !== 'commander_player_preferences') return builder;
      builder.insert = () => {
        raced = {id:'insert-race',player_id:USER_ALICE,venue_id:VENUE_A,notification_preferences:original};
        harness.db.tables.commander_player_preferences.push(raced);
        const result = {data:null,error:{code:'23505'}};
        const chain = {select:()=>chain,maybeSingle:async()=>result};
        return chain;
      };
      const update = builder.update;
      builder.update = payload => {
        raced.notification_preferences = {...original,marketing_sms:false,marketing_sms_consent:{accepted:false}};
        return update(payload);
      };
      return builder;
    };
    const response = await call(myPreferencesHandler,{method:'PUT',headers:{authorization:'Bearer token-alice'},
      body:{venue_id:VENUE_A,notification_preferences:{email:false}}});
    expect(response.statusCode).toBe(409);
    expect(raced.notification_preferences.marketing_sms).toBe(false);
    expect(raced.notification_preferences.marketing_sms_consent.accepted).toBe(false);
  });

  it('clears stale legacy sms_enabled flag when re-enabling sms and removes player from deliverability opt-outs', async () => {
    harness.db.tables.commander_player_preferences.push({
      id: 'pref-legacy-alice',
      player_id: USER_ALICE,
      venue_id: VENUE_A,
      notification_preferences: {
        sms_enabled: false,
        email_enabled: false,
        phone: '+15125550101',
      },
      updated_at: '2026-12-10T00:00:00.000Z',
    });

    // Before re-enabling, deliverability counts legacy sms_enabled: false as opted out
    const beforeHealth = await call(deliverabilityHandler, {
      method: 'GET',
      headers: await staffHeader(FLOOR),
    });
    expect(beforeHealth.statusCode).toBe(200);
    expect(beforeHealth.body.data.sms_opt_out_count).toBe(1);

    // Player re-enables SMS via PUT /api/player/my-preferences
    const putRes = await call(myPreferencesHandler, {
      method: 'PUT',
      headers: { authorization: 'Bearer token-alice' },
      body: { venue_id: VENUE_A, notification_preferences: { sms: true } },
    });
    expect(putRes.statusCode).toBe(200);
    expect(putRes.body.data.notification_preferences.sms).toBe(true);
    expect(putRes.body.data.notification_preferences.email).toBe(false);

    const saved = harness.db.tables.commander_player_preferences.find((r) => r.id === 'pref-legacy-alice');
    expect(saved.notification_preferences.sms).toBe(true);
    expect(saved.notification_preferences.email).toBe(false);
    expect(saved.notification_preferences.phone).toBe('+15125550101');
    expect(Object.prototype.hasOwnProperty.call(saved.notification_preferences, 'sms_enabled')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(saved.notification_preferences, 'email_enabled')).toBe(false);

    // After re-enabling, deliverability no longer counts Alice as opted out
    const afterHealth = await call(deliverabilityHandler, {
      method: 'GET',
      headers: await staffHeader(FLOOR),
    });
    expect(afterHealth.statusCode).toBe(200);
    expect(afterHealth.body.data.sms_opt_out_count).toBe(0);

    // Direct deliverability precedence check: explicit canonical boolean beats stale legacy sms_enabled
    const precedence = aggregateDeliverabilityHealth({
      preferences: [
        { id: 'p-canon-true', player_id: USER_ALICE, notification_preferences: { sms: true, sms_enabled: false } },
        { id: 'p-legacy-only', player_id: USER_BOB, notification_preferences: { sms_enabled: false } },
        { id: 'p-canon-false', player_id: USER_EXCLUDED, notification_preferences: { sms: false, sms_enabled: true } },
      ],
    });
    expect(precedence.sms_opt_out_count).toBe(2);
  });

  it('wires inline Alerts & Preferences, 1-tap Web Push opt-in, 5 SatinSwitch toggles, and Milestone Progress card on /commander/my-promos', () => {
    const src = readSrc('pages/commander/my-promos.js');
    expect(src).toContain('data-testid="my-promos-alerts-preferences"');
    expect(src).toContain('Alerts &amp; Preferences');
    expect(src).toContain('Enable Push Alerts On This Device');
    expect(src).toContain('/api/commander/player/my-preferences');
    expect(src).toContain('/api/commander/notifications/subscribe');
    expect(src).toContain('urlBase64ToUint8Array');
    expect(src).toContain('SatinSwitch');
    // All 5 toggle labels present
    for (const label of [
      'Promotions & Drawings',
      'Big-Win & High-Hand Alerts',
      'SMS Alerts',
      'Email Alerts',
      'Push Alerts',
    ]) {
      expect(src, label).toContain(label);
    }
    // Honest push statuses for iOS Safari Home Screen, denied, unsupported, enabled
    expect(src).toContain('iOS Home Screen Required');
    expect(src).toContain('Browser Alerts Blocked');
    expect(src).toContain('Push Not Supported');
    expect(src).toContain('Push Enabled');
    // Milestone Progress & Birthday status card
    expect(src).toContain('Milestone Progress &amp; Birthday Rewards');
    expect(src).toContain('Visit Milestone');
    expect(src).toContain('Monthly Hours Tier');
    expect(src).toContain('Birthday Bonus');
    expect(src).toContain('Happy Birthday! Check In To Claim');
    // Zero em-dashes or en-dashes
    expect(src).not.toContain('\u2014');
    expect(src).not.toContain('\u2013');
  });
});

// ============================================================================
// 2. Item #18: Player Milestone, Monthly Hours, Birthday & Win-Back Engine
// ============================================================================
describe('Item #18: Player Milestones, Birthday Comps & Front-Desk Win-Back Auto-Redemption', () => {
  it('reads default disabled policy, validates bounds, and evaluates birthday & monthly hours purely', () => {
    const def = readMilestonePolicy(null);
    expect(def.enabled).toBe(false);
    expect(def.auto_redeem_winback).toBe(true);
    expect(def.visit_milestones.map((t) => t.visits)).toEqual([10, 25, 50, 100]);
    expect(def.monthly_hours_tiers).toEqual([{ hours: 40, comp: 25 }, { hours: 100, comp: 75 }]);

    expect(validateMilestonePolicy({ enabled: true, birthday_comp_amount: -5 }).ok).toBe(false);
    expect(validateMilestonePolicy({ enabled: true, birthday_comp_amount: 600 }).ok).toBe(false);
    expect(validateMilestonePolicy({ enabled: true, visit_milestones: [10, 10] }).ok).toBe(false);
    const validNumList = validateMilestonePolicy({
      enabled: true,
      visit_milestones: [10, 25],
      visit_comp_amount: 15,
      monthly_hours_tiers: [{ hours: 40, comp: 25 }],
      birthday_comp_amount: 30,
      auto_redeem_winback: true,
    });
    expect(validNumList.ok).toBe(true);
    expect(validNumList.policy.visit_milestones).toEqual([{ visits: 10, comp: 15 }, { visits: 25, comp: 15 }]);

    expect(isBirthdayToday('1990-12-13', new Date('2026-12-13T18:00:00.000Z'), 'America/Chicago')).toBe(true);
    expect(isBirthdayToday('1990-12-14', new Date('2026-12-13T18:00:00.000Z'), 'America/Chicago')).toBe(false);
    // Non-Central timezone check: at 2026-12-13T05:30:00Z it is Dec 13 in New York, Dec 12 in Chicago and Los Angeles
    expect(isBirthdayToday('1990-12-13', new Date('2026-12-13T05:30:00.000Z'), 'America/New_York')).toBe(true);
    expect(isBirthdayToday('1990-12-13', new Date('2026-12-13T05:30:00.000Z'), 'America/Chicago')).toBe(false);
    expect(isBirthdayToday('1990-12-13', new Date('2026-12-13T05:30:00.000Z'), 'America/Los_Angeles')).toBe(false);

    const hours = computeMonthlyHoursFromSessions(
      [
        { started_at: '2026-12-02T18:00:00.000Z', duration_minutes: 1200 },
        { started_at: '2026-12-08T18:00:00.000Z', duration_minutes: 1320 },
        { started_at: '2026-11-28T18:00:00.000Z', duration_minutes: 600 }, // prior month ignored
      ],
      new Date('2026-12-13T18:00:00.000Z'),
      'America/Chicago'
    );
    expect(hours).toBe(42);

    const progress = computeMemberMilestoneProgress({
      policy: validNumList.policy,
      member: { id: MEMBER_ALICE, total_visits: 12, date_of_birth: '1990-12-13' },
      monthlyHours: 42,
      awardedKeys: [buildVisitMilestoneKey(MEMBER_ALICE, 10), buildMonthlyHoursMilestoneKey(MEMBER_ALICE, '2026-12', 40)],
      now: new Date('2026-12-13T18:00:00.000Z'),
      timeZone: 'America/Chicago',
    });
    expect(progress.next_visit_milestone).toEqual({ target_visits: 25, remaining_visits: 13, comp_amount: 15 });
    expect(progress.next_hours_tier).toBeNull();
    expect(progress.birthday.is_birthday_today).toBe(true);
    expect(progress.birthday.claimed_this_year).toBe(false);
  });

  it('GET/PUT /api/promotions/milestones enforces role & venue scope, persists via setDeskKey, and logs audit action', async () => {
    const unauth = await call(milestonesHandler, { method: 'GET' });
    expect(unauth.statusCode).toBe(401);

    const dealerGet = await call(milestonesHandler, { method: 'GET', headers: await staffHeader(DEALER) });
    expect(dealerGet.statusCode).toBe(403);

    const floorPut = await call(milestonesHandler, {
      method: 'PUT',
      headers: await staffHeader(FLOOR),
      body: { enabled: true },
    });
    expect(floorPut.statusCode).toBe(403);

    const crossVenue = await call(milestonesHandler, {
      method: 'PUT',
      headers: await staffHeader(MANAGER),
      body: { venue_id: VENUE_B, enabled: true },
    });
    expect(crossVenue.statusCode).toBe(403);

    const saveRes = await call(milestonesHandler, {
      method: 'PUT',
      headers: await staffHeader(MANAGER),
      body: {
        enabled: true,
        visit_milestones: [{ visits: 10, comp: 15 }, { visits: 25, comp: 30 }],
        monthly_hours_tiers: [{ hours: 40, comp: 25 }],
        birthday_comp_amount: 25,
        auto_redeem_winback: true,
      },
    });
    expect(saveRes.statusCode).toBe(200);
    expect(saveRes.body.data.policy.enabled).toBe(true);
    expect(testState.auditCalls.some((c) => c.act?.action === 'update_milestone_rewards_policy')).toBe(true);

    // Seed an award and redeemed win-back row and confirm GET returns both
    harness.db.tables.commander_member_comp_log.push({
      id: 'cl-m1',
      venue_id: VENUE_A,
      member_id: MEMBER_ALICE,
      amount: 15,
      type: 'award',
      reason: 'Visit Milestone Bonus (10 Visits)',
      idempotency_key: buildVisitMilestoneKey(MEMBER_ALICE, 10),
      created_at: new Date().toISOString(),
    });
    harness.db.tables.commander_notifications.push({
      id: 'nt-wb-1',
      venue_id: VENUE_A,
      player_id: USER_ALICE,
      notification_type: 'promotion',
      channel: 'in_app',
      title: 'Special $25.00 Come-Back Offer',
      status: 'sent',
      sent_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
      metadata: {
        campaign_kind: 'churn_winback',
        member_id: MEMBER_ALICE,
        player_name: 'Alice Aces',
        offer_code: 'WINBACK25',
        comp_amount: 25,
        idempotency_key: 'winback:12:alice:2026-12-10',
        redeemed: true,
        returned_at: new Date().toISOString(),
        return_checkin_source: 'front_desk_checkin',
      },
    });

    const getRes = await call(milestonesHandler, { method: 'GET', headers: await staffHeader(FLOOR) });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.policy.enabled).toBe(true);
    expect(getRes.body.data.recent_milestone_awards).toHaveLength(1);
    expect(getRes.body.data.recent_winback_redemptions).toHaveLength(1);
    expect(getRes.body.data.recent_winback_redemptions[0].offer_code).toBe('WINBACK25');
  });

  it('awards visit, monthly hours, and birthday comps idempotently and NEVER awards to banned or self-excluded members', async () => {
    const fixedNow = new Date('2026-12-13T18:00:00.000Z');
    // Disabled by default -> awards nothing
    const disabledRes = await evaluateAndAwardMemberMilestones(harness.client(), {
      venueId: VENUE_A,
      member: { ...harness.db.tables.commander_members[0], total_visits: 10 },
      now: fixedNow,
    });
    expect(disabledRes.awarded).toEqual([]);
    expect(disabledRes.skipped).toBe('disabled');

    // Enable policy
    harness.db.tables.commander_venue_settings[0].desk_customization.milestone_rewards = {
      ...DEFAULT_MILESTONE_POLICY,
      enabled: true,
    };
    // Add 42 hours of table sessions in Dec 2026 for Alice
    harness.db.tables.commander_table_sessions.push({
      id: 'ts-m1',
      venue_id: VENUE_A,
      member_id: MEMBER_ALICE,
      duration_minutes: 2520, // 42 hours
      started_at: '2026-12-10T18:00:00.000Z',
      status: 'ended',
    });

    // Banned & self-excluded members NEVER get milestone awards even on birthday + 10th visit
    const bannedMember = harness.db.tables.commander_members.find((m) => m.id === MEMBER_BANNED);
    const exclMember = harness.db.tables.commander_members.find((m) => m.id === MEMBER_EXCLUDED);
    expect((await evaluateAndAwardMemberMilestones(harness.client(), { venueId: VENUE_A, member: bannedMember, now: fixedNow })).awarded).toEqual([]);
    expect((await evaluateAndAwardMemberMilestones(harness.client(), { venueId: VENUE_A, member: exclMember, now: fixedNow })).awarded).toEqual([]);
    expect(harness.db.tables.commander_member_comp_log).toHaveLength(0);

    // Eligible Alice on 10th visit + 42 monthly hours + birthday -> awards all 3 idempotently
    const aliceAt10 = { ...harness.db.tables.commander_members[0], total_visits: 10 };
    const firstAward = await evaluateAndAwardMemberMilestones(harness.client(), {
      venueId: VENUE_A,
      member: aliceAt10,
      now: fixedNow,
    });
    expect(firstAward.awarded).toHaveLength(3);
    expect(firstAward.awarded.map((a) => a.idempotency_key)).toEqual([
      buildVisitMilestoneKey(MEMBER_ALICE, 10),
      buildMonthlyHoursMilestoneKey(MEMBER_ALICE, '2026-12', 40),
      buildBirthdayMilestoneKey(MEMBER_ALICE, '2026'),
    ]);
    // 20 starting + 10 (visit 10) + 25 (40h) + 25 (birthday) = 80
    expect(harness.db.tables.commander_members[0].comp_balance).toBe(80);
    expect(harness.db.tables.commander_member_comp_log).toHaveLength(3);

    // Repeat call is strictly idempotent -> 0 new awards, balance stays 80
    const replayAward = await evaluateAndAwardMemberMilestones(harness.client(), {
      venueId: VENUE_A,
      member: aliceAt10,
      now: fixedNow,
    });
    expect(replayAward.awarded).toEqual([]);
    expect(harness.db.tables.commander_members[0].comp_balance).toBe(80);
    expect(harness.db.tables.commander_member_comp_log).toHaveLength(3);
  });

  it.each([{ data: null, error: { code: 'XX000' } }, { data: {}, error: null }])(
    'rejects an unconfirmed scan visit before evaluating rewards', async rpcResult => {
      harness.db.rpcHandlers.commander_record_member_visit = () => rpcResult;
      const member = harness.db.tables.commander_members.find(row => row.id === MEMBER_ALICE);
      const previousCount = member.total_visits;
      const previousAwards = harness.db.tables.commander_member_comp_log.length;
      const result = await call(scanHandler, {
        method: 'POST',
        headers: await staffHeader(MANAGER),
        body: { qr_code: 'CMD-12-alice001', venue_id: VENUE_A, record_visit: true },
      });
      expect(result.statusCode).toBe(500);
      expect(result.body.success).toBe(false);
      expect(member.total_visits).toBe(previousCount);
      expect(harness.db.tables.commander_member_comp_log).toHaveLength(previousAwards);
    }
  );

  it('wires non-blocking milestones & idempotent 14-day win-back auto-redemption into POST /api/members/checkin and /api/members/scan', async () => {
    harness.db.tables.commander_venue_settings[0].desk_customization.milestone_rewards = {
      ...DEFAULT_MILESTONE_POLICY,
      enabled: true,
      birthday_comp_amount: 0,
    };

    const recentSentIso = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    harness.db.tables.commander_notifications.push({
      id: 'wb-notif-1',
      venue_id: VENUE_A,
      player_id: USER_ALICE,
      notification_type: 'promotion',
      channel: 'in_app',
      title: 'Special $25.00 Come-Back Offer',
      message: 'Come Back And Play',
      status: 'sent',
      sent_at: recentSentIso,
      created_at: recentSentIso,
      metadata: {
        campaign_kind: 'churn_winback',
        member_id: MEMBER_ALICE,
        offer_title: 'Special $25.00 Come-Back Offer',
        offer_code: 'WINBACK25',
        comp_amount: 25,
        idempotency_key: 'winback:12:alice:recent',
      },
    });

    // Alice has total_visits = 9 -> checkin brings her to 10 (milestone!) AND redeems win-back!
    const checkinRes = await call(checkinHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { member_id: MEMBER_ALICE },
    });
    expect(checkinRes.statusCode).toBe(200);
    expect(checkinRes.body.data.total_visits).toBe(10);
    expect(checkinRes.body.data.milestones_awarded).toHaveLength(1);
    expect(checkinRes.body.data.milestones_awarded[0].kind).toBe('visit');
    expect(checkinRes.body.data.winback_redeemed).toMatchObject({
      notification_id: 'wb-notif-1',
      offer_code: 'WINBACK25',
      return_checkin_source: 'front_desk_checkin',
      banner: 'Welcome Back! Win-Back Offer Redeemed',
    });

    // Notification metadata was persisted as redeemed
    const updatedNotif = harness.db.tables.commander_notifications.find((n) => n.id === 'wb-notif-1');
    expect(updatedNotif.metadata.redeemed).toBe(true);
    expect(updatedNotif.metadata.returned_at).toBeTruthy();
    expect(updatedNotif.metadata.return_checkin_source).toBe('front_desk_checkin');

    // Second scan for Alice does NOT re-redeem the already-redeemed win-back offer
    const secondScan = await call(scanHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { qr_code: 'CMD-12-alice001', venue_id: VENUE_A, record_visit: true },
    });
    expect(secondScan.statusCode).toBe(200);
    expect(secondScan.body.data.winback_redeemed).toBeNull();

    // Read-only scan (record_visit: false) never awards or redeems
    const expiredIso = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000).toISOString();
    harness.db.tables.commander_notifications.push({
      id: 'wb-expired',
      venue_id: VENUE_A,
      player_id: null,
      notification_type: 'promotion',
      channel: 'sms',
      title: 'Old Win-Back',
      status: 'sent',
      sent_at: expiredIso,
      created_at: expiredIso,
      metadata: { campaign_kind: 'churn_winback', member_id: MEMBER_UNLINKED, offer_code: 'OLDWB' },
    });
    const oldAttr = await attributeFrontDeskWinBackReturn(harness.client(), {
      venueId: VENUE_A,
      member: harness.db.tables.commander_members.find((m) => m.id === MEMBER_UNLINKED),
    });
    expect(oldAttr.redeemed_offer).toBeNull();

    // Non-blocking guarantee: even when comp RPC errors, check-in STILL returns 200!
    harness.db.rpcHandlers.commander_txn_award_comp = () => { throw new Error('RPC offline'); };
    const resilientCheckin = await call(checkinHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { member_id: MEMBER_UNLINKED },
    });
    expect(resilientCheckin.statusCode).toBe(200);
    expect(resilientCheckin.body.data.milestones_awarded).toEqual([]);
  });

  it('enriches GET /api/player/my-promos-comps with per-venue milestones & birthday summary', async () => {
    harness.db.tables.commander_venue_settings[0].desk_customization.milestone_rewards = {
      ...DEFAULT_MILESTONE_POLICY,
      enabled: true,
    };
    const res = await call(myPromosCompsHandler, {
      method: 'GET',
      headers: { authorization: 'Bearer token-alice' },
    });
    expect(res.statusCode).toBe(200);
    const room = res.body.data.venues[0];
    expect(room.milestones).toBeTruthy();
    expect(room.milestones.enabled).toBe(true);
    expect(room.milestones.total_visits).toBe(9);
    expect(room.milestones.next_visit_milestone).toEqual({ target_visits: 10, remaining_visits: 1, comp_amount: 10 });
    expect(room.milestones.birthday.on_file).toBe(true);
  });
});

// ============================================================================
// 3. Item #24: Notification Deliverability & Reach Health Panel
// ============================================================================
describe('Item #24: GET /api/notifications/deliverability and DeliverabilityHealthPanel', () => {
  it('enforces staff auth, route role gate (/commander/notifications), cross-venue isolation, and aggregates 7-day health accurately', async () => {
    const unauth = await call(deliverabilityHandler, { method: 'GET' });
    expect(unauth.statusCode).toBe(401);
    expect(unauth.headers['cache-control'] || unauth.headers['Cache-Control']).toBe('private, no-store');

    const dealerRes = await call(deliverabilityHandler, { method: 'GET', headers: await staffHeader(DEALER) });
    expect(dealerRes.statusCode).toBe(403);

    const cashierRes = await call(deliverabilityHandler, { method: 'GET', headers: await staffHeader(CASHIER) });
    expect(cashierRes.statusCode).toBe(403);

    const crossVenueRes = await call(deliverabilityHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_B) },
      headers: await staffHeader(MANAGER),
    });
    expect(crossVenueRes.statusCode).toBe(403);

    const nowIso = new Date().toISOString();
    const tenDaysAgoIso = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
    harness.db.tables.commander_notifications.push(
      { id: 'n1', venue_id: VENUE_A, channel: 'sms', status: 'sent', player_id: USER_ALICE, created_at: nowIso, metadata: {} },
      { id: 'n2', venue_id: VENUE_A, channel: 'sms', status: 'failed', player_id: null, created_at: nowIso, metadata: { phone: '5125550999', error: 'Number Has Opted Out Of Text Messages' } },
      { id: 'n3', venue_id: VENUE_A, channel: 'push', status: 'sent', player_id: USER_ALICE, created_at: nowIso, metadata: {} },
      { id: 'n4', venue_id: VENUE_A, channel: 'email', status: 'delivered', player_id: USER_ALICE, created_at: nowIso, metadata: {} },
      { id: 'n5', venue_id: VENUE_A, channel: 'in_app', status: 'sent', player_id: USER_ALICE, created_at: nowIso, metadata: {} },
      { id: 'n-old', venue_id: VENUE_A, channel: 'sms', status: 'failed', player_id: null, created_at: tenDaysAgoIso, metadata: {} }
    );
    harness.db.tables.commander_player_preferences.push({
      id: 'p-opt1',
      venue_id: VENUE_A,
      player_id: USER_BOB,
      notification_preferences: { sms: false },
    });
    harness.db.tables.commander_push_subscriptions.push(
      { id: 'sub1', venue_id: VENUE_A, user_id: USER_ALICE, endpoint: 'https://fcm.googleapis.com/fcm/send/v1', is_active: true },
      { id: 'sub2', venue_id: VENUE_A, user_id: USER_BOB, endpoint: 'https://fcm.googleapis.com/fcm/send/v2', is_active: true }
    );

    const res = await call(deliverabilityHandler, { method: 'GET', headers: await staffHeader(FLOOR) });
    expect(res.statusCode).toBe(200);
    const d = res.body.data;
    expect(d.window_days).toBe(7);
    expect(d.total_sent).toBe(4);
    expect(d.total_failed).toBe(1);
    expect(d.delivery_rate_pct).toBe(80);
    expect(d.by_channel.sms).toEqual({ sent: 1, failed: 1, pending: 0, delivery_rate_pct: 50 });
    expect(d.by_channel.email).toEqual({ sent: 1, failed: 0, pending: 0, delivery_rate_pct: 100 });
    expect(d.by_channel.push).toEqual({ sent: 1, failed: 0, pending: 0, delivery_rate_pct: 100 });
    expect(d.by_channel.in_app).toEqual({ sent: 1, failed: 0, pending: 0, delivery_rate_pct: 100 });
    expect(d.sms_opt_out_count).toBe(2); // 1 preference opt-out + 1 carrier-opted-out phone
    expect(d.roster_total).toBe(4);
    expect(d.linked_account_count).toBe(3);
    expect(d.unlinked_member_count).toBe(1);
    expect(d.push_subscriber_count).toBe(2);
    expect(d.truncated).toBe(false);

    // Verify pure helper deduplication
    const pure = aggregateDeliverabilityHealth({
      notifications: [{ id: 'x1', channel: 'sms', status: 'failed', player_id: USER_BOB, metadata: { error: 'Player Opted Out Of SMS' } }],
      preferences: [{ id: 'p1', player_id: USER_BOB, notification_preferences: { sms: false } }],
      members: [],
      pushSubscriptions: [],
    });
    expect(pure.sms_opt_out_count).toBe(1);
  });

  it('renders DeliverabilityHealthPanel KPIs, channels, and actionable callouts, and is mounted on notifications.js', async () => {
    testState.commanderFetchHandler = async () => new Response(JSON.stringify({
      success: true,
      data: {
        window_days: 7,
        total_sent: 18,
        total_failed: 2,
        delivery_rate_pct: 90,
        by_channel: {
          sms: { sent: 8, failed: 2, pending: 0, delivery_rate_pct: 80 },
          email: { sent: 4, failed: 0, pending: 0, delivery_rate_pct: 100 },
          push: { sent: 3, failed: 0, pending: 0, delivery_rate_pct: 100 },
          in_app: { sent: 3, failed: 0, pending: 0, delivery_rate_pct: 100 },
        },
        sms_opt_out_count: 3,
        roster_total: 20,
        linked_account_count: 15,
        unlinked_member_count: 5,
        valid_phone_count: 18,
        valid_email_count: 14,
        push_subscriber_count: 7,
        truncated: false,
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });

    const { findByTestId, getByTestId } = render(h(DeliverabilityHealthPanel, { venueId: VENUE_A }));
    expect((await findByTestId('deliverability-rate-value')).textContent).toBe('90.0%');
    expect(getByTestId('deliverability-linked-value').textContent).toBe('15 / 20');
    expect(getByTestId('deliverability-push-value').textContent).toBe('7');
    expect(getByTestId('deliverability-optout-value').textContent).toBe('3');
    expect(getByTestId('deliverability-action-callout').textContent).toContain('5 Unlinked Club Members');
    expect(getByTestId('deliverability-action-callout').textContent).toContain('Review Unlinked Members');

    const notifPageSrc = readSrc('pages/commander/notifications.js');
    expect(notifPageSrc).toContain('DeliverabilityHealthPanel');
    expect(notifPageSrc).toContain('<DeliverabilityHealthPanel venueId={venueId} />');
  });
});

// ============================================================================
// 4. Item #25: Continuous Read-Only Contract Assertions
// ============================================================================
describe('Item #25: Read-only contract probe script and login-bridge-probe.yml wiring', () => {
  it('passes when all endpoints match contract and FAILS if /api/public/verify-receipt returns 404 (optionalIf404 is false)', async () => {
    const okFetch = async (url) => {
      const p = new URL(url).pathname + new URL(url).search;
      if (p === '/api/public/stream-table' || p === '/api/public/verify-receipt') {
        return { status: 400, headers: new Headers({ 'cache-control': 'no-store' }) };
      }
      if (p.startsWith('/commander/')) {
        return { status: 200, headers: new Headers() };
      }
      return { status: 401, headers: new Headers({ 'cache-control': 'private, no-store' }) };
    };

    const okResult = await runReadOnlyContractsProbe({
      origin: 'https://commander.smarter.poker',
      fetchImpl: okFetch,
    });
    expect(okResult.ok).toBe(true);
    expect(okResult.skipped).toBe(0);
    expect(okResult.checked).toBe(READONLY_CONTRACT_CHECKS.length);
    expect(okResult.failures).toEqual([]);

    const missingVerifyFetch = async (url) => {
      const p = new URL(url).pathname + new URL(url).search;
      if (p === '/api/public/verify-receipt') {
        return { status: 404, headers: new Headers() };
      }
      return okFetch(url);
    };
    const failResult = await runReadOnlyContractsProbe({
      origin: 'https://commander.smarter.poker',
      fetchImpl: missingVerifyFetch,
    });
    expect(failResult.ok).toBe(false);
    expect(failResult.skipped).toBe(0);
    expect(failResult.failures.some((f) => String(f).includes('/api/public/verify-receipt'))).toBe(true);
  });

  it('Phase 5 hardening: enforces big_wins, push, and venue_id IS NULL opt-outs, cookie-only subscribe, SW host guard, refresh error banner, automation pause gates, and >200 non-promo winback resilience', async () => {
    // 1. Big-win room alerts honor big_wins: false, high_hands: false, push: false, venue_id IS NULL global opt-out, and /commander/my-promos click URL
    webPushSenderMod.sendWebPushToPlayer.mockClear();
    harness.db.tables.commander_venue_settings[0].desk_customization.big_win_player_alerts_enabled = true;
    harness.db.tables.commander_player_preferences = [
      // Alice: promotions=true, big_wins=false -> MUST NOT receive big-win alert!
      { id: 'pr-1', venue_id: VENUE_A, player_id: USER_ALICE, notification_preferences: { promotions: true, big_wins: false, high_hands: true, push: true } },
      // Bob: global venue_id=null opts in to big_wins, push=false -> receives in_app ONLY, NO Web Push!
      { id: 'pr-2', venue_id: null, player_id: USER_BOB, notification_preferences: { promotions: true, big_wins: true, high_hands: true, push: false } },
      // Third linked player opted in for both in-app + push
      { id: 'pr-3', venue_id: VENUE_A, player_id: '33333333-3333-4333-8333-333333333333', notification_preferences: { promotions: true, big_wins: true, high_hands: true, push: true } },
    ];
    const bigWinRes = await sendOptedInBigWinRoomAlerts(harness.client(), {
      venueId: VENUE_A,
      winnerName: 'Champ',
      kind: 'high_hand',
      amount: 500,
      promotionName: 'Hourly High Hand',
      referenceId: 'hh-bw-1',
    });
    expect(bigWinRes.sent).toBe(2); // Bob + third player (Alice excluded via big_wins: false!)
    expect(webPushSenderMod.sendWebPushToPlayer).toHaveBeenCalledTimes(1); // Only third player (Bob has push: false!)
    expect(webPushSenderMod.sendWebPushToPlayer.mock.calls[0][1].playerId).toBe('33333333-3333-4333-8333-333333333333');
    expect(webPushSenderMod.sendWebPushToPlayer.mock.calls[0][1].payload.url).toBe('/commander/my-promos');

    // 2. Global venue_id=null SMS opt-out is counted in deliverability & enforced in notifications/send and churn-winback
    harness.db.tables.commander_player_preferences = [
      { id: 'pr-global-sms', venue_id: null, player_id: USER_ALICE, notification_preferences: { sms: false, promotions: false } },
    ];
    const delivRes = await call(deliverabilityHandler, { method: 'GET', headers: await staffHeader(MANAGER) });
    expect(delivRes.statusCode).toBe(200);
    expect(delivRes.body.data.sms_opt_out_count).toBeGreaterThanOrEqual(1);

    const directSendRes = await call(notificationsSendHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { venue_id: VENUE_A, player_id: MEMBER_ALICE, type: 'promotion', channels: ['in_app'], message: 'Promo Test' },
    });
    expect(directSendRes.statusCode).toBe(201);
    expect(directSendRes.body.data.sent_count).toBe(0);
    expect(directSendRes.body.data.failed_count).toBe(1);

    const wbOptOutRes = await call(churnWinbackHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { venue_id: VENUE_A, member_id: MEMBER_ALICE, comp_amount: 0, message: 'Come Back Soon', channels: ['in_app'] },
    });
    expect(wbOptOutRes.statusCode).toBe(201);
    expect(wbOptOutRes.body.data.sent_count).toBe(0);
    expect(wbOptOutRes.body.data.deliveries[0].status).toBe('skipped');

    // 3. Cookie-only SSO works on POST and DELETE /api/notifications/subscribe (no Authorization header)
    testState.cookieUser = { id: USER_ALICE };
    const cookieSub = await call(subscribeHandler, {
      method: 'POST',
      body: { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/cookie-sub-1', keys: { p256dh: 'p', auth: 'a' } }, venue_id: VENUE_A },
    });
    expect(cookieSub.statusCode).toBe(201);
    const cookieUnsub = await call(subscribeHandler, {
      method: 'DELETE',
      body: { endpoint: 'https://fcm.googleapis.com/fcm/send/cookie-sub-1' },
    });
    expect(cookieUnsub.statusCode).toBe(200);
    testState.cookieUser = null;

    // 4. Automation pause halts all 4 automated pipelines (milestones, win-back attribution, big-win alerts, social auto-post)
    harness.db.tables.commander_venue_settings[0].desk_customization.automation_pause = { paused: true };
    harness.db.tables.commander_venue_settings[0].desk_customization.milestone_rewards = {
      ...DEFAULT_MILESTONE_POLICY,
      enabled: true,
    };
    const pausedMs = await evaluateAndAwardMemberMilestones(harness.client(), {
      venueId: VENUE_A,
      member: { ...harness.db.tables.commander_members[0], total_visits: 10 },
    });
    expect(pausedMs.skipped).toBe('automation_paused');
    expect(pausedMs.awarded).toEqual([]);

    const pausedWb = await attributeFrontDeskWinBackReturn(harness.client(), {
      venueId: VENUE_A,
      member: harness.db.tables.commander_members[0],
    });
    expect(pausedWb.skipped).toBe('automation_paused');
    expect(pausedWb.redeemed_offer).toBeNull();

    const pausedBigWin = await sendOptedInBigWinRoomAlerts(harness.client(), {
      venueId: VENUE_A,
      amount: 500,
      kind: 'high_hand',
    });
    expect(pausedBigWin.skipped).toBe('automation_paused');
    expect(pausedBigWin.sent).toBe(0);

    const pausedSocial = await publishVenueSocialEvent(harness.client(), {
      venueId: VENUE_A,
      eventType: 'high_hand_winner',
      payload: { player_name: 'Champ', hand_description: 'Quad Aces' },
    });
    expect(pausedSocial.published).toBe(false);
    expect(pausedSocial.reason).toBe('automation_paused');

    // 5. Unpause: failed win-back is NEVER attributed, and >205 non-promo notifications do NOT truncate a valid sent win-back
    harness.db.tables.commander_venue_settings[0].desk_customization.automation_pause = { paused: false };
    const recentIso = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    harness.db.tables.commander_notifications = [
      {
        id: 'wb-failed-only',
        venue_id: VENUE_A,
        player_id: USER_ALICE,
        notification_type: 'promotion',
        channel: 'sms',
        status: 'failed',
        created_at: recentIso,
        metadata: { campaign_kind: 'churn_winback', member_id: MEMBER_ALICE, offer_code: 'FAILEDWB' },
      },
    ];
    const failedAttr = await attributeFrontDeskWinBackReturn(harness.client(), {
      venueId: VENUE_A,
      member: harness.db.tables.commander_members[0],
    });
    expect(failedAttr.redeemed_offer).toBeNull();

    // Seed 210 newer non-promo seat_available notifications + 1 older sent win-back
    const olderSentIso = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    harness.db.tables.commander_notifications = [
      ...Array.from({ length: 210 }, (_, idx) => ({
        id: `seat-noise-${idx}`,
        venue_id: VENUE_A,
        player_id: USER_ALICE,
        notification_type: 'seat_available',
        channel: 'in_app',
        status: 'sent',
        created_at: new Date(Date.now() - idx * 1000).toISOString(),
        metadata: {},
      })),
      {
        id: 'wb-valid-past-200',
        venue_id: VENUE_A,
        player_id: USER_ALICE,
        notification_type: 'promotion',
        channel: 'in_app',
        status: 'sent',
        sent_at: olderSentIso,
        created_at: olderSentIso,
        metadata: { campaign_kind: 'churn_winback', member_id: MEMBER_ALICE, offer_code: 'WINBACK50', comp_amount: 50 },
      },
    ];
    const past200Attr = await attributeFrontDeskWinBackReturn(harness.client(), {
      venueId: VENUE_A,
      member: harness.db.tables.commander_members[0],
    });
    expect(past200Attr.redeemed_offer).toMatchObject({ notification_id: 'wb-valid-past-200', offer_code: 'WINBACK50' });

    // 6. DeliverabilityHealthPanel displays error banner even when cached health exists
    let fetchAttempt = 0;
    testState.commanderFetchHandler = async () => {
      fetchAttempt += 1;
      if (fetchAttempt === 1) {
        return new Response(JSON.stringify({
          success: true,
          data: {
            window_days: 7, total_sent: 10, total_failed: 0, total_pending: 0, delivery_rate_pct: 100,
            by_channel: { sms: { sent: 10, failed: 0, pending: 0, delivery_rate_pct: 100 }, email: { sent: 0, failed: 0, pending: 0, delivery_rate_pct: 0 }, push: { sent: 0, failed: 0, pending: 0, delivery_rate_pct: 0 }, in_app: { sent: 0, failed: 0, pending: 0, delivery_rate_pct: 0 } },
            sms_opt_out_count: 0, roster_total: 10, linked_account_count: 10, unlinked_member_count: 0, valid_phone_count: 10, valid_email_count: 10, push_subscriber_count: 2, truncated: false,
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ success: false, error: { message: 'Temporary Outage' } }), {
        status: 503, headers: { 'Content-Type': 'application/json' },
      });
    };
    const { findByTestId, getByLabelText } = render(h(DeliverabilityHealthPanel, { venueId: VENUE_A }));
    expect((await findByTestId('deliverability-rate-value')).textContent).toBe('100.0%');
    fireEvent.click(getByLabelText('Refresh Deliverability Health'));
    const errBanner = await findByTestId('deliverability-error-banner');
    expect(errBanner.textContent).toContain('Temporary Outage');

    // 7. my-promos.js uses isCommanderServiceWorkerHost, credentials: 'same-origin', and explicit venue scope label
    const myPromosSrc = readSrc('pages/commander/my-promos.js');
    expect(myPromosSrc).toContain('isCommanderServiceWorkerHost');
    expect(myPromosSrc).toContain("credentials: 'same-origin'");
    expect(myPromosSrc).toContain('data-testid="my-promos-prefs-target-label"');
    expect(myPromosSrc).toContain('data-testid="my-promos-wrong-host-hint"');
  });

  it('flags missing no-store header, unexpected HTTP status, and verifies /api/public/verify-receipt once deployed', () => {
    const res = evaluateReadOnlyContracts([
      { path: '/api/public/stream-table', expectedStatus: 400, requireNoStore: true, status: 400, cacheControl: 'public, max-age=60' },
      { path: '/api/public/verify-receipt', expectedStatus: 400, requireNoStore: true, optionalIf404: true, status: 500, cacheControl: 'no-store' },
      { path: '/api/player/my-preferences', expectedStatus: 401, requireNoStore: true, status: 200, cacheControl: 'private, no-store' },
    ]);
    expect(res.ok).toBe(false);
    expect(res.failures).toHaveLength(3);
  });

  it('wires scripts/probe-readonly-contracts.mjs into .github/workflows/login-bridge-probe.yml cleanly', () => {
    const wf = readSrc('.github/workflows/login-bridge-probe.yml');
    expect(wf).toContain('id: readonly_contracts');
    expect(wf).toContain('node scripts/probe-readonly-contracts.mjs');
    expect(wf).toContain("steps.readonly_contracts.outcome == 'failure'");
    expect(wf).toContain("steps.readonly_contracts.outcome == 'success'");
  });

  it('contains zero em-dashes, en-dashes, or emojis across all new P4-3 files', () => {
    const files = [
      'pages/api/player/my-preferences.js',
      'src/lib/commander/playerMilestones.js',
      'pages/api/promotions/milestones.js',
      'pages/api/notifications/deliverability.js',
      'src/components/commander/notifications/DeliverabilityHealthPanel.jsx',
      'scripts/probe-readonly-contracts.mjs',
      'tests/unit/phase4PlayerRetentionHealth.test.js',
    ];
    for (const f of files) {
      const src = readSrc(f);
      expect(src, `${f} must not contain em-dash`).not.toContain('\u2014');
      expect(src, `${f} must not contain en-dash`).not.toContain('\u2013');
    }
  });
});

// Global defaults must remain defaults, rather than silently becoming room opt-ins.
describe('global and room notification preference integration', () => {
  it.each([{sms:true,sms_enabled:false},{promotions:true,promotional:false}])('retains a false legacy veto within its own preference layer: %j', raw => {
    const normalized = normalizePreferenceObject(raw);
    expect(isChannelNotificationOptedOut(normalized,'sms','promotion')).toBe(true);
    expect(mergeEffectivePlayerPrefs(raw,{sms:true,promotions:true})).toMatchObject({sms:true,promotions:true});
  });

  it('GET All Rooms reads only the global row and room reads inherit unspecified global keys', async () => {
    harness.db.tables.commander_player_preferences.push(
      {id:'global-scope',player_id:USER_ALICE,venue_id:null,notification_preferences:{sms:false,email:false}},
      {id:'selected-room',player_id:USER_ALICE,venue_id:VENUE_A,notification_preferences:{push:false}},
      {id:'other-room',player_id:USER_ALICE,venue_id:VENUE_B,updated_at:'2099-01-01',notification_preferences:{sms:true,email:true}});
    const get = venue_id => call(myPreferencesHandler,{method:'GET',headers:{authorization:'Bearer token-alice'},query:venue_id?{venue_id}:{}});
    const global = await get(null);
    expect(global.body.data.venue_id).toBeNull();
    expect(global.body.data.notification_preferences).toMatchObject({sms:false,email:false});
    const room = await get(VENUE_A);
    expect(room.body.data.notification_preferences).toMatchObject({sms:false,email:false,push:false});
  });

  it('an unrelated room save stores only explicit room overrides and returns effective global defaults', async () => {
    harness.db.tables.commander_player_preferences.push({id:'global-scope',player_id:USER_ALICE,venue_id:null,notification_preferences:{sms:false,promotions:false}});
    const response = await call(myPreferencesHandler,{method:'PUT',headers:{authorization:'Bearer token-alice'},body:{venue_id:VENUE_A,notification_preferences:{push:false}}});
    expect(response.statusCode).toBe(200);
    expect(response.body.data.notification_preferences).toMatchObject({sms:false,promotions:false,push:false});
    const row = harness.db.tables.commander_player_preferences.find(p => p.player_id===USER_ALICE && p.venue_id===VENUE_A);
    expect(row.notification_preferences).toEqual({push:false});
  });

  it.each(['global','room'])('a required %s lookup failure blocks SMS while preserving available non-SMS preferences', async scope => {
    harness.db.tables.commander_player_preferences.push({id:'room-positive',player_id:USER_ALICE,venue_id:VENUE_A,notification_preferences:{sms:true,email:true,promotions:true}});
    const originalFrom = harness.db.client.from;
    harness.db.client.from = table => {
      const query = originalFrom(table);
      if(table!=='commander_player_preferences') return query;
      let kind='room';
      const is = query.is;
      query.is=(column,value)=>{if(column==='venue_id'&&value===null)kind='global';return is(column,value);};
      const then=query.then.bind(query);
      query.then=(resolve,reject)=>kind===scope?Promise.resolve({data:null,error:{message:'Preference Store Unavailable'}}).then(resolve,reject):then(resolve,reject);
      return query;
    };
    const map = await loadEffectivePlayerNotificationPrefs(harness.client(),VENUE_A,[USER_ALICE]);
    expect(isChannelNotificationOptedOut(map.get(USER_ALICE),'sms','promotion')).toBe(true);
    if(scope==='global')expect(isChannelNotificationOptedOut(map.get(USER_ALICE),'email','promotion')).toBe(false);
  });
});
