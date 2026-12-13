/**
 * Lane 4 Unit & Integration Tests:
 *  1. POST /api/members (optional user_id validation, duplicate 409, 23505 race, cross-venue allowed)
 *     and GET /api/members?linked=linked|unlinked
 *  2. Automatic commander_members.user_id propagation on POST /api/waitlist, POST /api/waitlist/seat,
 *     and POST /api/dealer/seat (never writing member.id into profiles(id) FK)
 *  3. GET /api/player/my-promos-comps (strict JWT auth, ignores client user_id, per-venue assembly,
 *     leaderboard match by player_id and player_key, clean unlinked empty state)
 *  4. GET & POST /api/notifications/test-push (action: 'subscribe' & action: 'send_test', role guard,
 *     honest ok: false when sent === 0 or VAPID missing, legacy manager-only guard preserved)
 *  5. POST /api/ai/churn-winback (manager-only role guard, comp_amount bounds, self-exclusion & banned
 *     refusal 403, comp RPC + notification user_id + SMS suppression, same-day deterministic idempotency 409)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { resetCmdi, routePath } from './helpers/cmdiHarness';

const webPushState = {
  configured: true,
  sentToPlayer: 1,
  failedToPlayer: 0,
  playerCalls: [],
  venueCalls: [],
};
const smsCalls = [];
const emailCalls = [];

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => wrappedClient() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => wrappedClient() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {}, ai: {} },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: { WAITLIST_JOIN: 'waitlist_join', WAITLIST_SEAT: 'waitlist_seat' } }));
vi.mock('../../src/lib/commander/webPushSender', () => ({
  isWebPushConfigured: () => webPushState.configured,
  sendWebPushNotification: vi.fn(async () => ({ ok: true, sent: 1 })),
  sendWebPushToPlayer: vi.fn(async (_sb, args) => {
    webPushState.playerCalls.push(args);
    if (!webPushState.configured) return { sent: 0, skipped: 'vapid_unconfigured' };
    return { sent: webPushState.sentToPlayer, failed: webPushState.failedToPlayer, expired_removed: 0 };
  }),
  sendWebPushToVenue: vi.fn(async (_sb, args) => {
    webPushState.venueCalls.push(args);
    if (!webPushState.configured) return { sent: 0, skipped: 'vapid_unconfigured' };
    return { sent: 1, failed: 0, expired_removed: 0 };
  }),
}));
vi.mock('../../src/lib/commander/sms', async importOriginal => ({
  ...(await importOriginal()),
  isSmsConfigured: () => true,
  sendSMS: vi.fn(async (to, body) => {
    smsCalls.push({ to, body });
    return { success: true, messageId: 'SM_winback_1' };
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
    emailCalls.push(args);
    return { ok: true, id: 're_winback_1' };
  }),
}));
vi.mock('../../src/lib/serverAuth', () => ({
  getServerUserWithFallback: vi.fn(async (req, sb) => {
    const h = req?.headers?.authorization;
    if (!h || !String(h).startsWith('Bearer ')) return { user: null, error: 'No Token' };
    const token = String(h).slice(7).trim();
    const { data, error } = await sb.auth.getUser(token);
    if (error || !data?.user) return { user: null, error: error?.message || 'Invalid Token' };
    return { user: data.user, error: null };
  }),
}));

// Wrap memoryDb client to also support `.not(col, 'is', null)` used by GET /api/members?linked=linked
function wrappedClient() {
  const base = harness.client();
  return new Proxy(base, {
    get(target, prop) {
      if (prop === 'from') {
        return (tableName) => {
          const builder = target.from(tableName);
          let notNullCols = [];
          const origThen = builder.then.bind(builder);
          builder.not = (col, op, val) => {
            if (op === 'is' && val === null) notNullCols.push(col);
            return builder;
          };
          builder.then = (onFulfilled, onRejected) => {
            return origThen((res) => {
              if (res && !res.error && Array.isArray(res.data) && notNullCols.length > 0) {
                const filtered = res.data.filter((row) => notNullCols.every((c) => row[c] !== null && row[c] !== undefined));
                return onFulfilled ? onFulfilled({ ...res, data: filtered, count: filtered.length }) : { ...res, data: filtered, count: filtered.length };
              }
              return onFulfilled ? onFulfilled(res) : res;
            }, onRejected);
          };
          return builder;
        };
      }
      return target[prop];
    },
  });
}

const { default: membersIndex } = await import(routePath('pages/api/members/index.js'));
const { default: waitlistIndex } = await import(routePath('pages/api/waitlist/index.js'));
const { default: waitlistSeat } = await import(routePath('pages/api/waitlist/seat.js'));
const { default: dealerSeat } = await import(routePath('pages/api/dealer/seat.js'));
const { default: myPromosComps } = await import(routePath('pages/api/player/my-promos-comps.js'));
const { default: myPreferences } = await import(routePath('pages/api/player/my-preferences.js'));
const { default: testPush } = await import(routePath('pages/api/notifications/test-push.js'));
const { default: churnWinback, buildWinBackIdempotencyKey } = await import(routePath('pages/api/ai/churn-winback.js'));

const VENUE_A = 12;
const VENUE_B = 99;

const USER_ALICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_BOB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const USER_CAROL = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const USER_STAFF = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const USER_UNLINKED_ACCOUNT = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const MISSING_UUID = '99999999-9999-4999-8999-999999999999';

const MEMBER_LINKED = '11111111-1111-4111-8111-111111111111';
const MEMBER_UNLINKED = '22222222-2222-4222-8222-222222222222';
const MEMBER_BANNED = '33333333-3333-4333-8333-333333333333';
const MEMBER_EXCLUDED = '44444444-4444-4444-8444-444444444444';
const MEMBER_OTHER_VENUE = '55555555-5555-4555-8555-555555555555';

const MANAGER = staffRow('10000000-0000-4000-8000-000000000001', VENUE_A, 'manager', { user_id: USER_STAFF, display_name: 'Pat Manager' });
const FLOOR = staffRow('10000000-0000-4000-8000-000000000002', VENUE_A, 'floor', { user_id: USER_STAFF, display_name: 'Sam Floor' });
const DEALER = staffRow('10000000-0000-4000-8000-000000000003', VENUE_A, 'dealer', { display_name: 'Dan Dealer' });
const OTHER_MANAGER = staffRow('10000000-0000-4000-8000-000000000004', VENUE_B, 'manager', { display_name: 'Other Mgr' });

beforeEach(() => {
  webPushState.configured = true;
  webPushState.sentToPlayer = 1;
  webPushState.failedToPlayer = 0;
  webPushState.playerCalls.length = 0;
  webPushState.venueCalls.length = 0;
  smsCalls.length = 0;
  emailCalls.length = 0;

  const db = resetCmdi({
    commander_staff: [MANAGER, FLOOR, DEALER, OTHER_MANAGER],
    poker_venues: [
      { id: VENUE_A, name: 'Austin Card House', city: 'Austin', state: 'TX', timezone: 'America/Chicago', commander_enabled: true, auto_text_enabled: true },
      { id: VENUE_B, name: 'Dallas Poker Club', city: 'Dallas', state: 'TX', timezone: 'America/Chicago', commander_enabled: true, auto_text_enabled: true },
    ],
    commander_venue_settings: [
      { venue_id: VENUE_A, desk_customization: { tc_config: { business_day_rollover_hour: 0 } } },
    ],
    profiles: [
      { id: USER_ALICE, username: 'alice_aces', display_name: 'Alice Aces', full_name: 'Alice Player', avatar_url: null },
      { id: USER_BOB, username: 'bob_bluff', display_name: 'Bob Bluff', full_name: 'Bob Player', avatar_url: null },
      { id: USER_CAROL, username: 'carol_calls', display_name: 'Carol Calls', full_name: 'Carol Player', avatar_url: null },
      { id: USER_STAFF, username: 'pat_mgr', display_name: 'Pat Manager', full_name: 'Pat Manager', avatar_url: null },
      { id: USER_UNLINKED_ACCOUNT, username: 'solo_player', display_name: 'Solo Player', full_name: 'Solo Player', avatar_url: null },
    ],
    commander_members: [
      {
        id: MEMBER_LINKED, venue_id: VENUE_A, user_id: USER_ALICE, member_number: 'ACH-00001',
        first_name: 'Alice', last_name: 'Aces', phone: '5125550101', email: 'alice@example.com',
        membership_tier: 'monthly', membership_status: 'active', comp_balance: 45.5,
        comp_lifetime_earned: 120, comp_lifetime_redeemed: 74.5, time_balance_minutes: 120,
        total_visits: 14, total_hours_played: 42.5, notes: null,
      },
      {
        id: MEMBER_UNLINKED, venue_id: VENUE_A, user_id: null, member_number: 'ACH-00002',
        first_name: 'Walkin', last_name: 'Guest', phone: '5125550102', email: 'walkin@example.com',
        membership_tier: 'standard', membership_status: 'active', comp_balance: 0,
        time_balance_minutes: 60, total_visits: 2, notes: null,
      },
      {
        id: MEMBER_BANNED, venue_id: VENUE_A, user_id: USER_BOB, member_number: 'ACH-00003',
        first_name: 'Banned', last_name: 'Player', phone: '5125550103', email: 'banned@example.com',
        membership_tier: 'standard', membership_status: 'banned', comp_balance: 10,
        time_balance_minutes: 0, total_visits: 3, notes: null,
      },
      {
        id: MEMBER_EXCLUDED, venue_id: VENUE_A, user_id: USER_CAROL, member_number: 'ACH-00004',
        first_name: 'Carol', last_name: 'Excluded', phone: '5125550104', email: 'carol@example.com',
        membership_tier: 'monthly', membership_status: 'active', comp_balance: 15,
        time_balance_minutes: 0, total_visits: 5, notes: null,
      },
      {
        id: MEMBER_OTHER_VENUE, venue_id: VENUE_B, user_id: null, member_number: 'DPC-00001',
        first_name: 'Other', last_name: 'Venue', phone: '2145550199', email: 'other@example.com',
        membership_tier: 'standard', membership_status: 'active', comp_balance: 0,
        time_balance_minutes: 0, total_visits: 1, notes: null,
      },
    ],
    commander_comp_balances: [
      { id: 'cb-1', venue_id: VENUE_A, player_id: USER_ALICE, current_balance: 45.5, lifetime_earned: 120, lifetime_redeemed: 74.5, is_frozen: false },
    ],
    commander_promotions: [
      { id: 'promo-1', venue_id: VENUE_A, name: 'Splash Pot Fridays', description: '$500 Every Hour', promotion_type: 'splash_pot', prize_value: 500, status: 'active', is_active: true },
    ],
    commander_high_hands: [
      { id: 'hh-1', venue_id: VENUE_A, player_name: 'Alice Aces', cards: 'As Ah', hand_rank: 'Quad Aces', prize_amount: 500, table_number: 4, status: 'verified', verified: true, created_at: '2026-12-12T03:00:00.000Z' },
    ],
    commander_leaderboards: [
      { id: 'lb-1', venue_id: VENUE_A, name: 'Monthly Cash Leaderboard', leaderboard_type: 'hours', period_type: 'monthly', status: 'active', end_date: '2026-12-31' },
    ],
    commander_leaderboard_entries: [
      { id: 'lbe-1', leaderboard_id: 'lb-1', player_id: USER_ALICE, player_key: `p:${USER_ALICE}`, member_id: MEMBER_LINKED, player_name: 'Alice Aces', rank: 2, score: 420, points_earned: 420, hours_played: 42.5, sessions_count: 14, prize_won: 0, prize_paid: false },
    ],
    commander_promotion_awards: [
      { id: 'aw-1', venue_id: VENUE_A, promotion_id: 'promo-1', player_id: USER_ALICE, player_name: 'Alice Aces', award_type: 'high_hand', prize_value: 500, prize_description: 'Hourly High Hand Winner', status: 'paid', created_at: '2026-12-11T22:00:00.000Z' },
    ],
    commander_notifications: [
      { id: 'nt-1', venue_id: VENUE_A, player_id: USER_ALICE, notification_type: 'promotion', channel: 'in_app', title: 'High Hand Paid', message: 'You Won $500 High Hand!', status: 'sent', created_at: '2026-12-11T22:05:00.000Z' },
    ],
    commander_self_exclusions: [
      { id: 'excl-1', venue_id: VENUE_A, player_id: USER_CAROL, member_id: MEMBER_EXCLUDED, exclusion_type: 'self_exclusion', exclusion_status: 'active', scope: 'venue', lifted_at: null, expires_at: '2027-12-31T00:00:00.000Z' },
    ],
    commander_tables: [
      { id: 'tbl-1', venue_id: VENUE_A, table_number: 1, max_seats: 9, status: 'in_use', current_game_id: 'game-1' },
    ],
    commander_games: [
      { id: 'game-1', venue_id: VENUE_A, table_id: 'tbl-1', game_type: 'nlh', stakes: '1/3', status: 'running', current_players: 1, max_players: 9, created_at: '2026-12-12T01:00:00.000Z' },
    ],
    commander_seats: [
      { id: 'seat-1', game_id: 'game-1', seat_number: 3, status: 'empty', player_id: null, player_name: null },
    ],
    commander_table_seats: [],
    commander_table_sessions: [],
    commander_player_sessions: [],
    commander_checkins: [],
    commander_waitlist: [],
    commander_push_subscriptions: [],
    commander_member_comp_log: [],
    commander_activity_log: [],
    commander_notification_log: [],
    commander_player_preferences: [],
  });

  installPinLimiter(db);
  db.users['token-alice'] = { id: USER_ALICE, email: 'alice@example.com' };
  db.users['token-solo'] = { id: USER_UNLINKED_ACCOUNT, email: 'solo@example.com' };
  db.rpcHandlers.fn_sms_number_is_suppressed = () => ({ data: false, error: null });
  db.rpcHandlers.commander_claim_member_time_minutes = ({ p_member_id }) => {
    const m = db.tables.commander_members.find((r) => r.id === p_member_id);
    if (!m || !m.time_balance_minutes) return { data: 0, error: null };
    const claimed = m.time_balance_minutes;
    m.time_balance_minutes = 0;
    return { data: claimed, error: null };
  };
  db.rpcHandlers.commander_seat_waitlist_atomic = ({ p_entry }) => {
    const entry = db.tables.commander_waitlist.find((r) => r.id === p_entry);
    if (entry) entry.status = 'seated';
    return { data: { entry: { ...entry, status: 'seated' }, current_players: 2, seated_at: '2026-12-12T05:00:00.000Z' }, error: null };
  };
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
      type: args.p_type,
      reason: args.p_reason,
      idempotency_key: args.p_idempotency_key,
      created_at: new Date().toISOString(),
    });
    return { data: { replayed: false, member: m }, error: null };
  };
});

describe('1. Member Creation & Directory user_id Wiring (GET/POST /api/members)', () => {
  it('GET /api/members includes user_id and filters by ?linked=linked and ?linked=unlinked', async () => {
    const linkedRes = await call(membersIndex, {
      method: 'GET',
      query: { venue_id: String(VENUE_A), linked: 'linked' },
      headers: await staffHeader(MANAGER),
    });
    expect(linkedRes.statusCode).toBe(200);
    expect(linkedRes.body.data.members.length).toBe(3);
    expect(linkedRes.body.data.members.every((m) => Boolean(m.user_id))).toBe(true);

    const unlinkedRes = await call(membersIndex, {
      method: 'GET',
      query: { venue_id: String(VENUE_A), linked: 'unlinked' },
      headers: await staffHeader(MANAGER),
    });
    expect(unlinkedRes.statusCode).toBe(200);
    expect(unlinkedRes.body.data.members).toHaveLength(1);
    expect(unlinkedRes.body.data.members[0].id).toBe(MEMBER_UNLINKED);
    expect(unlinkedRes.body.data.members[0].user_id).toBeNull();
  });

  it('POST /api/members accepts valid user_id, rejects invalid UUID (400), missing profile (404), and duplicate venue link (409)', async () => {
    const badUuid = await call(membersIndex, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { venue_id: VENUE_A, first_name: 'New', last_name: 'BadUuid', user_id: 'not-a-uuid' },
    });
    expect(badUuid.statusCode).toBe(400);

    const missingProf = await call(membersIndex, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { venue_id: VENUE_A, first_name: 'New', last_name: 'MissingProf', user_id: MISSING_UUID },
    });
    expect(missingProf.statusCode).toBe(404);

    const dupInVenue = await call(membersIndex, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { venue_id: VENUE_A, first_name: 'Duplicate', last_name: 'Link', user_id: USER_ALICE },
    });
    expect(dupInVenue.statusCode).toBe(409);
    expect(dupInVenue.body.code).toBe('ALREADY_LINKED');

    // Valid unlinked profile creates cleanly in VENUE_A
    const created = await call(membersIndex, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { venue_id: VENUE_A, first_name: 'Solo', last_name: 'Linked', user_id: USER_UNLINKED_ACCOUNT },
    });
    expect(created.statusCode).toBe(201);
    expect(created.body.data.member.user_id).toBe(USER_UNLINKED_ACCOUNT);
    expect(created.body.data.linked_profile.username).toBe('solo_player');

    // Same USER_ALICE IS allowed in VENUE_B (per-venue uniqueness)
    const otherVenue = await call(membersIndex, {
      method: 'POST',
      headers: await staffHeader(OTHER_MANAGER),
      body: { venue_id: VENUE_B, first_name: 'Alice', last_name: 'Dallas', user_id: USER_ALICE },
    });
    expect(otherVenue.statusCode).toBe(201);
    expect(otherVenue.body.data.member.user_id).toBe(USER_ALICE);
  });
});

describe('2. Automatic user_id Propagation on Waitlist & Cash Seating', () => {
  it('POST /api/waitlist propagates commander_members.user_id when member_id is passed, and keeps null for unlinked members', async () => {
    const linkedJoin = await call(waitlistIndex, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { venue_id: VENUE_A, game_type: 'nlh', stakes: '1/3', member_id: MEMBER_LINKED },
    });
    expect(linkedJoin.statusCode).toBe(201);
    expect(linkedJoin.body.data.entry.player_id).toBe(USER_ALICE);
    expect(linkedJoin.body.data.entry.player_name).toBe('Alice Aces');

    const unlinkedJoin = await call(waitlistIndex, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { venue_id: VENUE_A, game_type: 'nlh', stakes: '1/3', member_id: MEMBER_UNLINKED },
    });
    expect(unlinkedJoin.statusCode).toBe(201);
    expect(unlinkedJoin.body.data.entry.player_id).toBeNull();
    expect(unlinkedJoin.body.data.entry.player_id).not.toBe(MEMBER_UNLINKED);
  });

  it('POST /api/waitlist/seat backfills missing player_id from linked club member and ensures commander_player_sessions', async () => {
    harness.db.tables.commander_waitlist.push({
      id: 'wl-1', venue_id: VENUE_A, game_type: 'nlh', stakes: '1/3',
      player_id: null, player_name: 'Alice Aces', player_phone: '5125550101',
      status: 'waiting', position: 1, created_at: '2026-12-12T04:00:00.000Z',
    });

    const seatRes = await call(waitlistSeat, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { waitlist_id: 'wl-1', table_number: 1, seat_number: 3 },
    });
    expect(seatRes.statusCode).toBe(200);
    expect(harness.db.tables.commander_waitlist[0].player_id).toBe(USER_ALICE);
    expect(harness.db.tables.commander_player_sessions.some((s) => s.player_id === USER_ALICE)).toBe(true);
  });

  it('POST /api/dealer/seat propagates member.user_id to commander_seats and commander_player_sessions', async () => {
    const res = await call(dealerSeat, {
      method: 'POST',
      headers: await staffHeader(DEALER),
      body: { member_id: MEMBER_LINKED, table_number: 1, seat_number: 3 },
    });
    expect(res.statusCode).toBe(200);
    const seatRow = harness.db.tables.commander_seats.find((s) => s.game_id === 'game-1' && s.seat_number === 3);
    expect(seatRow.player_id).toBe(USER_ALICE);
    expect(harness.db.tables.commander_player_sessions.some((s) => s.player_id === USER_ALICE)).toBe(true);
  });
});

describe('3. Authenticated Player My Promos & Comps (GET /api/player/my-promos-comps)', () => {
  it('refuses unauthenticated requests with 401 and never trusts client-supplied user_id', async () => {
    const unauth = await call(myPromosComps, {
      method: 'GET',
      query: { user_id: USER_ALICE },
      headers: {},
    });
    expect(unauth.statusCode).toBe(401);

    // Authenticated as solo user trying to spoof ?user_id=USER_ALICE gets ONLY solo's empty data
    const spoofed = await call(myPromosComps, {
      method: 'GET',
      query: { user_id: USER_ALICE },
      headers: { authorization: 'Bearer token-solo' },
    });
    expect(spoofed.statusCode).toBe(200);
    expect(spoofed.body.data.user_id).toBe(USER_UNLINKED_ACCOUNT);
    expect(spoofed.body.data.venues).toEqual([]);
  });

  it('returns per-venue membership, live comps, promos, high hands, leaderboard standings, awards, and notifications', async () => {
    const res = await call(myPromosComps, {
      method: 'GET',
      headers: { authorization: 'Bearer token-alice' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.user_id).toBe(USER_ALICE);
    expect(res.body.data.linked_venue_count).toBe(1);
    expect(res.body.data.total_comp_balance).toBe(45.5);
    const room = res.body.data.venues[0];
    expect(room.venue.name).toBe('Austin Card House');
    expect(room.comps.live_balance).toBe(45.5);
    expect(room.active_promotions).toHaveLength(1);
    expect(room.current_high_hands).toHaveLength(1);
    expect(room.leaderboards).toHaveLength(1);
    expect(room.leaderboards[0].rank).toBe(2);
    expect(room.leaderboards[0].points_earned).toBe(420);
    expect(room.recent_awards).toHaveLength(1);
    expect(room.recent_notifications).toHaveLength(1);
  });
});

describe('4. End-to-End Web Push Self-Test (/api/notifications/test-push)', () => {
  it('supports action=subscribe and action=send_test for floor/manager and reports honest failure when VAPID missing or sent=0', async () => {
    // Dealer is refused
    const dealerSub = await call(testPush, {
      method: 'POST',
      headers: await staffHeader(DEALER),
      body: {
        action: 'subscribe',
        subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/test-1', keys: { p256dh: 'abc', auth: 'def' } },
      },
    });
    expect(dealerSub.statusCode).toBe(403);

    // Non-browser push endpoint rejected
    const badEndpoint = await call(testPush, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: {
        action: 'subscribe',
        subscription: { endpoint: 'https://internal.example.test/hook', keys: { p256dh: 'abc', auth: 'def' } },
      },
    });
    expect(badEndpoint.statusCode).toBe(400);

    // Valid floor subscribe saves into commander_push_subscriptions
    const subRes = await call(testPush, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: {
        action: 'subscribe',
        subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/floor-device-1', keys: { p256dh: 'pub123', auth: 'auth123' } },
      },
    });
    expect(subRes.statusCode).toBe(200);
    expect(subRes.body.ok).toBe(true);
    expect(subRes.body.active_subscriptions).toBe(1);
    expect(harness.db.tables.commander_push_subscriptions).toHaveLength(1);
    expect(harness.db.tables.commander_push_subscriptions[0].user_id).toBe(USER_STAFF);

    // send_test delivers via sendWebPushToPlayer
    const sendOk = await call(testPush, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: { action: 'send_test' },
    });
    expect(sendOk.statusCode).toBe(200);
    expect(sendOk.body.ok).toBe(true);
    expect(sendOk.body.sent).toBe(1);
    expect(sendOk.body.webpush_configured).toBe(true);
    expect(webPushState.playerCalls).toHaveLength(1);
    expect(webPushState.playerCalls[0].playerId).toBe(USER_STAFF);

    // Honest ok: false when sent === 0
    webPushState.sentToPlayer = 0;
    const sendZero = await call(testPush, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: { action: 'send_test' },
    });
    expect(sendZero.statusCode).toBe(200);
    expect(sendZero.body.ok).toBe(false);
    expect(sendZero.body.sent).toBe(0);
    expect(sendZero.body.error).toBeTruthy();

    // Honest ok: false when VAPID unconfigured
    webPushState.configured = false;
    const sendNoVapid = await call(testPush, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { action: 'send_test' },
    });
    expect(sendNoVapid.statusCode).toBe(200);
    expect(sendNoVapid.body.ok).toBe(false);
    expect(sendNoVapid.body.webpush_configured).toBe(false);
    expect(sendNoVapid.body.error).toContain('VAPID');
  });
});

describe('5. One-Click Manager-Approved Churn Win-Back Offer (POST /api/ai/churn-winback)', () => {
  it('enforces manager/owner/admin role ONLY, validates comp bounds, and refuses cross-venue', async () => {
    for (const nonMgr of [FLOOR, DEALER]) {
      const res = await call(churnWinback, {
        method: 'POST',
        headers: await staffHeader(nonMgr),
        body: { venue_id: VENUE_A, member_id: MEMBER_LINKED, comp_amount: 25, message: 'Come Back Soon', channels: ['in_app'] },
      });
      expect(res.statusCode).toBe(403);
    }

    const tooMuch = await call(churnWinback, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { venue_id: VENUE_A, member_id: MEMBER_LINKED, comp_amount: 750, message: 'Too Much', channels: ['in_app'] },
    });
    expect(tooMuch.statusCode).toBe(400);

    const crossVenue = await call(churnWinback, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { venue_id: VENUE_A, member_id: MEMBER_OTHER_VENUE, comp_amount: 25, message: 'Wrong Room', channels: ['in_app'] },
    });
    expect(crossVenue.statusCode).toBe(403);
  });

  it('refuses banned and self-excluded members with 403 and awards zero comps', async () => {
    const bannedRes = await call(churnWinback, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { venue_id: VENUE_A, member_id: MEMBER_BANNED, comp_amount: 25, message: 'Welcome Back', channels: ['in_app'] },
    });
    expect(bannedRes.statusCode).toBe(403);

    const excludedRes = await call(churnWinback, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { venue_id: VENUE_A, member_id: MEMBER_EXCLUDED, comp_amount: 25, message: 'Welcome Back', channels: ['in_app'] },
    });
    expect(excludedRes.statusCode).toBe(403);
    expect(harness.db.tables.commander_member_comp_log).toHaveLength(0);
  });

  it('issues comp via commander_txn_award_comp, writes user_id notification, dispatches channels, and enforces same-day idempotency (409)', async () => {
    vi.stubEnv('PRELUDE_NOTIFY_TEMPLATE_ID', 'test-transactional');
    vi.stubEnv('PRELUDE_NOTIFY_MARKETING_TEMPLATE_ID', 'test-marketing');
    Object.assign(harness.db.tables.profiles.find(p => p.id === USER_ALICE), {phone:'+15125550101',phone_verified:true});
    const consent = await call(myPreferences, {method:'PUT',headers:{authorization:'Bearer token-alice'},
      body:{venue_id:VENUE_A,notification_preferences:{marketing_sms:true}}});
    expect(consent.statusCode).toBe(200);
    const first = await call(churnWinback, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: {
        venue_id: VENUE_A,
        member_id: MEMBER_LINKED,
        comp_amount: 25,
        message: 'We Added $25 In Come-Back Comps To Your Account!',
        channels: ['in_app', 'push', 'sms'],
      },
    });
    expect(first.statusCode).toBe(201);
    expect(first.body.data.comp_amount).toBe(25);
    expect(first.body.data.new_comp_balance).toBe(70.5);
    expect(first.body.data.player_id).toBe(USER_ALICE);
    expect(first.body.data.idempotency_key).toBe(
      buildWinBackIdempotencyKey(VENUE_A, MEMBER_LINKED, first.body.data.business_date)
    );
    expect(first.body.data.sent_count).toBe(3);
    expect(smsCalls).toHaveLength(1);
    expect(webPushState.playerCalls).toHaveLength(1);
    expect(webPushState.playerCalls[0].playerId).toBe(USER_ALICE);

    // Every notification written for this win-back carries resolved USER_ALICE (never MEMBER_LINKED)
    const winbackNotifs = harness.db.tables.commander_notifications.filter((n) => n.metadata?.source === 'churn_winback');
    expect(winbackNotifs).toHaveLength(3);
    expect(winbackNotifs.every((n) => n.player_id === USER_ALICE)).toBe(true);

    // Repeat same-day send is refused with 409 ALREADY_SENT_TODAY and awards NO second comp
    const second = await call(churnWinback, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: {
        venue_id: VENUE_A,
        member_id: MEMBER_LINKED,
        comp_amount: 25,
        message: 'Duplicate Same Day',
        channels: ['in_app'],
      },
    });
    expect(second.statusCode).toBe(409);
    expect(second.body.code).toBe('ALREADY_SENT_TODAY');
    expect(harness.db.tables.commander_member_comp_log).toHaveLength(1);
    expect(smsCalls).toHaveLength(1);
  });
});
