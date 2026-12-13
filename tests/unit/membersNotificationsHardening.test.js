// @vitest-environment jsdom
/**
 * Lane H4 Anti-Regression Hardening Suite:
 *  1. Player sign-in dead-end fix (/commander/my-promos inline sign-in + /commander/login player mode)
 *  2. /commander/my-promos public-screen header classification + mobile check-in & waitlist nav links
 *  3. Responsible Gaming self-exclusion bypass fix (members/checkin & time-billing/sessions select user_id/notes,
 *     refuse 403 SELF_EXCLUDED on player_id = user_id or member_id or note tag, fail closed 503, and
 *     time-billing/sessions syncs commander_player_sessions via ensureActivePlayerSession)
 *  4. PR #445 regression fix (SatinDialog pauseFocusTrap + disableEscape keeps portaled IdCaptureModal open/focused)
 *  5. waitlist/public-join auto-enroll user_id linking + resolveMemberUserId formatted phone matching
 *  6. notifications/send hardening (no null player_id in_app phantom rows, player preference opt-outs across
 *     SMS/push/email, promotion self-exclusion via getExcludedPlayerIdsForVenue, VAPID independent of OneSignal,
 *     seated broadcast member email delivery)
 *  7. churn-winback attribution metadata verified via computeReturnAttribution, profiles contact fallback,
 *     unlinked in_app refusal, concurrent $0 comp idempotency, WinBackOfferDialog Idempotency-Key & warning/error
 *     banners, and churn-prediction actual channel rendering
 *  8. Dashboard TvOfflineAlert role gate (hidden for dealer/cashier/security) & TestPushPanel fetch-error
 *     "Web Push Status Unavailable" + server vapid_public_key fallback
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as React from 'react';
import { render, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { resetCmdi, routePath } from './helpers/cmdiHarness';
import { computeReturnAttribution } from '../../src/lib/commander/churnOutreach';
import { canRoleAccessRoute } from '../../src/lib/commander/roleAccess';

globalThis.React = React;
const h = React.createElement;
const ROOT = join(__dirname, '..', '..');
const readSrc = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const providerState = vi.hoisted(() => ({
  oneSignalConfigured: false,
  webPushConfigured: true,
  webPushSent: 1,
  webPushCalls: [],
  smsCalls: [],
  smsHook: null,
  emailCalls: [],
  completeCommanderLoginCalls: [],
  routerQuery: {},
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  supabaseSession: null,
  supabaseSignInResult: { data: { user: null, session: null }, error: null },
  supabaseSignInCalls: [],
  commanderFetchHandler: null,
}));

vi.mock('next/router', () => ({
  useRouter: () => ({
    isReady: true,
    pathname: '/commander/login',
    query: providerState.routerQuery,
    push: providerState.routerPush,
    replace: providerState.routerReplace,
  }),
}));

vi.mock('next/dynamic', () => ({
  default: () => function DynamicStub() { return null; },
}));

vi.mock('../../src/components/seo/SEOHead', () => ({
  default: function SEOHeadStub() { return null; },
}));

vi.mock('../../src/components/commander/auth/CommanderEntryShell', () => ({
  default: function EntryShellStub({ children }) {
    return React.createElement('div', { 'data-testid': 'entry-shell' }, children);
  },
}));

vi.mock('../../src/components/commander/auth/CommanderEntryShell.module.css', () => ({
  default: new Proxy({}, { get: (_t, prop) => String(prop) }),
}));

vi.mock('../../src/lib/commander/staffSession', () => ({
  completeCommanderLogin: vi.fn(async (...args) => {
    providerState.completeCommanderLoginCalls.push(args);
    return true;
  }),
  consumeReturnUrl: vi.fn(() => '/commander/dashboard'),
  isStaffSessionHealthy: vi.fn(() => false),
  readStaffSession: vi.fn(() => null),
}));

vi.mock('../../src/lib/commander/deviceClub', () => ({
  readDeviceClubPreference: vi.fn(() => null),
  loginWithDeviceClub: vi.fn(async (_user, finish) => finish({})),
}));

vi.mock('../../src/lib/commander/staleStaffSession', () => ({
  staleStaffSessionRejected: vi.fn(async () => false),
}));

vi.mock('../../src/lib/authFlowMonitor', () => ({
  reportLoginFailure: vi.fn(),
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: providerState.supabaseSession } })),
      refreshSession: vi.fn(async () => ({ data: { session: null } })),
      signInWithPassword: vi.fn(async (creds) => {
        providerState.supabaseSignInCalls.push(creds);
        return providerState.supabaseSignInResult;
      }),
      signInWithOAuth: vi.fn(async () => ({ error: null })),
    },
  },
}));

vi.mock('../../src/lib/commander/commanderFetch', () => ({
  commanderFetch: vi.fn(async (url, opts) => {
    if (providerState.commanderFetchHandler) {
      return providerState.commanderFetchHandler(url, opts);
    }
    return new Response(JSON.stringify({ success: true, data: {} }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }),
}));

vi.mock('../../src/lib/commander/clientAuth', () => ({
  getToken: vi.fn(() => null),
  getVenueId: vi.fn(() => null),
  getStaffSession: vi.fn(() => null),
}));

function wrappedClient() {
  const base = harness.client();
  return new Proxy(base, {
    get(target, prop) {
      if (prop === 'from') {
        return (tableName) => {
          const builder = target.from(tableName);
          const wildcardIlikes = [];
          const origIlike = builder.ilike.bind(builder);
          const origThen = builder.then.bind(builder);
          const origMaybeSingle = builder.maybeSingle.bind(builder);
          builder.ilike = (col, pattern) => {
            const p = String(pattern || '');
            if (p.includes('%')) {
              const escaped = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*');
              wildcardIlikes.push([col, new RegExp(`^${escaped}$`, 'i')]);
              return builder;
            }
            return origIlike(col, pattern);
          };
          const applyWildcard = (res) => {
            if (!res || res.error || wildcardIlikes.length === 0) return res;
            if (Array.isArray(res.data)) {
              const filtered = res.data.filter((row) =>
                wildcardIlikes.every(([c, re]) => typeof row?.[c] === 'string' && re.test(row[c]))
              );
              return { ...res, data: filtered, count: filtered.length };
            }
            return res;
          };
          builder.then = (onFulfilled, onRejected) =>
            origThen((res) => (onFulfilled ? onFulfilled(applyWildcard(res)) : applyWildcard(res)), onRejected);
          builder.maybeSingle = async () => {
            if (wildcardIlikes.length === 0) return origMaybeSingle();
            const res = applyWildcard(await builder);
            if (res.error) return res;
            const list = Array.isArray(res.data) ? res.data : [];
            return { data: list[0] || null, error: null };
          };
          return builder;
        };
      }
      return target[prop];
    },
  });
}

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => wrappedClient() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => wrappedClient() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {}, ai: {} },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('../../src/lib/commander/closedDayGuard', () => ({
  refuseIfDayClosed: async () => false,
  transactionDayIsClosed: async () => false,
  CLOSED_DAY_VOID_MESSAGE: 'Closed',
}));
vi.mock('../../src/lib/commander/pushNotifications', () => ({
  isOneSignalConfigured: () => providerState.oneSignalConfigured,
  sendPushNotification: vi.fn(async () => ({ success: false })),
}));
vi.mock('../../src/lib/commander/webPushSender', () => ({
  isWebPushConfigured: () => providerState.webPushConfigured,
  sendWebPushNotification: vi.fn(async () => ({ ok: true, sent: 1 })),
  sendWebPushToPlayer: vi.fn(async (_sb, args) => {
    providerState.webPushCalls.push(args);
    if (!providerState.webPushConfigured) return { sent: 0, skipped: 'vapid_unconfigured' };
    return { sent: providerState.webPushSent, failed: 0, expired_removed: 0 };
  }),
  sendWebPushToVenue: vi.fn(async () => ({ sent: 0, failed: 0 })),
}));
vi.mock('../../src/lib/commander/sms', async (importOriginal) => ({
  smsPurposeBlockReason: (await importOriginal()).smsPurposeBlockReason,
  isSmsConfigured: () => true,
  sendSMS: vi.fn(async (to, body, options) => {
    providerState.smsCalls.push({ to, body, options });
    return providerState.smsHook ? providerState.smsHook(options) : { success: true, messageId: 'SM_h4_1' };
  }),
}));
vi.mock('../../src/lib/commander/notifications', () => ({
  isSmsConfigured: () => true,
  normalizePhoneNumber: (p) => {
    const digits = String(p || '').replace(/\D/g, '');
    if (digits.length === 10) return `+1${digits}`;
    if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
    return null;
  },
}));
vi.mock('../../src/lib/commander/emailSender', () => ({
  emailConfigured: () => true,
  sendCommanderEmail: vi.fn(async (args) => {
    providerState.emailCalls.push(args);
    return { ok: true, id: 're_h4_1' };
  }),
}));
vi.mock('../../src/lib/commander/errorMonitoring', () => ({ captureException: vi.fn() }));

const { resolvePlayerLoginTarget } = await import('../../src/lib/commander/safeRedirectPath.js');
const { SatinDialog, SatinButton } = await import('../../src/components/commander/shared/Satin.jsx');
const { default: WinBackOfferDialog } = await import('../../src/components/commander/churn/WinBackOfferDialog.jsx');
const { default: TestPushPanel } = await import('../../src/components/commander/notifications/TestPushPanel.jsx');
const { resolveMemberUserId } = await import('../../src/lib/commander/resolveMemberUserId.js');

const { default: membersCheckin } = await import(routePath('pages/api/members/checkin.js'));
const { default: timeBillingSessions } = await import(routePath('pages/api/time-billing/sessions/index.js'));
const { default: publicJoin } = await import(routePath('pages/api/waitlist/public-join.js'));
const { default: notificationsSend } = await import(routePath('pages/api/notifications/send.js'));
const { default: myPreferences } = await import(routePath('pages/api/player/my-preferences.js'));
const { default: churnWinback } = await import(routePath('pages/api/ai/churn-winback.js'));
const { default: testPush } = await import(routePath('pages/api/notifications/test-push.js'));

const VENUE_ID = 12;
const MANAGER = staffRow('10000000-0000-4000-8000-000000000001', VENUE_ID, 'manager', {
  user_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  display_name: 'Pat Manager',
});
const CASHIER = staffRow('10000000-0000-4000-8000-000000000002', VENUE_ID, 'cashier', {
  display_name: 'Casey Cashier',
});

const USER_LINKED = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_EXCLUDED = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const USER_PROFILE_ONLY = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const USER_WEB_NEW = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const USER_WEB_BACKFILL = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

const MEMBER_LINKED = '11111111-1111-4111-8111-111111111111';
const MEMBER_EXCLUDED_BY_USER = '22222222-2222-4222-8222-222222222222';
const MEMBER_EXCLUDED_BY_MEMBER_ID = '33333333-3333-4333-8333-333333333333';
const MEMBER_EXCLUDED_BY_NOTE = '44444444-4444-4444-8444-444444444444';
const MEMBER_UNLINKED = '55555555-5555-4555-8555-555555555555';
const MEMBER_PROFILE_FALLBACK = '66666666-6666-4666-8666-666666666666';
const MEMBER_EMAIL_UNLINKED = '77777777-7777-4777-8777-777777777777';

let originalFetch;
let originalLocation;

beforeEach(() => {
  vi.stubEnv('PRELUDE_NOTIFY_TEMPLATE_ID','transactional-template');
  vi.stubEnv('PRELUDE_NOTIFY_MARKETING_TEMPLATE_ID','marketing-template');
  cleanup();
  providerState.oneSignalConfigured = false;
  providerState.webPushConfigured = true;
  providerState.webPushSent = 1;
  providerState.webPushCalls.length = 0;
  providerState.smsCalls.length = 0;
  providerState.smsHook = null;
  providerState.emailCalls.length = 0;
  providerState.completeCommanderLoginCalls.length = 0;
  providerState.routerQuery = {};
  providerState.routerPush.mockReset();
  providerState.routerReplace.mockReset();
  providerState.supabaseSession = null;
  providerState.supabaseSignInResult = { data: { user: null, session: null }, error: null };
  providerState.supabaseSignInCalls.length = 0;
  providerState.commanderFetchHandler = null;

  originalFetch = globalThis.fetch;
  originalLocation = window.location;

  const db = resetCmdi(
    {
      commander_staff: [MANAGER, CASHIER],
      poker_venues: [
        { id: VENUE_ID, name: 'Austin Card House', city: 'Austin', state: 'TX', timezone: 'America/Chicago', commander_enabled: true, is_active: true },
      ],
      commander_venue_settings: [
        { venue_id: VENUE_ID, room_open: true, time_billing_rate: 12, desk_customization: { tc_config: { business_day_rollover_hour: 0 } } },
      ],
      commander_tables: [
        { id: 'tbl-1', venue_id: VENUE_ID, table_number: 1, max_seats: 9, status: 'in_use', game_type: 'nlh', stakes: '1/3' },
      ],
      commander_games: [
        { id: 'game-1', venue_id: VENUE_ID, table_id: 'tbl-1', game_type: 'nlh', stakes: '1/3', status: 'running', current_players: 2, max_players: 9 },
      ],
      profiles: [
        { id: USER_LINKED, display_name: 'Alice Aces', full_name: 'Alice Aces', phone: '+15125550101', email: 'alice.profile@example.com', phone_verified: true },
        { id: USER_PROFILE_ONLY, display_name: 'Pete Profile', full_name: 'Pete Profile', phone: '+15125550666', email: 'pete.profile@example.com', phone_verified: true },
        { id: USER_WEB_NEW, display_name: 'Wendy Web', full_name: 'Wendy Web', phone: '+15125550777', email: 'wendy@example.com', phone_verified: true },
        { id: USER_WEB_BACKFILL, display_name: 'Ben Backfill', full_name: 'Ben Backfill', phone: '+15125550888', email: 'backfill@example.com', phone_verified: true },
      ],
      commander_members: [
        {
          id: MEMBER_LINKED, venue_id: VENUE_ID, user_id: USER_LINKED, member_number: 'ACH-001',
          first_name: 'Alice', last_name: 'Aces', phone: '(512) 555-0101', email: 'alice@club.test',
          membership_tier: 'monthly', membership_status: 'active', comp_balance: 50,
          time_balance_minutes: 120, total_visits: 10, notes: null,
        },
        {
          id: MEMBER_EXCLUDED_BY_USER, venue_id: VENUE_ID, user_id: USER_EXCLUDED, member_number: 'ACH-002',
          first_name: 'Evan', last_name: 'Excluded', phone: '5125550202', email: 'evan@club.test',
          membership_tier: 'standard', membership_status: 'active', comp_balance: 0,
          time_balance_minutes: 60, total_visits: 3, notes: null,
        },
        {
          id: MEMBER_EXCLUDED_BY_MEMBER_ID, venue_id: VENUE_ID, user_id: null, member_number: 'ACH-003',
          first_name: 'Mona', last_name: 'MemberExcl', phone: '5125550303', email: 'mona@club.test',
          membership_tier: 'standard', membership_status: 'active', comp_balance: 0,
          time_balance_minutes: 60, total_visits: 1, notes: null,
        },
        {
          id: MEMBER_EXCLUDED_BY_NOTE, venue_id: VENUE_ID, user_id: null, member_number: 'ACH-004',
          first_name: 'Nina', last_name: 'NoteExcl', phone: '5125550404', email: 'nina@club.test',
          membership_tier: 'standard', membership_status: 'active', comp_balance: 0,
          time_balance_minutes: 60, total_visits: 2, notes: '[SELF_EXCLUSION:type=cooling_off;until=2099-01-01T00:00:00Z]',
        },
        {
          id: MEMBER_UNLINKED, venue_id: VENUE_ID, user_id: null, member_number: 'ACH-005',
          first_name: 'Una', last_name: 'Unlinked', phone: '5125550505', email: 'una@club.test',
          membership_tier: 'standard', membership_status: 'active', comp_balance: 10,
          time_balance_minutes: 0, total_visits: 1, notes: null,
        },
        {
          id: MEMBER_PROFILE_FALLBACK, venue_id: VENUE_ID, user_id: USER_PROFILE_ONLY, member_number: 'ACH-006',
          first_name: 'Pete', last_name: 'Profile', phone: null, email: null,
          membership_tier: 'monthly', membership_status: 'active', comp_balance: 20,
          time_balance_minutes: 0, total_visits: 4, notes: null,
        },
        {
          id: MEMBER_EMAIL_UNLINKED, venue_id: VENUE_ID, user_id: null, member_number: 'ACH-007',
          first_name: 'Ben', last_name: 'Backfill', phone: null, email: 'backfill@example.com',
          membership_tier: 'standard', membership_status: 'active', comp_balance: 0,
          time_balance_minutes: 0, total_visits: 1, notes: null,
        },
      ],
      commander_self_exclusions: [
        {
          id: 'ex-by-user', venue_id: VENUE_ID, player_id: USER_EXCLUDED, member_id: null,
          exclusion_type: 'self_exclusion', exclusion_status: 'active', scope: 'venue',
          lifted_at: null, expires_at: '2099-12-31T00:00:00.000Z',
        },
        {
          id: 'ex-by-member', venue_id: VENUE_ID, player_id: null, member_id: MEMBER_EXCLUDED_BY_MEMBER_ID,
          exclusion_type: 'cooling_off', exclusion_status: 'active', scope: 'venue',
          lifted_at: null, expires_at: '2099-12-31T00:00:00.000Z',
        },
      ],
      commander_player_preferences: [],
      commander_notifications: [],
      commander_notification_log: [],
      commander_activity_log: [],
      commander_member_comp_log: [],
      commander_floor_operation_receipts: [],
      commander_table_sessions: [],
      commander_player_sessions: [],
      commander_checkins: [],
      commander_waitlist: [],
      commander_seats: [],
      commander_push_subscriptions: [],
    },
    {
      commander_floor_operation_receipts: ['venue_id', 'request_id'],
    }
  );

  installPinLimiter(db);
  db.users['token-web-new'] = { id: USER_WEB_NEW, email: 'wendy@example.com' };
  db.users['token-web-backfill'] = { id: USER_WEB_BACKFILL, email: 'backfill@example.com' };
  db.users['token-linked'] = { id: USER_LINKED, email: 'alice@club.test' };
  db.rpcHandlers.fn_sms_number_is_suppressed = () => ({ data: false, error: null });
  db.rpcHandlers.commander_adjust_member_balances = () => ({ data: null, error: null });
  db.rpcHandlers.commander_txn_award_comp = (args) => {
    const existing = db.tables.commander_member_comp_log.find(
      (l) => l.venue_id === args.p_venue_id && l.member_id === args.p_member_id && l.idempotency_key === args.p_idempotency_key
    );
    if (existing) {
      return { data: { replayed: true, member: db.tables.commander_members.find((m) => m.id === args.p_member_id) }, error: null };
    }
    const m = db.tables.commander_members.find((r) => r.id === args.p_member_id);
    if (m) m.comp_balance = Math.round(((Number(m.comp_balance) || 0) + Number(args.p_comp_delta || 0)) * 100) / 100;
    db.tables.commander_member_comp_log.push({
      id: `cl-${db.tables.commander_member_comp_log.length + 1}`,
      venue_id: args.p_venue_id,
      member_id: args.p_member_id,
      amount: args.p_log_amount,
      idempotency_key: args.p_idempotency_key,
      created_at: new Date().toISOString(),
    });
    return { data: { replayed: false, member: m }, error: null };
  };
});

afterEach(() => {
  cleanup();
  if (originalFetch !== undefined) globalThis.fetch = originalFetch;
  if (originalLocation) {
    Object.defineProperty(window, 'location', { value: originalLocation, writable: true, configurable: true });
  }
});

// ============================================================================
// 1. Player Sign-In Dead-End Fix (/commander/my-promos & /commander/login)
// ============================================================================
describe('1. Player sign-in bypasses check-subscription dead-end', () => {
  it('resolvePlayerLoginTarget accepts player mode and /commander/my-promos while rejecting open redirects and staff defaults', () => {
    expect(resolvePlayerLoginTarget({ mode: 'player', redirect: '/commander/my-promos' })).toBe('/commander/my-promos');
    expect(resolvePlayerLoginTarget({ redirect: '/commander/my-promos' })).toBe('/commander/my-promos');
    expect(resolvePlayerLoginTarget({ mode: 'player' })).toBe('/commander/my-promos');
    expect(resolvePlayerLoginTarget({ mode: 'player', redirect: '/commander/check-in/CMD-12-ABC' })).toBe('/commander/check-in/CMD-12-ABC');
    expect(resolvePlayerLoginTarget({ mode: 'player', redirect: 'https://evil.example/steal' })).toBe('/commander/my-promos');
    expect(resolvePlayerLoginTarget({ redirect: '/commander/dashboard' })).toBeNull();
    expect(resolvePlayerLoginTarget({})).toBeNull();
  });

  it('/commander/login in player mode redirects straight to validated playerReturnTarget across silent restore, refresh, password submit, SSO, and OAuth without calling completeLogin', () => {
    const loginSrc = readSrc('pages/commander/login.js');
    expect(loginSrc).toContain('resolvePlayerLoginTarget');
    // Silent getSession and refreshSession both redirect before completeLogin
    const silentStart = loginSrc.indexOf('// -- Silent sign-in whenever a Supabase session exists --');
    expect(silentStart).toBeGreaterThan(-1);
    const refreshStart = loginSrc.indexOf('const { data: { session: refreshed } }', silentStart);
    const getSessionBlock = loginSrc.slice(silentStart, refreshStart);
    expect(getSessionBlock.indexOf('if (playerReturnTarget)')).toBeGreaterThan(-1);
    expect(getSessionBlock.indexOf('if (playerReturnTarget)')).toBeLessThan(getSessionBlock.indexOf('completeLogin('));

    const refreshBlock = loginSrc.slice(refreshStart, loginSrc.indexOf('if (!playerReturnTarget && autoBridgeThroughHub())', refreshStart));
    expect(refreshBlock.indexOf('if (playerReturnTarget)')).toBeGreaterThan(-1);
    expect(refreshBlock.indexOf('if (playerReturnTarget)')).toBeLessThan(refreshBlock.indexOf('completeLogin('));

    // Auto-bridge is skipped in player mode so players never bounce through /auth/sso -> check-subscription
    expect(loginSrc).toContain('if (!playerReturnTarget && autoBridgeThroughHub())');

    // Password submit redirects straight to playerReturnTarget before completeLogin
    const submitBlock = loginSrc.slice(loginSrc.indexOf('async function handleSubmit('), loginSrc.indexOf('const handleSSOContinue'));
    expect(submitBlock.indexOf('if (playerReturnTarget)')).toBeGreaterThan(-1);
    expect(submitBlock.indexOf('if (playerReturnTarget)')).toBeLessThan(submitBlock.indexOf('completeLogin('));
  });

  it('/commander/my-promos provides inline Supabase signInWithPassword form reloading /api/commander/player/my-promos-comps in place and links to /commander/login?mode=player', () => {
    const src = readSrc('pages/commander/my-promos.js');
    expect(src).toContain('data-testid="my-promos-signin-form"');
    expect(src).toContain('supabase.auth.signInWithPassword');
    expect(src).toContain('await loadData(null, false, data.session.access_token)');
    expect(src).toContain('/commander/login?mode=player&redirect=/commander/my-promos');
    expect(src).not.toContain('check-subscription');
  });
});

// ============================================================================
// 2. /commander/my-promos Public Header Classification & Mobile Nav Links
// ============================================================================
describe('2. /commander/my-promos public-screen header and mobile player nav links', () => {
  it('pages/_app.js classifies /commander/my-promos in PUBLIC_SCREEN_ROUTES (not COMMANDER_ROUTES_WITHOUT_SHARED_LAYOUT)', () => {
    const appSrc = readSrc('pages/_app.js');
    const getSet = (name) => appSrc.match(new RegExp(`^const ${name} = new Set\\(\\[[\\s\\S]*?\\]\\);$`, 'm'))[0];
    const getFn = (name) => appSrc.match(new RegExp(`^export function ${name}\\([\\s\\S]*?^\\}`, 'm'))[0].replace(/^export /, '');
    const ctx = runInNewContext(
      [
        getSet('COMMANDER_ROUTES_WITHOUT_SHARED_LAYOUT'),
        getSet('PUBLIC_SCREEN_ROUTES'),
        getSet('DISPLAY_AND_TV_ROUTES'),
        getSet('OUTPUT_ONLY_ROUTES'),
        getFn('isPublicScreenRoute'),
        getFn('isDisplayOrTvRoute'),
        getFn('shouldShowPublicHeader'),
        '({ isPublicScreenRoute, shouldShowPublicHeader, withoutShared: COMMANDER_ROUTES_WITHOUT_SHARED_LAYOUT })',
      ].join('\n')
    );

    expect(ctx.isPublicScreenRoute('/commander/my-promos')).toBe(true);
    expect(ctx.shouldShowPublicHeader('/commander/my-promos')).toBe(true);
    expect(ctx.withoutShared.has('/commander/my-promos')).toBe(false);
  });

  it('check-in/[code].js and waitlist/status/[id].js link to /commander/my-promos as My Promos & Comps', () => {
    for (const file of ['pages/commander/check-in/[code].js', 'pages/commander/waitlist/status/[id].js']) {
      const src = readSrc(file);
      expect(src, file).toContain('href="/commander/my-promos"');
      expect(src, file).toMatch(/My Promos &amp; Comps|My Promos & Comps/);
    }
  });
});

// ============================================================================
// 3. Responsible Gaming Self-Exclusion Bypass & Time Billing Session Sync
// ============================================================================
describe('3. Self-exclusion enforcement on members/checkin and time-billing/sessions', () => {
  it('POST /api/members/checkin selects user_id/notes, blocks player_id=user_id, member_id, and note tag with 403 SELF_EXCLUDED, and fails closed 503', async () => {
    const src = readSrc('pages/api/members/checkin.js');
    expect(src).toMatch(/\.select\([^)]*user_id[^)]*notes/);

    const byUser = await call(membersCheckin, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { member_id: MEMBER_EXCLUDED_BY_USER },
    });
    expect(byUser.statusCode).toBe(403);
    expect(byUser.body.code).toBe('SELF_EXCLUDED');

    const byMember = await call(membersCheckin, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { member_id: MEMBER_EXCLUDED_BY_MEMBER_ID },
    });
    expect(byMember.statusCode).toBe(403);
    expect(byMember.body.code).toBe('SELF_EXCLUDED');

    const byNote = await call(membersCheckin, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { member_id: MEMBER_EXCLUDED_BY_NOTE },
    });
    expect(byNote.statusCode).toBe(403);
    expect(byNote.body.code).toBe('SELF_EXCLUDED');

    // Fail closed 503 when self-exclusion lookup errors
    harness.db.failTables.commander_self_exclusions = true;
    const outage = await call(membersCheckin, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { member_id: MEMBER_LINKED },
    });
    expect(outage.statusCode).toBe(503);
    expect(outage.body.code).toBe('EXCLUSION_CHECK_UNAVAILABLE');
    harness.db.failTables.commander_self_exclusions = false;

    // Non-excluded linked member still checks in cleanly
    const ok = await call(membersCheckin, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { member_id: MEMBER_LINKED },
    });
    expect(ok.statusCode).toBe(200);
  });

  it('POST /api/time-billing/sessions blocks self-excluded members (user_id, member_id, note tag), fails closed 503, and syncs active player session for linked members', async () => {
    const src = readSrc('pages/api/time-billing/sessions/index.js');
    expect(src).toMatch(/\.select\([^)]*user_id[^)]*notes/);

    for (const memberId of [MEMBER_EXCLUDED_BY_USER, MEMBER_EXCLUDED_BY_MEMBER_ID, MEMBER_EXCLUDED_BY_NOTE]) {
      const blocked = await call(timeBillingSessions, {
        method: 'POST',
        headers: await staffHeader(CASHIER),
        body: { player_name: 'Blocked Player', member_id: memberId, table_number: 1, seat_number: 2, rate_per_hour: 12 },
      });
      expect(blocked.statusCode).toBe(403);
      expect(blocked.body.code).toBe('SELF_EXCLUDED');
    }
    expect(harness.db.tables.commander_table_sessions).toHaveLength(0);

    harness.db.failTables.commander_self_exclusions = true;
    const outage = await call(timeBillingSessions, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: { player_name: 'Alice Aces', member_id: MEMBER_LINKED, table_number: 1, seat_number: 3, rate_per_hour: 12 },
    });
    expect(outage.statusCode).toBe(503);
    expect(outage.body.code).toBe('EXCLUSION_CHECK_UNAVAILABLE');
    harness.db.failTables.commander_self_exclusions = false;

    // Linked active member starts session -> ensures commander_player_sessions with member.user_id
    const started = await call(timeBillingSessions, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: { player_name: 'Alice Aces', member_id: MEMBER_LINKED, table_number: 1, seat_number: 3, rate_per_hour: 12 },
    });
    expect(started.statusCode).toBe(201);
    expect(harness.db.tables.commander_player_sessions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ venue_id: VENUE_ID, player_id: USER_LINKED, status: 'active' }),
      ])
    );
  });
});

// ============================================================================
// 4. PR #445 Regression: SatinDialog pauseFocusTrap + disableEscape
// ============================================================================
describe('4. SatinDialog pauseFocusTrap and disableEscape preserve portaled IdCaptureModal', () => {
  it('keeps portaled child dialog focused on Tab/Shift+Tab and open on Escape while paused', () => {
    function PortaledOverlayHarness() {
      const [parentOpen, setParentOpen] = React.useState(true);
      const [idCaptureOpen, setIdCaptureOpen] = React.useState(true);
      return h(
        'div',
        null,
        h(
          SatinDialog,
          {
            id: 'add-member-modal',
            open: parentOpen,
            onDismiss: () => setParentOpen(false),
            disableEscape: idCaptureOpen,
            pauseFocusTrap: idCaptureOpen,
            label: 'New Club Member',
          },
          h(SatinButton, { 'data-testid': 'parent-btn' }, 'Parent Action'),
        ),
        idCaptureOpen
          ? h(
              'div',
              { role: 'dialog', 'aria-label': 'ID Capture', 'data-testid': 'portaled-id-capture' },
              h('button', { type: 'button', 'data-testid': 'id-capture-btn', onClick: () => setIdCaptureOpen(false) }, 'Capture Frame'),
            )
          : null,
      );
    }

    const { getByTestId, queryByTestId } = render(h(PortaledOverlayHarness));
    const captureBtn = getByTestId('id-capture-btn');
    captureBtn.focus();
    expect(document.activeElement).toBe(captureBtn);

    // Escape does not dismiss SatinDialog while disableEscape is true
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(getByTestId('parent-btn')).toBeTruthy();

    // Tab and Shift+Tab do not yank focus out of IdCaptureModal while pauseFocusTrap is true
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(captureBtn);
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(captureBtn);

    // Closing IdCaptureModal restores normal Escape dismissal on SatinDialog
    fireEvent.click(captureBtn);
    expect(queryByTestId('portaled-id-capture')).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(queryByTestId('parent-btn')).toBeNull();
  });

  it('AddMemberModal wires disableEscape and pauseFocusTrap to showIdCapture without redundant Escape useEffect', () => {
    const src = readSrc('src/components/commander/members/AddMemberModal.jsx');
    expect(src).toContain('disableEscape={showIdCapture}');
    expect(src).toContain('pauseFocusTrap={showIdCapture}');
    expect(src).not.toMatch(/if\s*\(!isOpen \|\| showIdCapture\) return undefined;/);
  });
});

// ============================================================================
// 5. waitlist/public-join user_id Linking & resolveMemberUserId Formatted Phones
// ============================================================================
describe('5. public-join auto-enroll user_id and resolveMemberUserId formatted phone matching', () => {
  it('POST /api/waitlist/public-join writes user_id on new auto-enrolled member and backfills unlinked email matches', async () => {
    // New user auto-enrolled with user_id
    const newJoin = await call(publicJoin, {
      method: 'POST',
      headers: { authorization: 'Bearer token-web-new' },
      body: { venue_id: VENUE_ID, game_type: 'nlh', stakes: '1/3' },
    });
    expect(newJoin.statusCode).toBe(201);
    const createdMember = harness.db.tables.commander_members.find((m) => m.email === 'wendy@example.com');
    expect(createdMember).toBeTruthy();
    expect(createdMember.user_id).toBe(USER_WEB_NEW);

    // Existing unlinked member matched by email receives user_id backfill
    const backfillJoin = await call(publicJoin, {
      method: 'POST',
      headers: { authorization: 'Bearer token-web-backfill' },
      body: { venue_id: VENUE_ID, game_type: 'nlh', stakes: '1/3' },
    });
    expect(backfillJoin.statusCode).toBe(201);
    const updatedMember = harness.db.tables.commander_members.find((m) => m.id === MEMBER_EMAIL_UNLINKED);
    expect(updatedMember.user_id).toBe(USER_WEB_BACKFILL);

    // Already linked member matched by (venue_id, user_id) does not duplicate row
    const countBefore = harness.db.tables.commander_members.length;
    const existingJoin = await call(publicJoin, {
      method: 'POST',
      headers: { authorization: 'Bearer token-linked' },
      body: { venue_id: VENUE_ID, game_type: 'nlh', stakes: '1/3' },
    });
    expect(existingJoin.statusCode).toBe(201);
    expect(harness.db.tables.commander_members.length).toBe(countBefore);
  });

  it('resolveMemberUserId matches formatted phone variants and refuses ambiguous normalized duplicates', async () => {
    // Stored as '(512) 555-0101' on MEMBER_LINKED
    for (const variant of ['5125550101', '+15125550101', '512-555-0101', '512.555.0101', '1-512-555-0101']) {
      const hit = await resolveMemberUserId(wrappedClient(), { venueId: VENUE_ID, playerPhone: variant });
      expect(hit.playerId, variant).toBe(USER_LINKED);
      expect(hit.member?.id, variant).toBe(MEMBER_LINKED);
    }

    // Exotic formatting stored as '512 / 555 / 0999' matched via suffix fallback
    const exoticUser = '99999999-9999-4999-8999-999999999991';
    harness.db.tables.commander_members.push({
      id: '88888888-8888-4888-8888-888888888881',
      venue_id: VENUE_ID,
      user_id: exoticUser,
      first_name: 'Exotic',
      last_name: 'Format',
      phone: '512 / 555 / 0999',
      membership_status: 'active',
    });
    const exoticHit = await resolveMemberUserId(wrappedClient(), { venueId: VENUE_ID, playerPhone: '+15125550999' });
    expect(exoticHit.playerId).toBe(exoticUser);

    // Ambiguous duplicate normalized phones must NOT guess
    harness.db.tables.commander_members.push({
      id: '88888888-8888-4888-8888-888888888882',
      venue_id: VENUE_ID,
      user_id: '99999999-9999-4999-8999-999999999992',
      first_name: 'Second',
      last_name: 'Owner',
      phone: '512-555-0101',
      membership_status: 'active',
    });
    const ambiguous = await resolveMemberUserId(wrappedClient(), { venueId: VENUE_ID, playerPhone: '5125550101' });
    expect(ambiguous.playerId).toBeNull();
    expect(ambiguous.member).toBeNull();
  });
});

// ============================================================================
// 6. Hardened pages/api/notifications/send.js
// ============================================================================
describe('6. notifications/send hardening', () => {
  it('rejects null-player_id in_app without inserting a phantom row, and skips null-player_id in_app on broadcasts', async () => {
    const directRes = await call(notificationsSend, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { player_id: MEMBER_UNLINKED, type: 'custom', channels: ['in_app'], message: 'Hello Unlinked' },
    });
    expect(directRes.statusCode).toBe(201);
    expect(directRes.body.data.sent_count).toBe(0);
    expect(directRes.body.data.failed_count).toBe(1);
    expect(directRes.body.data.errors[0].error).toBe('No Player Account Linked For In-App Notification');
    expect(harness.db.tables.commander_notifications).toHaveLength(0);

    // Broadcast with one unlinked seated member (phone only) and one linked seated member
    harness.db.tables.commander_table_sessions.push(
      { id: 'ts-unlinked', venue_id: VENUE_ID, member_id: MEMBER_UNLINKED, status: 'active' },
      { id: 'ts-linked', venue_id: VENUE_ID, member_id: MEMBER_LINKED, status: 'active' },
    );
    const bcastRes = await call(notificationsSend, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { target: 'seated', type: 'announcement', channels: ['in_app'], message: 'High Hand Starting' },
    });
    expect(bcastRes.statusCode).toBe(200);
    expect(bcastRes.body.data.sent_count).toBe(1);
    expect(harness.db.tables.commander_notifications).toHaveLength(1);
    expect(harness.db.tables.commander_notifications[0].player_id).toBe(USER_LINKED);
  });

  it('enforces commander_player_preferences opt-outs across SMS, push, email, and promotions', async () => {
    harness.db.tables.commander_player_preferences.push({
      id: 'pref-1',
      venue_id: VENUE_ID,
      player_id: USER_LINKED,
      notification_preferences: { sms: false, push: false, email: false, promotions: false },
    });

    const res = await call(notificationsSend, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: {
        player_id: MEMBER_LINKED,
        type: 'custom',
        channels: ['sms', 'push', 'email'],
        message: 'Opt-Out Test',
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.body.data.sent_count).toBe(0);
    expect(res.body.data.failed_count).toBe(3);
    expect(providerState.smsCalls).toHaveLength(0);
    expect(providerState.webPushCalls).toHaveLength(0);
    expect(providerState.emailCalls).toHaveLength(0);

    // Promo opt-out also blocks promotional in_app
    const promoRes = await call(notificationsSend, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: {
        player_id: MEMBER_LINKED,
        type: 'promotion',
        channels: ['in_app'],
        message: 'Promo Opt-Out Test',
      },
    });
    expect(promoRes.statusCode).toBe(201);
    expect(promoRes.body.data.sent_count).toBe(0);
    expect(promoRes.body.data.failed_count).toBe(1);
  });

  it('excludes self-excluded players on type=promotion for direct sends and broadcasts (fail closed on DB error)', async () => {
    const directBlocked = await call(notificationsSend, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { player_id: MEMBER_EXCLUDED_BY_USER, type: 'promotion', channels: ['in_app'], message: 'Promo Blast' },
    });
    expect(directBlocked.statusCode).toBe(403);
    expect(directBlocked.body.code).toBe('SELF_EXCLUDED');

    // Broadcast to waitlist with one excluded player and one active player
    harness.db.tables.commander_waitlist.push(
      { id: 'wl-excl', venue_id: VENUE_ID, player_id: USER_EXCLUDED, status: 'waiting', game_type: 'nlh' },
      { id: 'wl-ok', venue_id: VENUE_ID, player_id: USER_LINKED, status: 'waiting', game_type: 'nlh' },
    );
    const bcast = await call(notificationsSend, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { target: 'waitlist', type: 'promotion', channels: ['in_app'], message: 'Friday Splash Pots' },
    });
    expect(bcast.statusCode).toBe(200);
    expect(bcast.body.data.sent_count).toBe(1);
    expect(harness.db.tables.commander_notifications.map((r) => r.player_id)).toEqual([USER_LINKED]);

    // Fail closed 503 when self-exclusion DB lookup errors on promotion
    harness.db.failTables.commander_self_exclusions = true;
    const promoOutage = await call(notificationsSend, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { target: 'waitlist', type: 'promotion', channels: ['in_app'], message: 'Friday Splash Pots' },
    });
    expect(promoOutage.statusCode).toBe(503);
    harness.db.failTables.commander_self_exclusions = false;
  });

  it('dispatches VAPID sendWebPushToPlayer even when OneSignal is also configured, and includes roster email in seated broadcasts', async () => {
    providerState.oneSignalConfigured = true;
    providerState.webPushConfigured = true;
    providerState.webPushSent = 1;

    const pushRes = await call(notificationsSend, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { player_id: MEMBER_LINKED, type: 'custom', channels: ['push'], message: 'VAPID Independent Of OneSignal' },
    });
    expect(pushRes.statusCode).toBe(201);
    expect(pushRes.body.data.sent_count).toBe(1);
    expect(providerState.webPushCalls).toHaveLength(1);
    expect(providerState.webPushCalls[0].playerId).toBe(USER_LINKED);

    // Seated broadcast delivers to member's roster email even when member has no linked user_id
    harness.db.tables.commander_table_sessions.push(
      { id: 'ts-email', venue_id: VENUE_ID, member_id: MEMBER_UNLINKED, status: 'active' },
    );
    const emailBcast = await call(notificationsSend, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { target: 'seated', type: 'announcement', channels: ['email'], title: 'Room Update', message: 'Dinner Break At 7 PM' },
    });
    expect(emailBcast.statusCode).toBe(200);
    expect(emailBcast.body.data.sent_count).toBe(1);
    expect(providerState.emailCalls).toHaveLength(1);
    expect(providerState.emailCalls[0].to).toBe('una@club.test');
  });
});

// ============================================================================
// 7. Churn Win-Back Attribution, Contact Fallback, Unlinked in_app & $0 Idempotency
// ============================================================================
async function acceptMarketing(playerId = USER_LINKED) {
  harness.db.users['marketing-test-token'] = {id:playerId};
  const profile = harness.db.tables.profiles.find(p => p.id === playerId);
  profile.phone_verified = true;
  const result = await call(myPreferences,{method:'PUT',headers:{authorization:'Bearer marketing-test-token'},
    body:{venue_id:VENUE_ID,notification_preferences:{marketing_sms:true}}});
  expect(result.statusCode).toBe(200);
}

describe('7. Churn win-back attribution, contact fallback, unlinked in_app, $0 idempotency, and dialog UX', () => {
  async function preferencesForMarketing() {
    await acceptMarketing();
    const row = harness.db.tables.commander_player_preferences.find(p => p.player_id === USER_LINKED && p.venue_id === VENUE_ID);
    delete row.notification_preferences.sms;
    delete row.notification_preferences.promotions;
    return row.notification_preferences;
  }
  async function dispatchMarketing(sender, channels = ['sms']) {
    return call(sender === 'manual' ? notificationsSend : churnWinback, {
      method: 'POST', headers: await staffHeader(MANAGER), body: sender === 'manual'
        ? {player_id:MEMBER_LINKED,type:'promotion',message:'A Room Offer',channels}
        : {venue_id:VENUE_ID,member_id:MEMBER_LINKED,comp_amount:0,message:'A Room Offer',channels},
    });
  }

  for (const sender of ['manual', 'churn']) {
    it.each([false,true])(`${sender} observes global SMS opt-outs and explicit room overrides (room override %s)`, async override => {
      const prefs = await preferencesForMarketing();
      harness.db.tables.commander_player_preferences.push({id:'global-optout',player_id:USER_LINKED,venue_id:null,notification_preferences:{sms_enabled:false}});
      if (override) prefs.sms = true;
      await dispatchMarketing(sender);
      expect(providerState.smsCalls).toHaveLength(override ? 1 : 0);
    });

    it.each([{sms:true,sms_enabled:false},{promotions:true,promotional:false}])(`${sender} cannot lose a same-room false alias veto: %j`, async aliases => {
      Object.assign(await preferencesForMarketing(), aliases);
      await dispatchMarketing(sender);
      expect(providerState.smsCalls).toHaveLength(0);
    });

    it.each(['global','room'])(`${sender} fails SMS closed when the required %s preferences lookup fails`, async scope => {
      await preferencesForMarketing();
      const originalFrom = harness.db.client.from;
      harness.db.client.from = table => {
        const query = originalFrom(table);
        if (table !== 'commander_player_preferences') return query;
        let kind = 'room';
        const is = query.is;
        query.is = (column, value) => { if(column === 'venue_id' && value === null) kind='global'; return is(column,value); };
        const then = query.then.bind(query);
        query.then = (resolve,reject) => kind === scope
          ? Promise.resolve({data:null,error:{message:'Preferences Unavailable'}}).then(resolve,reject) : then(resolve,reject);
        return query;
      };
      await dispatchMarketing(sender, ['sms','email']);
      expect(providerState.smsCalls).toHaveLength(0);
      expect(providerState.emailCalls).toHaveLength(1);
      expect(harness.db.tables.commander_notifications.some(n => n.channel==='sms' && /Could Not Check Player Text Preferences/.test(n.metadata?.error || ''))).toBe(true);
    });

    it.each(['venue_id','player_id','phone'])(`${sender} cannot inherit a marketing receipt bound to another %s`, async key => {
      const prefs = await preferencesForMarketing();
      prefs.marketing_sms_consent[key] = key === 'venue_id' ? 999999 : key === 'phone' ? '+15125559999' : 'another-player';
      await dispatchMarketing(sender);
      expect(providerState.smsCalls).toHaveLength(0);
    });
  }

  it('writes attribution metadata verified via computeReturnAttribution, falls back to profiles phone/email, and fails unlinked in_app cleanly', async () => {
    // Linked member with null member.phone and null member.email falls back to profiles
    await acceptMarketing(USER_PROFILE_ONLY);
    const winRes = await call(churnWinback, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: {
        venue_id: VENUE_ID,
        member_id: MEMBER_PROFILE_FALLBACK,
        comp_amount: 25,
        message: 'Welcome Back Pete!',
        channels: ['in_app', 'sms', 'email'],
      },
    });
    expect(winRes.statusCode).toBe(201);
    expect(winRes.body.data.sent_count).toBe(3);
    expect(providerState.smsCalls[0].to).toBe('+15125550666');
    expect(providerState.emailCalls[0].to).toBe('pete.profile@example.com');

    // Feed written commander_notifications rows into computeReturnAttribution with a subsequent checkin
    const writtenNotifs = harness.db.tables.commander_notifications.filter((n) => n.metadata?.member_id === MEMBER_PROFILE_FALLBACK);
    expect(writtenNotifs.length).toBe(3);
    const futureCheckin = {
      id: 'chk-1',
      member_id: MEMBER_PROFILE_FALLBACK,
      checked_in_at: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
    };
    const attr = computeReturnAttribution(writtenNotifs, [futureCheckin], [], 14);
    expect(attr.sent_count).toBe(1);
    expect(attr.returned_count).toBe(1);
    expect(attr.per_player[0].player_name).toBe('Pete Profile');
    expect(attr.per_player[0].offer_code).toBe('WINBACK25');
    expect(attr.per_player[0].comp_credited).toBe(true);
    expect(attr.per_player[0].returned).toBe(true);

    // Unlinked member with channels=['in_app'] fails cleanly without inserting a player_id=null status='sent' row
    const beforeCount = harness.db.tables.commander_notifications.length;
    const unlinkedRes = await call(churnWinback, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: {
        venue_id: VENUE_ID,
        member_id: MEMBER_UNLINKED,
        comp_amount: 0,
        message: 'Come Back Una!',
        channels: ['in_app'],
      },
    });
    expect(unlinkedRes.statusCode).toBe(201);
    expect(unlinkedRes.body.data.sent_count).toBe(0);
    expect(unlinkedRes.body.data.failed_count).toBe(1);
    expect(harness.db.tables.commander_notifications.length).toBe(beforeCount);
  });

  it('default-on preferences cannot authorize churn or manual marketing; authenticated consent and withdrawal govern both', async () => {
    harness.db.tables.commander_player_preferences.push({id:'default-prefs',player_id:USER_LINKED,venue_id:VENUE_ID,
      notification_preferences:{sms:true,promotions:true}});
    const churnBody = {venue_id:VENUE_ID,member_id:MEMBER_LINKED,comp_amount:0,message:'A Special Offer',channels:['sms']};
    await call(churnWinback,{method:'POST',headers:await staffHeader(MANAGER),body:churnBody});
    const directBody = {player_id:MEMBER_LINKED,type:'promotion',message:'A Special Offer',channels:['sms']};
    await call(notificationsSend,{method:'POST',headers:await staffHeader(MANAGER),body:directBody});
    expect(providerState.smsCalls).toHaveLength(0);
    expect(harness.db.tables.commander_notifications.filter(n=>n.channel==='sms').every(n=>!n.metadata.attempt)).toBe(true);
    await acceptMarketing();
    await call(notificationsSend,{method:'POST',headers:await staffHeader(MANAGER),body:directBody});
    expect(providerState.smsCalls).toHaveLength(1);
    expect(providerState.smsCalls[0].options.purpose).toBe('marketing');
    await call(myPreferences,{method:'PUT',headers:{authorization:'Bearer marketing-test-token'},
      body:{venue_id:VENUE_ID,notification_preferences:{marketing_sms:false}}});
    await call(notificationsSend,{method:'POST',headers:await staffHeader(MANAGER),body:directBody});
    expect(providerState.smsCalls).toHaveLength(1);
  });

  it('a churn consent refusal cannot erase a concurrently committed attempt receipt', async () => {
    const from = harness.db.client.from;
    let raced = false;
    harness.db.client.from = table => {
      const query = from(table);
      if (table === 'commander_notifications') {
        const update = query.update;
        query.update = payload => {
          if (!raced && /Marketing/.test(payload.metadata?.error || '')) {
            raced = true;
            const notice = harness.db.tables.commander_notifications.find(n=>n.channel==='sms');
            Object.assign(notice,{status:'delivered',metadata:{...notice.metadata,attempt:'fresh-churn-attempt',
              prelude_event_id:'fresh-churn-event',message_sid:'fresh-churn-message',sms_outcome:'delivered',sms_unknown:false}});
          }
          return update(payload);
        };
      }
      return query;
    };
    const response = await call(churnWinback,{method:'POST',headers:await staffHeader(MANAGER),
      body:{venue_id:VENUE_ID,member_id:MEMBER_LINKED,comp_amount:0,message:'An Offer',channels:['sms']}});
    expect(raced).toBe(true);
    expect(providerState.smsCalls).toHaveLength(0);
    expect(harness.db.tables.commander_notifications.find(n=>n.channel==='sms')).toMatchObject({status:'delivered',
      metadata:{attempt:'fresh-churn-attempt',prelude_event_id:'fresh-churn-event',message_sid:'fresh-churn-message'}});
    expect(response.body.data.sent_count).toBe(1);
  });

  it('churn send acknowledgment cannot overwrite its early delivered callback', async () => {
    await acceptMarketing();
    let finish;let correlation;
    providerState.smsHook=options=>{correlation=options.correlationId;return new Promise(resolve=>{finish=resolve;});};
    const pending=call(churnWinback,{method:'POST',headers:await staffHeader(MANAGER),body:{venue_id:VENUE_ID,member_id:MEMBER_LINKED,comp_amount:0,message:'We Miss You',channels:['sms']}});
    await vi.waitFor(()=>expect(providerState.smsCalls).toHaveLength(1));
    const notice=harness.db.tables.commander_notifications.find(n=>n.channel==='sms');
    Object.assign(notice,{status:'delivered',metadata:{...notice.metadata,message_sid:'churn-notify',prelude_event_id:'churn-delivered',sms_outcome:'delivered',sms_unknown:false}});
    finish({success:true,messageId:'churn-notify',status:'sent'});
    const response=await pending;
    expect(response.statusCode).toBe(201);
    expect(harness.db.tables.commander_notifications.find(n=>n.id===notice.id)).toMatchObject({status:'delivered',metadata:{attempt:correlation,prelude_event_id:'churn-delivered'}});
    expect(correlation).toMatch(/^[a-f0-9-]{36}$/);
    expect(correlation).not.toBe(notice.id);
  });

  it('prevents concurrent $0 comp win-back requests from double-sending SMS/email via request-level idempotency', async () => {
    await acceptMarketing();
    const hdrs = { ...(await staffHeader(MANAGER)), 'Idempotency-Key': 'winback-zero-race-key-1' };
    const body = {
      venue_id: VENUE_ID,
      member_id: MEMBER_LINKED,
      comp_amount: 0,
      message: 'We Miss You At The Tables!',
      channels: ['sms', 'email'],
    };

    const [r1, r2] = await Promise.all([
      call(churnWinback, { method: 'POST', headers: hdrs, body }),
      call(churnWinback, { method: 'POST', headers: hdrs, body }),
    ]);

    const statuses = [r1.statusCode, r2.statusCode].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);
    expect(providerState.smsCalls).toHaveLength(1);
    expect(providerState.emailCalls).toHaveLength(1);

    // Replay with same Idempotency-Key returns stored 201 without sending a second SMS/email
    const replay = await call(churnWinback, { method: 'POST', headers: hdrs, body });
    expect(replay.statusCode).toBe(201);
    expect(providerState.smsCalls).toHaveLength(1);
    expect(providerState.emailCalls).toHaveLength(1);
  });

  it('WinBackOfferDialog sends Idempotency-Key, shows error on 0 sent + $0 comp, and shows partial warning when comp succeeds but delivery fails', async () => {
    const capturedHeaders = [];
    const onSuccess = vi.fn();
    const onClose = vi.fn();

    // Case A: sent_count === 0 and comp_amount === 0 -> error banner, NO onSuccess
    providerState.commanderFetchHandler = async (_url, opts) => {
      capturedHeaders.push(opts.headers);
      return new Response(JSON.stringify({
        success: true,
        data: {
          comp_amount: 0,
          sent_count: 0,
          failed_count: 1,
          deliveries: [{ channel: 'in_app', ok: false, status: 'failed', error: 'No Player Account Linked For In-App Notification' }],
        },
      }), { status: 201, headers: { 'Content-Type': 'application/json' } });
    };

    const player = { player_id: MEMBER_UNLINKED, member_id: MEMBER_UNLINKED, player_name: 'Una Unlinked', risk_score: 88 };
    const { getByRole, getByTestId } = render(
      h(WinBackOfferDialog, { open: true, player, venueId: VENUE_ID, onClose, onSuccess })
    );

    fireEvent.click(getByRole('button', { name: 'No Comp' }));
    fireEvent.click(getByRole('button', { name: /Review & Approve Offer/i }));
    fireEvent.click(getByRole('button', { name: /Confirm & Send Win-Back Offer/i }));

    await waitFor(() => expect(getByTestId('winback-error-banner')).toBeTruthy());
    expect(capturedHeaders[0]['Idempotency-Key']).toBeTruthy();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    cleanup();

    // Case B: comp_amount === 25 and sent_count === 0 -> explicit partial-delivery warning banner
    const onSuccessPartial = vi.fn();
    providerState.commanderFetchHandler = async () => new Response(JSON.stringify({
      success: true,
      data: {
        comp_amount: 25,
        sent_count: 0,
        failed_count: 1,
        deliveries: [{ channel: 'in_app', ok: false, status: 'failed', error: 'No Player Account Linked For In-App Notification' }],
      },
    }), { status: 201, headers: { 'Content-Type': 'application/json' } });

    const second = render(
      h(WinBackOfferDialog, { open: true, player, venueId: VENUE_ID, onClose, onSuccess: onSuccessPartial })
    );
    fireEvent.click(second.getByRole('button', { name: /Review & Approve Offer/i }));
    fireEvent.click(second.getByRole('button', { name: /Confirm & Send Win-Back Offer/i }));

    await waitFor(() => expect(second.getByTestId('winback-warning-banner')).toBeTruthy());
    expect(second.getByTestId('winback-warning-banner').textContent).toContain('$25.00 Comp Was Credited');
    expect(onSuccessPartial).toHaveBeenCalledWith(expect.objectContaining({ sentCount: 0, compAmount: 25, partialWarning: expect.any(String) }));

    // Verify churn-prediction.js displays actual row.channel rather than hardcoding In-App Offer
    const churnSrc = readSrc('pages/commander/churn-prediction.js');
    expect(churnSrc).toContain('formatAttributionChannel(row.channel)');
    expect(churnSrc).not.toContain('{row.offer_title} · In-App Offer');
  });
});

// ============================================================================
// 8. Dashboard TvOfflineAlert Role Gate & TestPushPanel Hardening
// ============================================================================
describe('8. Dashboard TvOfflineAlert role gate and TestPushPanel diagnostics hardening', () => {
  it('gates TvOfflineAlert with canRoleAccessRoute(/commander/displays) hiding it from dealer, cashier, and security', () => {
    const dashSrc = readSrc('pages/commander/dashboard.js');
    expect(dashSrc).toContain("canRoleAccessRoute(staffRole, '/commander/displays') && <TvOfflineAlert");

    for (const blockedRole of ['dealer', 'cashier', 'security']) {
      expect(canRoleAccessRoute(blockedRole, '/commander/displays'), blockedRole).toBe(false);
    }
    for (const allowedRole of ['owner', 'manager', 'admin', 'dualrate', 'floor', 'brush']) {
      expect(canRoleAccessRoute(allowedRole, '/commander/displays'), allowedRole).toBe(true);
    }
  });

  it('GET /api/notifications/test-push returns vapid_public_key and TestPushPanel shows Web Push Status Unavailable on fetch failure + uses server vapid_public_key fallback', async () => {
    const prevNextPub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    const prevServerPub = process.env.VAPID_PUBLIC_KEY;
    try {
      delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
      process.env.VAPID_PUBLIC_KEY = 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U';

      const diagRes = await call(testPush, {
        method: 'GET',
        query: { venue_id: String(VENUE_ID) },
        headers: await staffHeader(MANAGER),
      });
      expect(diagRes.statusCode).toBe(200);
      expect(diagRes.body.vapid_public_key).toBe(process.env.VAPID_PUBLIC_KEY);
      expect(diagRes.body.data.vapid_public_key).toBe(process.env.VAPID_PUBLIC_KEY);

      // A. Fetch failure renders "Web Push Status Unavailable" (never "Web Push Not Configured")
      providerState.commanderFetchHandler = async () => {
        throw new Error('network offline');
      };
      const firstRender = render(h(TestPushPanel, { venueId: VENUE_ID }));
      await waitFor(() => {
        expect(firstRender.getByTestId('webpush-config-badge').textContent).toBe('Web Push Status Unavailable');
      });
      expect(firstRender.getByTestId('webpush-config-badge').textContent).not.toBe('Web Push Not Configured');
      cleanup();

      // B. Server vapid_public_key fallback enables browser push subscription when NEXT_PUBLIC_VAPID_PUBLIC_KEY is unset
      const subscribeSpy = vi.fn(async () => ({
        toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/h4-test', keys: { p256dh: 'p', auth: 'a' } }),
      }));
      Object.defineProperty(window, 'PushManager', { value: function PushManager() {}, configurable: true });
      Object.defineProperty(window, 'Notification', {
        value: { permission: 'granted', requestPermission: vi.fn(async () => 'granted') },
        configurable: true,
      });
      Object.defineProperty(navigator, 'serviceWorker', {
        value: {
          getRegistration: vi.fn(async () => ({
            pushManager: {
              getSubscription: vi.fn(async () => null),
              subscribe: subscribeSpy,
            },
          })),
        },
        configurable: true,
      });

      providerState.commanderFetchHandler = async (_url, opts) => {
        if (opts?.method === 'POST') {
          return new Response(JSON.stringify({ success: true, ok: true, active_subscriptions: 1 }), { status: 200 });
        }
        return new Response(JSON.stringify({
          success: true,
          webpush_configured: true,
          vapid_public_key: process.env.VAPID_PUBLIC_KEY,
          active_subscriptions: 0,
          staff_user_id_linked: true,
        }), { status: 200 });
      };

      const secondRender = render(h(TestPushPanel, { venueId: VENUE_ID }));
      await waitFor(() => {
        expect(secondRender.getByRole('button', { name: 'Enable Browser Push' })).toBeTruthy();
      });
      fireEvent.click(secondRender.getByRole('button', { name: 'Enable Browser Push' }));
      await waitFor(() => expect(subscribeSpy).toHaveBeenCalledTimes(1));
      expect(subscribeSpy.mock.calls[0][0].applicationServerKey).toBeInstanceOf(Uint8Array);
      await waitFor(() => {
        expect(secondRender.getByTestId('test-push-feedback').textContent).toContain('Subscribed');
      });
    } finally {
      if (prevNextPub === undefined) delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
      else process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = prevNextPub;
      if (prevServerPub === undefined) delete process.env.VAPID_PUBLIC_KEY;
      else process.env.VAPID_PUBLIC_KEY = prevServerPub;
    }
  });
});
