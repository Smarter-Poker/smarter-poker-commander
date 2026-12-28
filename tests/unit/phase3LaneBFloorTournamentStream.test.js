/**
 * Commander Phase-3 Lane B Unit & Integration Suite
 *
 * Covers all assigned Lane B deliverables:
 *  - P3-26 & P3-14 (& P3-03): Durable Twilio MessageSid replay dedup + 2-way conversational SMS replies + server pulse
 *  - P3-15: Automated multi-table Must-Move Chain API & collapsed-by-default Floor Map panel
 *  - P3-16: Hard multi-table Hand-for-Hand barrier engine, API & 120s TDA clock burn
 *  - P3-17: First-class Progressive Knockout (PKO) 50/50 split engine (TDA Rule 62 odd unit -> instantCashAward) + eliminate.js
 *  - P3-18: 60fps transparent OBS / vMix broadcast GFX overlay + T-15m delay-locked Commentator Booth
 *  - P3-19: Dealer push-string equity & high-action table fairness balancer
 *  - P3-27: Cryptographic Day-2 BAG1.<hmac> chip-bag tamper-seal QR (bag-and-tag.js -> resume-day.js)
 *  - P3-28 & P3-22: Rotating 5-minute TBLPRES1 table-presence token & Table-Transfer Queue API
 */
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  harness,
  call,
  staffHeader,
  staffRow,
} from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: { tier: 'read' }, write: { tier: 'write' }, auth: { tier: 'auth' } },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));

const pulseEvents = [];
vi.mock('../../src/lib/commander/venueRealtimePulse', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    emitServerVenuePulse: vi.fn(async (args) => {
      pulseEvents.push(args);
      return { ok: true, status: 202 };
    }),
  };
});

process.env.SUPABASE_SERVICE_ROLE_KEY = 'phase3-lane-b-service-role-secret-key-32b';
process.env.COMMANDER_STAFF_SESSION_SECRET = 'phase3-lane-b-staff-session-secret-32b';
process.env.COMMANDER_PIN_SESSION_SECRET = 'phase3-lane-b-pin-session-secret-key-32b';
process.env.TWILIO_AUTH_TOKEN = 'phase3-lane-b-twilio-auth-token';

const ROOT = join(__dirname, '..', '..');
const readRepoFile = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const { signDeviceCredential } = await import('../../src/lib/commander/deviceCredential.js');
const { clearCommanderStaffCacheForTests } = await import('../../src/lib/commander/auth.js');
const {
  mintDay2BagSealToken,
  verifyDay2BagSealToken,
  mintTablePresenceToken,
} = await import('../../src/lib/commander/physicalPresenceCrypto.js');
const {
  TDA_HAND_FOR_HAND_BURN_SECONDS,
  evaluateHandForHandState,
  applyTableHandCompletion,
} = await import('../../src/lib/commander/handForHandBarrier.js');
const {
  computePkoBountySplit,
  isPkoTournament,
  resolvePkoStartingBounty,
} = await import('../../src/lib/commander/pkoBountyEngine.js');
const {
  ACTION_WEIGHT_HIGH,
  ACTION_WEIGHT_STANDARD,
  ACTION_WEIGHT_TOURNAMENT_OR_DEAD,
  computeTableActionWeight,
  buildBalancedPushOrder,
} = await import('../../src/lib/commander/dealerStringEquity.js');
const {
  parseBroadcastCardCode,
  formatBroadcastCurrency,
  computeCommentatorBoothStats,
} = await import('../../src/lib/commander/broadcastStreamStats.js');

const {
  default: twilioInboundHandler,
  parseInboundSmsCommand,
  parseInboundSmsAction,
} = await import('../../pages/api/webhooks/twilio/inbound.js');
const { default: mustMoveQueueHandler } = await import('../../pages/api/floor/must-move-queue.js');
const { default: handForHandHandler } = await import('../../pages/api/tournaments/[id]/hand-for-hand.js');
const { default: eliminateHandler } = await import('../../pages/api/tournaments/[id]/eliminate.js');
const { default: bagAndTagHandler } = await import('../../pages/api/tournaments/[id]/bag-and-tag.js');
const { default: resumeDayHandler } = await import('../../pages/api/tournaments/[id]/resume-day.js');
const { default: pushStringHandler } = await import('../../pages/api/dealers/push-string.js');
const { default: presenceTokenHandler } = await import('../../pages/api/tables/[id]/presence-token.js');
const { default: tableTransferHandler } = await import('../../pages/api/waitlist/table-transfer.js');
const { default: publicStreamTableHandler } = await import('../../pages/api/public/stream-table.js');

const VENUE_A = 101;
const VENUE_B = 202;
const STAFF_MGR_A_ID = '11111111-1111-4111-8111-111111111111';
const STAFF_FLR_A_ID = '22222222-2222-4222-8222-222222222222';
const STAFF_DLR_A_ID = '33333333-3333-4333-8333-333333333333';
const STAFF_MGR_B_ID = '44444444-4444-4444-8444-444444444444';
const PLAYER_USER_1 = '55555555-5555-4555-8555-555555555555';
const PLAYER_USER_2 = '66666666-6666-4666-8666-666666666666';
const MEMBER_1_ID = '77777777-7777-4777-8777-777777777777';
const TABLE_1_UUID = 'aaaa1111-1111-4111-8111-111111111111';
const TABLE_2_UUID = 'aaaa2222-2222-4222-8222-222222222222';
const TABLE_3_UUID = 'aaaa3333-3333-4333-8333-333333333333';
const TOURN_ID = 'bbbb1111-1111-4111-8111-111111111111';
const ENTRY_1_ID = 'cccc1111-1111-4111-8111-111111111111';
const ENTRY_2_ID = 'cccc2222-2222-4222-8222-222222222222';
const ENTRY_3_ID = 'cccc3333-3333-4333-8333-333333333333';

function signTwilio(url, params) {
  const payload =
    url +
    Object.keys(params)
      .sort()
      .reduce((acc, k) => acc + k + String(params[k] ?? ''), '');
  return crypto
    .createHmac('sha1', process.env.TWILIO_AUTH_TOKEN)
    .update(Buffer.from(payload, 'utf8'))
    .digest('base64');
}

function makePlayerBearer(userId, email = 'patron@example.com') {
  const tok = `jwt-${userId}`;
  harness.db.users[tok] = {
    id: userId,
    email,
    user_metadata: { display_name: 'Alex Mercer' },
  };
  return `Bearer ${tok}`;
}

beforeEach(() => {
  pulseEvents.length = 0;
  harness.reset({
    poker_venues: [
      { id: VENUE_A, name: 'Austin Card House', slug: 'austin-card-house', city: 'Austin', state: 'TX', is_active: true, is_suppressed: false },
      { id: VENUE_B, name: 'Dallas Poker Club', slug: 'dallas-poker-club', city: 'Dallas', state: 'TX', is_active: true, is_suppressed: false },
    ],
    commander_venue_settings: [
      { venue_id: VENUE_A, club_code: 'AUSTIN', max_waitlist_size: 50, desk_customization: {} },
      { venue_id: VENUE_B, club_code: 'DALLAS', max_waitlist_size: 50, desk_customization: {} },
    ],
    commander_staff: [
      staffRow(STAFF_MGR_A_ID, VENUE_A, 'manager'),
      staffRow(STAFF_FLR_A_ID, VENUE_A, 'floor'),
      staffRow(STAFF_DLR_A_ID, VENUE_A, 'dealer'),
      staffRow(STAFF_MGR_B_ID, VENUE_B, 'manager'),
    ],
    staff_second_factor_policy: [],
    commander_members: [
      {
        id: MEMBER_1_ID,
        venue_id: VENUE_A,
        user_id: PLAYER_USER_1,
        first_name: 'Alex',
        last_name: 'Mercer',
        phone: '+15125550101',
        membership_status: 'active',
      },
    ],
    commander_self_exclusions: [],
    commander_waitlist: [],
    commander_must_move_queue: [],
    commander_table_transfer_requests: [],
    commander_tables: [
      { id: TABLE_1_UUID, venue_id: VENUE_A, table_number: 1, max_seats: 9, status: 'in_use', game_type: 'NLH', stakes: '1/3', mode: 'cash', features: {} },
      { id: TABLE_2_UUID, venue_id: VENUE_A, table_number: 2, max_seats: 9, status: 'in_use', game_type: 'PLO', stakes: '5/10', mode: 'cash', features: { bomb_pots: true, is_vip: true } },
      { id: TABLE_3_UUID, venue_id: VENUE_A, table_number: 3, max_seats: 9, status: 'in_use', game_type: 'TOURNAMENT', stakes: '', mode: 'tournament', tournament_id: TOURN_ID, features: {} },
    ],
    commander_table_seats: [],
    commander_table_displays: [],
    commander_games: [
      { id: 'game-main-1', venue_id: VENUE_A, table_id: TABLE_1_UUID, game_type: 'nlh', stakes: '1/3', status: 'running', current_players: 8, max_players: 9 },
      { id: 'game-feed-2', venue_id: VENUE_A, table_id: TABLE_2_UUID, game_type: 'nlh', stakes: '1/3', status: 'running', current_players: 7, max_players: 9 },
    ],
    commander_tournaments: [],
    commander_tournament_entries: [],
    commander_dealers: [],
    commander_dealer_rotations: [],
    commander_streams: [],
    commander_print_jobs: [],
    commander_audit_logs: [],
    commander_notifications: [],
  });
  clearCommanderStaffCacheForTests();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ─── 1. P3-26 & P3-14: Durable Twilio MessageSid Dedup & 2-Way SMS Replies ───
describe('P3-26 & P3-14: Twilio MessageSid Replay Deduplication & 2-Way Conversational SMS', () => {
  const INBOUND_PATH = '/api/commander/webhooks/twilio/inbound';
  const INBOUND_URL = `https://commander.smarter.poker${INBOUND_PATH}`;

  function installWebhookAndLookupRpcs() {
    const claims = new Map();
    const completions = [];

    harness.db.rpcHandlers.commander_claim_webhook_event = ({ p_event_key, p_provider, p_lease_seconds }) => {
      if (claims.has(p_event_key)) {
        return {
          data: { claimed: false, state: claims.get(p_event_key).status, event_key: p_event_key },
          error: null,
        };
      }
      claims.set(p_event_key, { provider: p_provider, lease: p_lease_seconds, status: 'processing' });
      return {
        data: { claimed: true, state: 'processing', event_key: p_event_key },
        error: null,
      };
    };

    harness.db.rpcHandlers.commander_complete_webhook_event = ({ p_event_key }) => {
      completions.push(p_event_key);
      if (claims.has(p_event_key)) {
        claims.get(p_event_key).status = 'done';
      }
      return { data: true, error: null };
    };

    harness.db.rpcHandlers.commander_lookup_phone_last10 = ({ p_phone_last10, p_venue_id }) => {
      const digits = String(p_phone_last10 || '').slice(-10);
      const wl = harness.db.tables.commander_waitlist.filter(
        (w) =>
          ['waiting', 'called'].includes(w.status) &&
          String(w.player_phone || '').replace(/\D/g, '').slice(-10) === digits &&
          (p_venue_id == null || Number(w.venue_id) === Number(p_venue_id))
      );
      const mem = harness.db.tables.commander_members.filter(
        (m) =>
          String(m.phone || '').replace(/\D/g, '').slice(-10) === digits &&
          (p_venue_id == null || Number(m.venue_id) === Number(p_venue_id))
      );
      return { data: { waitlist: wl, members: mem }, error: null };
    };

    return { claims, completions };
  }

  async function sendSignedSms(params) {
    return call(twilioInboundHandler, {
      method: 'POST',
      url: INBOUND_PATH,
      headers: {
        host: 'commander.smarter.poker',
        'x-forwarded-proto': 'https',
        'x-twilio-signature': signTwilio(INBOUND_URL, params),
      },
      body: params,
    });
  }

  it('deduplicates replayed Twilio MessageSid retries with empty <Response></Response> and zero double mutations', async () => {
    const { claims, completions } = installWebhookAndLookupRpcs();
    harness.db.tables.commander_waitlist.push({
      id: 'wl-dedup-1',
      venue_id: VENUE_A,
      player_name: 'Alex Mercer',
      player_phone: '+15125550101',
      game_type: 'nlh',
      stakes: '1/3',
      status: 'called',
      position: 3,
      pass_count: 0,
      created_at: new Date().toISOString(),
    });

    // First delivery pushes back 2 spots (3 -> 5)
    const first = await sendSignedSms({
      From: '+15125550101',
      Body: 'PUSH BACK',
      MessageSid: 'SM_RETRY_9001',
    });
    expect(first.statusCode).toBe(200);
    expect(String(first.rawBody ?? first.body)).toContain('Position #5');
    expect(harness.db.tables.commander_waitlist[0].position).toBe(5);
    expect(claims.has('twilio_inbound:SM_RETRY_9001')).toBe(true);
    expect(completions).toContain('twilio_inbound:SM_RETRY_9001');

    // Second delivery with identical MessageSid returns empty TwiML and does NOT push back to 7!
    const retry = await sendSignedSms({
      From: '+15125550101',
      Body: 'PUSH BACK',
      MessageSid: 'SM_RETRY_9001',
    });
    expect(retry.statusCode).toBe(200);
    expect(retry.headers['x-webhook-dedup'] || retry.headers['X-Webhook-Dedup']).toBe('duplicate');
    expect(String(retry.rawBody ?? retry.body)).toContain('<Response></Response>');
    expect(harness.db.tables.commander_waitlist[0].position).toBe(5);
    expect(harness.db.tables.commander_waitlist[0].pass_count).toBe(1);
  });

  it('handles conversational 1/HOLD (10-min seat hold), 2/LATER (+2 spot push-back), and 9/RELEASE/DROP (cancel) + emits server waitlist pulses', async () => {
    installWebhookAndLookupRpcs();
    expect(parseInboundSmsAction('1')).toEqual({ action: 'confirm' });
    expect(parseInboundSmsAction('HOLD')).toEqual({ action: 'confirm' });
    expect(parseInboundSmsAction('2')).toEqual({ action: 'pass' });
    expect(parseInboundSmsAction('PUSH BACK')).toEqual({ action: 'pass' });
    expect(parseInboundSmsAction('LATER')).toEqual({ action: 'pass' });
    expect(parseInboundSmsAction('9')).toEqual({ action: 'leave' });
    expect(parseInboundSmsAction('RELEASE')).toEqual({ action: 'leave' });
    expect(parseInboundSmsAction('DROP')).toEqual({ action: 'leave' });
    expect(parseInboundSmsCommand('2')).toEqual({ action: 'pass' });

    harness.db.tables.commander_waitlist.push({
      id: 'wl-conv-1',
      venue_id: VENUE_A,
      player_name: 'Alex Mercer',
      player_phone: '+15125550101',
      game_type: 'nlh',
      stakes: '1/3',
      status: 'called',
      position: 2,
      pass_count: 0,
      last_called_at: '2026-12-27T18:00:00.000Z',
      call_expires_at: '2026-12-27T18:05:00.000Z',
      hold_expires_at: null,
      notes: '',
      created_at: new Date().toISOString(),
    });

    // 1. Reply 'HOLD' -> sets 10-minute hold_expires_at
    const beforeHoldMs = Date.now();
    const holdRes = await sendSignedSms({
      From: '+15125550101',
      Body: 'HOLD',
      MessageSid: 'SM_CONV_1',
    });
    expect(holdRes.statusCode).toBe(200);
    expect(String(holdRes.rawBody ?? holdRes.body)).toContain('10 Minutes');
    const rowAfterHold = harness.db.tables.commander_waitlist[0];
    expect(rowAfterHold.notes).toContain('[SMS CONFIRMED]');
    const holdDeltaMin = (Date.parse(rowAfterHold.hold_expires_at) - beforeHoldMs) / 60_000;
    expect(holdDeltaMin).toBeGreaterThan(9.5);
    expect(holdDeltaMin).toBeLessThanOrEqual(10.5);

    // 2. Reply 'LATER' -> pushes back 2 spots (position 2 -> 4), resets status to 'waiting', clears call timestamps
    const laterRes = await sendSignedSms({
      From: '+15125550101',
      Body: 'LATER',
      MessageSid: 'SM_CONV_2',
    });
    expect(laterRes.statusCode).toBe(200);
    expect(String(laterRes.rawBody ?? laterRes.body)).toContain('Position #4');
    const rowAfterPass = harness.db.tables.commander_waitlist[0];
    expect(rowAfterPass.position).toBe(4);
    expect(rowAfterPass.status).toBe('waiting');
    expect(rowAfterPass.last_called_at).toBeNull();

    // 3. Reply '9' -> releases waitlist spot
    const dropRes = await sendSignedSms({
      From: '+15125550101',
      Body: '9',
      MessageSid: 'SM_CONV_3',
    });
    expect(dropRes.statusCode).toBe(200);
    expect(String(dropRes.rawBody ?? dropRes.body)).toContain('Removed From The 1/3 NLH Waitlist');
    expect(harness.db.tables.commander_waitlist[0].status).toBe('removed');
    expect(pulseEvents.filter((p) => p.entity === 'waitlist').length).toBeGreaterThanOrEqual(3);
  });
});

// ─── 2. P3-15: Automated Multi-Table Must-Move Chain ─────────────────────────
describe('P3-15: Automated Multi-Table Must-Move Chain & Collapsed Floor Panel', () => {
  it('enqueues monotonic must_move_order, enforces strict FIFO main-game move order, supports exempt/complete_move, and keeps floor.js collapsed by default', async () => {
    const floorHdr = await staffHeader(harness.db.tables.commander_staff[1]);
    const otherVenueHdr = await staffHeader(harness.db.tables.commander_staff[3]);

    // Cross-venue staff blocked
    const crossRes = await call(mustMoveQueueHandler, {
      method: 'GET',
      headers: otherVenueHdr,
      query: { venue_id: String(VENUE_A) },
    });
    expect(crossRes.statusCode).toBe(403);

    // Enqueue 2 feeder players onto the must-move chain
    const postRes = await call(mustMoveQueueHandler, {
      method: 'POST',
      headers: floorHdr,
      body: {
        venue_id: VENUE_A,
        game_type: 'NLH',
        stakes: '1/3',
        feeder_table_id: TABLE_2_UUID,
        main_table_id: TABLE_1_UUID,
        players: [
          { player_name: 'First Mover', feeder_seat_number: 2 },
          { player_name: 'Second Mover', feeder_seat_number: 6 },
        ],
      },
    });
    expect(postRes.statusCode).toBe(201);
    expect(postRes.body.data.inserted).toHaveLength(2);
    expect(postRes.body.data.inserted.map((r) => r.must_move_order)).toEqual([1, 2]);

    const [firstEntry, secondEntry] = postRes.body.data.inserted;

    // GET returns active queue strictly ordered by must_move_order ASC
    const getRes = await call(mustMoveQueueHandler, {
      method: 'GET',
      headers: floorHdr,
      query: { venue_id: String(VENUE_A) },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.queue.map((r) => r.player_name)).toEqual(['First Mover', 'Second Mover']);

    // Attempting to complete_move on #2 before #1 is rejected 409 MUST_MOVE_ORDER_VIOLATION
    const outOfOrder = await call(mustMoveQueueHandler, {
      method: 'PATCH',
      headers: floorHdr,
      body: {
        venue_id: VENUE_A,
        id: secondEntry.id,
        action: 'complete_move',
      },
    });
    expect(outOfOrder.statusCode).toBe(409);
    expect(outOfOrder.body.error.code).toBe('MUST_MOVE_ORDER_VIOLATION');

    // Call next (#1) -> Complete move (#1) into Main Table Seat 5
    const callNextRes = await call(mustMoveQueueHandler, {
      method: 'PATCH',
      headers: floorHdr,
      body: { venue_id: VENUE_A, action: 'call_next' },
    });
    expect(callNextRes.statusCode).toBe(200);
    expect(callNextRes.body.data.entry.status).toBe('called');

    const completeRes = await call(mustMoveQueueHandler, {
      method: 'PATCH',
      headers: floorHdr,
      body: {
        venue_id: VENUE_A,
        id: firstEntry.id,
        action: 'complete_move',
        target_seat_number: 5,
      },
    });
    expect(completeRes.statusCode).toBe(200);
    expect(completeRes.body.data.entry.status).toBe('completed');
    expect(completeRes.body.data.target_seat).toMatchObject({
      venue_id: VENUE_A,
      table_number: 1,
      seat_number: 5,
      player_name: 'First Mover',
      status: 'occupied',
    });

    // Verify floor.js mounts MustMoveChainPanel strictly behind collapsed useState(false) + "Open Must-Move Chain"
    const floorSrc = readRepoFile('pages/commander/floor.js');
    expect(floorSrc).toContain('const [mustMoveOpen, setMustMoveOpen] = useState(false);');
    expect(floorSrc).toContain('Open Must-Move Chain');
    expect(floorSrc).toContain('{venueId && !editMode && mustMoveOpen && (');
  });
});

// ─── 3. P3-16: Hard Multi-Table Hand-for-Hand Barrier ────────────────────────
describe('P3-16: Hard Multi-Table Hand-for-Hand Barrier & 120s TDA Clock Burn', () => {
  it('locks tables until all active seated tables complete the round, then advances round + 1 and burns 120s from tournament clock', async () => {
    expect(TDA_HAND_FOR_HAND_BURN_SECONDS).toBe(120);

    // Pure barrier unit check
    const mid = applyTableHandCompletion({
      handForHandActive: true,
      handForHandRound: 1,
      completedTables: [1],
      activeTables: [1, 2, 3],
      reportingTableNumber: 2,
      levelTimeRemaining: 900,
    });
    expect(mid.roundAdvanced).toBe(false);
    expect(mid.state.waiting_on_tables).toEqual([3]);

    // Seed live tournament with 3 seated tables (Tables 1, 2, 3) and 600s on level clock
    harness.db.tables.commander_tournaments.push({
      id: TOURN_ID,
      venue_id: VENUE_A,
      name: '$500 Main Event',
      status: 'running',
      level_time_remaining: 600,
      hand_for_hand_active: false,
      hand_for_hand_round: 0,
      hand_for_hand_completed_tables: [],
      settings: {
        clock_state: {
          isRunning: true,
          remainingSeconds: 600,
          levelStartedAt: '2026-12-27T18:30:00.000Z',
        },
      },
    });
    harness.db.tables.commander_tournament_entries.push(
      { id: ENTRY_1_ID, tournament_id: TOURN_ID, player_name: 'P1', status: 'seated', table_number: 1, seat_number: 1 },
      { id: ENTRY_2_ID, tournament_id: TOURN_ID, player_name: 'P2', status: 'seated', table_number: 2, seat_number: 1 },
      { id: ENTRY_3_ID, tournament_id: TOURN_ID, player_name: 'P3', status: 'active', table_number: 3, seat_number: 1 }
    );

    const dealerHdr = await staffHeader(harness.db.tables.commander_staff[2]);
    const managerHdr = await staffHeader(harness.db.tables.commander_staff[0]);

    // Dealer cannot activate Hand-for-Hand (403)
    const deniedActivate = await call(handForHandHandler, {
      method: 'POST',
      headers: dealerHdr,
      query: { id: TOURN_ID },
      body: { action: 'activate' },
    });
    expect(deniedActivate.statusCode).toBe(403);

    // TD activates Hand-for-Hand -> Round 1
    const activated = await call(handForHandHandler, {
      method: 'POST',
      headers: managerHdr,
      query: { id: TOURN_ID },
      body: { action: 'activate' },
    });
    expect(activated.statusCode).toBe(200);
    expect(activated.body.data).toMatchObject({
      hand_for_hand_active: true,
      hand_for_hand_round: 1,
      active_tables: [1, 2, 3],
      waiting_on_tables: [1, 2, 3],
    });

    // Paired Tablet for Table 1 reports Table 1 complete, and is refused if trying to report Table 2
    harness.db.tables.commander_table_displays.push({
      id: 'disp-t1',
      venue_id: VENUE_A,
      device_id: 'tablet-table-1',
      table_number: 1,
      is_active: true,
    });
    const tablet1Cred = signDeviceCredential({
      device_id: 'tablet-table-1',
      venue_id: VENUE_A,
      kind: 'tablet',
      table_number: 1,
    });

    const wrongTableAttempt = await call(handForHandHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tablet1Cred },
      query: { id: TOURN_ID },
      body: { action: 'table_hand_complete', table_number: 2 },
    });
    expect(wrongTableAttempt.statusCode).toBe(403);

    const t1Done = await call(handForHandHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tablet1Cred },
      query: { id: TOURN_ID },
      body: { action: 'table_hand_complete', table_number: 1 },
    });
    expect(t1Done.statusCode).toBe(200);
    expect(t1Done.body.data.round_advanced).toBe(false);
    expect(t1Done.body.data.waiting_on_tables).toEqual([2, 3]);

    // Table 2 finishes via dealer staff -> still waiting on Table 3
    const t2Done = await call(handForHandHandler, {
      method: 'POST',
      headers: dealerHdr,
      query: { id: TOURN_ID },
      body: { action: 'table_hand_complete', table_number: 2 },
    });
    expect(t2Done.statusCode).toBe(200);
    expect(t2Done.body.data.round_advanced).toBe(false);
    expect(t2Done.body.data.waiting_on_tables).toEqual([3]);

    // Final Table 3 finishes -> round advances 1 -> 2, completed_tables resets to [], 120s burned (600 -> 480)
    const t3Done = await call(handForHandHandler, {
      method: 'POST',
      headers: managerHdr,
      query: { id: TOURN_ID },
      body: { action: 'table_hand_complete', table_number: 3 },
    });
    expect(t3Done.statusCode).toBe(200);
    expect(t3Done.body.data).toMatchObject({
      round_advanced: true,
      burned_seconds: 120,
      clock_seconds_remaining: 480,
      hand_for_hand_round: 2,
      completed_tables: [],
      waiting_on_tables: [1, 2, 3],
    });
    expect(harness.db.tables.commander_tournaments[0].level_time_remaining).toBe(480);
  });
});

// ─── 4. P3-17: First-Class Progressive Knockout (PKO) Split Engine ───────────
describe('P3-17: First-Class Progressive Knockout (PKO) Split Engine & eliminate.js Integration', () => {
  it('enforces exact conservation invariant and awards odd indivisible unit to instantCashAward per TDA Rule 62', () => {
    for (const [head, unit, expCash, expHead] of [
      [100, 1, 50, 50],
      [101, 1, 51, 50],
      [75, 25, 50, 25],
      [125, 25, 75, 50],
      [105, 5, 55, 50],
      [250, 25, 125, 125],
      [1, 1, 1, 0],
    ]) {
      const split = computePkoBountySplit({
        eliminatedHeadBounty: head,
        startingBounty: 100,
        minChipUnit: unit,
      });
      expect(split.instantCashAward).toBe(expCash);
      expect(split.addedToEliminatorHead).toBe(expHead);
      expect(split.instantCashAward + split.addedToEliminatorHead).toBe(split.eliminatedHeadBounty);
    }

    expect(isPkoTournament({ is_pko: true, tournament_type: 'freezeout' })).toBe(true);
    expect(isPkoTournament({ settings: { is_pko: true }, tournament_type: 'bounty' })).toBe(true);
    expect(resolvePkoStartingBounty({ is_pko: true, pko_starting_bounty: 150, buyin_amount: 400 })).toBe(150);
  });

  it('wires PKO 50/50 split into POST /api/tournaments/[id]/eliminate updating eliminator head & instant cash award', async () => {
    harness.db.tables.commander_tournaments.push({
      id: TOURN_ID,
      venue_id: VENUE_A,
      name: '$300 PKO Bounty Championship',
      tournament_type: 'freezeout',
      is_pko: true,
      pko_starting_bounty: 100,
      buyin_amount: 300,
      buyin_fee: 40,
      starting_chips: 25000,
      status: 'running',
      paying_places: 1,
      payout_structure: [{ position: 1, percentage: 100 }],
      settings: { pko: { min_chip_unit: 25 } },
    });

    harness.db.tables.commander_tournament_entries.push(
      {
        id: ENTRY_1_ID,
        tournament_id: TOURN_ID,
        player_name: 'Eliminator Ace',
        status: 'seated',
        table_number: 1,
        seat_number: 2,
        current_chips: 45000,
        bounties_collected: 1,
        bounty_value: 150,
        bounty_winnings: 50,
        metadata: { pko_head_bounty: 150, pko_instant_awarded: 50, bounties_won: 1 },
      },
      {
        id: ENTRY_2_ID,
        tournament_id: TOURN_ID,
        player_name: 'Busted Victim',
        status: 'seated',
        table_number: 1,
        seat_number: 4,
        current_chips: 12000,
        bounties_collected: 0,
        bounty_value: 125, // 5 x $25 chips -> odd $25 chip goes to instantCashAward ($75 cash / $50 head)!
        bounty_winnings: 0,
        metadata: { pko_head_bounty: 125 },
      },
      {
        id: ENTRY_3_ID,
        tournament_id: TOURN_ID,
        player_name: 'Survivor Three',
        status: 'seated',
        table_number: 1,
        seat_number: 7,
        current_chips: 18000,
        bounties_collected: 0,
        bounty_value: 100,
        bounty_winnings: 0,
        metadata: {},
      }
    );

    harness.db.rpcHandlers.commander_claim_finish_position = ({ p_entry_id, p_eliminated_by }) => {
      const target = harness.db.tables.commander_tournament_entries.find((e) => e.id === p_entry_id);
      target.status = 'eliminated';
      target.finish_position = 3;
      target.eliminated_by = p_eliminated_by;
      target.table_number = null;
      target.seat_number = null;
      return { data: [{ finish_position: 3, remaining_after: 2, entry: target }], error: null };
    };
    harness.db.rpcHandlers.fn_commander_record_tournament_payouts = () => ({
      data: { ok: true, updated: 1 },
      error: null,
    });

    const mgrHdr = await staffHeader(harness.db.tables.commander_staff[0]);
    const res = await call(eliminateHandler, {
      method: 'POST',
      headers: mgrHdr,
      query: { id: TOURN_ID },
      body: {
        entry_id: ENTRY_2_ID,
        eliminated_by_entry_id: ENTRY_1_ID,
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.pko_split).toMatchObject({
      eliminatedHeadBounty: 125,
      instantCashAward: 75,
      addedToEliminatorHead: 50,
      oddUnitAwarded: true,
      eliminator_entry_id: ENTRY_1_ID,
      eliminator_new_head_bounty: 200,
      eliminator_instant_awarded_total: 125,
      eliminator_bounties_won: 2,
    });

    const updatedKiller = harness.db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_1_ID);
    expect(updatedKiller.bounty_value).toBe(200);
    expect(updatedKiller.bounty_winnings).toBe(125);
    expect(updatedKiller.bounties_collected).toBe(2);
    expect(updatedKiller.metadata.pko_head_bounty).toBe(200);
    expect(updatedKiller.metadata.pko_instant_awarded).toBe(125);
  });
});

// ─── 5. P3-18: 60fps Transparent OBS GFX & T-15m Commentator Booth ───────────
describe('P3-18: 60fps Transparent OBS Broadcast GFX & Delay-Locked Commentator Booth', () => {
  it('enforces delay-locked /api/commander/public/stream-table polling, noindex, GPU compositing, and released-only VPIP stats', async () => {
    const obsSrc = readRepoFile('pages/commander/streaming/[tableId]/obs-gfx.js');
    const boothSrc = readRepoFile('pages/commander/streaming/[tableId]/commentator.js');

    // Both standalone pages enforce noindex and ONLY poll /api/commander/public/stream-table
    for (const src of [obsSrc, boothSrc]) {
      expect(src).toContain('noindex, nofollow');
      expect(src).toContain('/api/commander/public/stream-table');
      expect(src).not.toContain("from('commander_rfid_hands')");
      expect(src).not.toContain('/api/commander/hands');
    }

    // OBS GFX enforces transparent 1920x1080 60fps GPU compositing + PKO badges
    expect(obsSrc).toContain('width: 1920px');
    expect(obsSrc).toContain('height: 1080px');
    expect(obsSrc).toContain('background: transparent');
    expect(obsSrc).toContain('translate3d(');
    expect(obsSrc).toContain('will-change: transform, opacity');
    expect(obsSrc).toContain('obs-gfx-pko-badge');

    // Commentator Booth enforces explicit Delay-Locked indicator & accurate VPIP/stack deltas
    expect(boothSrc).toContain('Delay-Locked To Broadcast Buffer');

    expect(parseBroadcastCardCode('Ah')).toEqual({ rank: 'A', suit: 'H', isRed: true });
    expect(parseBroadcastCardCode('Ts')).toEqual({ rank: '10', suit: 'S', isRed: false });
    expect(formatBroadcastCurrency(12500)).toBe('$12.5K');

    const stats = computeCommentatorBoothStats([
      {
        hand_number: 10,
        hole_cards: [
          { seat_number: 1, player_name: 'Alex M.', stack: 10000, action: 'raise', pko_bounty: 250 },
          { seat_number: 2, player_name: 'Jordan T.', stack: 8000, action: 'fold' },
        ],
      },
      {
        hand_number: 11,
        hole_cards: [
          { seat_number: 1, player_name: 'Alex M.', stack: 13200, action: 'call', pko_bounty: 250 },
          { seat_number: 2, player_name: 'Jordan T.', stack: 4800, action: 'bet' },
        ],
      },
    ]);
    expect(stats).toEqual([
      expect.objectContaining({
        seat_number: 1,
        player_name: 'Alex M.',
        hands_dealt: 2,
        vpip_pct: 100,
        stack_delta: 3200,
        pko_bounty: 250,
      }),
      expect.objectContaining({
        seat_number: 2,
        player_name: 'Jordan T.',
        hands_dealt: 2,
        vpip_pct: 50,
        stack_delta: -3200,
      }),
    ]);

    // public/stream-table supports table_id UUID directly
    harness.db.tables.commander_streams.push({
      id: 'stream-1',
      venue_id: VENUE_A,
      table_id: TABLE_1_UUID,
      status: 'live',
      delay_minutes: 15,
      overlay_config: { showPotSize: true, showHoleCards: true },
    });
    harness.db.rpcHandlers.commander_read_released_stream_hands = () => ({
      data: [{ hand_number: 42, pot_amount: 1850, board_cards: ['As', 'Kd', '7h'], hole_cards: [] }],
      error: null,
    });

    const streamRes = await call(publicStreamTableHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A), table_id: TABLE_1_UUID },
    });
    expect(streamRes.statusCode).toBe(200);
    expect(streamRes.body.data.released_rfid_hands[0].hand_number).toBe(42);
  });
});

// ─── 6. P3-19: Dealer Push-String Equity & High-Action Fairness Balancer ─────
describe('P3-19: Dealer Push-String Equity & High-Action Table Fairness Balancer', () => {
  it('weights VIP/PLO/Bomb-Pot tables at 1.5, standard NLH at 1.0, tournament/dead at 0.75, and balances push-string recommendations', async () => {
    expect(computeTableActionWeight({ game_type: 'PLO', stakes: '5/10', features: { bomb_pots: true } })).toBe(ACTION_WEIGHT_HIGH);
    expect(computeTableActionWeight({ game_type: 'NLH', stakes: '1/3', mode: 'cash' })).toBe(ACTION_WEIGHT_STANDARD);
    expect(computeTableActionWeight({ game_type: 'NLH', mode: 'tournament', tournament_id: TOURN_ID })).toBe(ACTION_WEIGHT_TOURNAMENT_OR_DEAD);

    const dealers = [
      { id: 'd-heavy', venue_id: VENUE_A, name: 'Heavy Down Dealer', is_active: true, current_status: 'available' },
      { id: 'd-light', venue_id: VENUE_A, name: 'Under-Weighted Dealer', is_active: true, current_status: 'available' },
      { id: 'd-mid', venue_id: VENUE_A, name: 'Mid Equity Dealer', is_active: true, current_status: 'available' },
    ];
    const history = [
      { dealer_id: 'd-heavy', table_id: TABLE_2_UUID, table_number: 2 },
      { dealer_id: 'd-heavy', table_id: TABLE_2_UUID, table_number: 2 }, // 3.0 score
      { dealer_id: 'd-mid', table_id: TABLE_1_UUID, table_number: 1 },   // 1.0 score
      { dealer_id: 'd-light', table_id: TABLE_3_UUID, table_number: 3 }, // 0.75 score
    ];
    const activeTables = harness.db.tables.commander_tables;

    const balanced = buildBalancedPushOrder(dealers, history, activeTables);
    expect(balanced.recommendedIncomingDealer.id).toBe('d-light');
    // Highest-weight table (Table 2 VIP 5/10 PLO = 1.5) gets lowest-equity dealer (d-light = 0.75)
    const vipSlot = balanced.recommendedSlots.find((s) => s.table_number === 2);
    expect(vipSlot.action_weight).toBe(1.5);
    expect(vipSlot.recommended_dealer_id).toBe('d-light');
    // Projected equity variance after balanced push is tighter than before!
    expect(balanced.equitySummary.projectedAfterPush.variance).toBeLessThan(
      balanced.equitySummary.before.variance
    );

    // Wire test through GET & POST /api/dealers/push-string
    harness.db.tables.commander_dealers.push(...dealers);
    harness.db.tables.commander_dealer_rotations.push(
      ...history.map((h, i) => ({
        id: `rot-hist-${i}`,
        venue_id: VENUE_A,
        dealer_id: h.dealer_id,
        table_id: h.table_id,
        table_number: h.table_number,
        started_at: '2026-12-27T16:00:00.000Z',
        ended_at: '2026-12-27T16:30:00.000Z',
      }))
    );

    const mgrHdr = await staffHeader(harness.db.tables.commander_staff[0]);
    const getRes = await call(pushStringHandler, {
      method: 'GET',
      headers: mgrHdr,
      query: { venue_id: String(VENUE_A) },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.equity_balance.recommendedIncomingDealer.id).toBe('d-light');

    const postPreview = await call(pushStringHandler, {
      method: 'POST',
      headers: mgrHdr,
      body: { venue_id: VENUE_A, action: 'balance_equity' },
    });
    expect(postPreview.statusCode).toBe(200);
    expect(postPreview.body.data.recommended_incoming_dealer.id).toBe('d-light');
  });
});

// ─── 7. P3-27: Cryptographic Day-2 BAG1.<hmac> Chip-Bag Tamper-Seal QR ───────
describe('P3-27: Cryptographic Day-2 BAG1.<hmac> Chip-Bag Tamper-Seal QR (bag-and-tag -> resume-day)', () => {
  it('mints deterministic BAG1 HMAC tokens on bag-and-tag, rejects tampered bags with 409 BAG_SEAL_TAMPER_DETECTED, and stamps unbag_verified_at on valid resume-day', async () => {
    harness.db.tables.commander_tournaments.push({
      id: TOURN_ID,
      venue_id: VENUE_A,
      name: '$1,100 Multi-Day Championship',
      tournament_type: 'freezeout',
      status: 'running',
      is_multi_day: true,
      total_days: 2,
      current_day: 1,
      starting_chips: 30000,
      day_end_chip_counts: {},
      settings: {},
    });
    harness.db.tables.commander_tournament_entries.push(
      {
        id: ENTRY_1_ID,
        tournament_id: TOURN_ID,
        player_name: 'Day1 Leader',
        status: 'seated',
        table_number: 3,
        seat_number: 1,
        current_chips: 145000,
        metadata: {},
      },
      {
        id: ENTRY_2_ID,
        tournament_id: TOURN_ID,
        player_name: 'Day1 Second',
        status: 'active',
        table_number: 3,
        seat_number: 4,
        current_chips: 88000,
        metadata: {},
      }
    );
    harness.db.rpcHandlers.commander_clock_write = () => ({ data: true, error: null });

    const mgrHdr = await staffHeader(harness.db.tables.commander_staff[0]);

    // 1. Bag-and-Tag Day 1
    const bagRes = await call(bagAndTagHandler, {
      method: 'POST',
      headers: mgrHdr,
      query: { id: TOURN_ID },
      body: { action: 'close_day' },
    });
    expect(bagRes.statusCode).toBe(200);
    expect(bagRes.body.data.players_bagged).toBe(2);

    const baggedLeader = bagRes.body.data.bagged.find((b) => b.entry_id === ENTRY_1_ID);
    const baggedSecond = bagRes.body.data.bagged.find((b) => b.entry_id === ENTRY_2_ID);
    expect(baggedLeader.bag_serial_number).toBe(`BAG-D1-${ENTRY_1_ID.slice(0, 8).toUpperCase()}`);
    expect(baggedLeader.bag_seal_qr_token).toMatch(/^BAG1\./);

    const verifyCheck = verifyDay2BagSealToken(baggedLeader.bag_seal_qr_token, {
      tournamentId: TOURN_ID,
      expectedEntryId: ENTRY_1_ID,
      expectedChips: 145000,
      secret: process.env.COMMANDER_PIN_SESSION_SECRET,
    });
    expect(verifyCheck.valid).toBe(true);

    // Entry DB row & print job carry bag_serial_number + bag_seal_hmac / bag_seal_qr_token
    const dbLeader = harness.db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_1_ID);
    expect(dbLeader.bag_serial_number).toBe(baggedLeader.bag_serial_number);
    expect(dbLeader.bag_seal_hmac).toBe(verifyCheck.hmac);
    expect(harness.db.tables.commander_print_jobs[0].payload?.receipts?.[0]?.bag_seal_qr_token ||
      JSON.stringify(harness.db.tables.commander_print_jobs[0])).toContain('BAG1.');

    // Reassign Table 3 for Day 2
    harness.db.tables.commander_tables[2].tournament_id = TOURN_ID;
    harness.db.tables.commander_tables[2].status = 'in_use';

    // 2. Tampered chip count in BAG1 token -> 409 BAG_SEAL_TAMPER_DETECTED before seating anyone!
    const forgedToken = baggedLeader.bag_seal_qr_token.replace('.145000.', '.245000.');
    const tamperRes = await call(resumeDayHandler, {
      method: 'POST',
      headers: mgrHdr,
      query: { id: TOURN_ID },
      body: {
        bag_seal_tokens: {
          [ENTRY_1_ID]: forgedToken,
        },
      },
    });
    expect(tamperRes.statusCode).toBe(409);
    expect(tamperRes.body.error.code).toBe('BAG_SEAL_TAMPER_DETECTED');
    expect(tamperRes.body.error.message).toBe('Chip Bag Seal Verification Failed');
    // Nobody was seated!
    expect(harness.db.tables.commander_tournament_entries.every((e) => e.status === 'bagged')).toBe(true);

    // 3. Valid BAG1 tokens -> Day 2 seats field and stamps unbag_verified_at & unbag_verified_by!
    const resumeRes = await call(resumeDayHandler, {
      method: 'POST',
      headers: mgrHdr,
      query: { id: TOURN_ID },
      body: {
        bag_seal_tokens: {
          [ENTRY_1_ID]: baggedLeader.bag_seal_qr_token,
          [ENTRY_2_ID]: baggedSecond.bag_seal_qr_token,
        },
      },
    });
    expect(resumeRes.statusCode).toBe(200);
    expect(resumeRes.body.data.players_returned).toBe(2);

    const resumedLeader = harness.db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_1_ID);
    expect(resumedLeader.status).toBe('seated');
    expect(resumedLeader.unbag_verified_at).toBeTruthy();
    expect(resumedLeader.unbag_verified_by).toBe(STAFF_MGR_A_ID);
  });
});

// ─── 8. P3-28 & P3-22: Rotating 5-Minute TBLPRES1 & Table-Transfer Queue API ─
describe('P3-28 & P3-22: Rotating 5-Minute TBLPRES1 Presence Token & Table-Transfer Queue API', () => {
  it('mints rotating TBLPRES1 tokens for staff/tablets, rejects off-premise player transfer requests (403 TABLE_PRESENCE_REQUIRED), and manages queue lifecycle', async () => {
    const floorHdr = await staffHeader(harness.db.tables.commander_staff[1]);

    // 1. Mint TBLPRES1 token for Table 1 via staff session
    const mintRes = await call(presenceTokenHandler, {
      method: 'GET',
      headers: floorHdr,
      query: { id: TABLE_1_UUID },
    });
    expect(mintRes.statusCode).toBe(200);
    expect(mintRes.body.data.token).toMatch(/^TBLPRES1\.101\.1\./);
    expect(mintRes.body.data.qr_url).toContain('presence_token=TBLPRES1.');

    const liveTable1Token = mintRes.body.data.token;

    // 2. Player without presence_token (or with expired/wrong-table token) is refused 403 TABLE_PRESENCE_REQUIRED
    const player1Auth = makePlayerBearer(PLAYER_USER_1);

    const missingTokenRes = await call(tableTransferHandler, {
      method: 'POST',
      headers: { authorization: player1Auth },
      body: {
        venue_id: VENUE_A,
        from_table_number: 1,
        from_seat_number: 3,
        target_game_type: 'PLO',
        target_stakes: '2/5',
      },
    });
    expect(missingTokenRes.statusCode).toBe(403);
    expect(missingTokenRes.body.error.code).toBe('TABLE_PRESENCE_REQUIRED');

    // Wrong table (token for Table 1 submitted claiming from_table_number: 2) -> 403 TABLE_PRESENCE_REQUIRED
    const wrongTableTokenRes = await call(tableTransferHandler, {
      method: 'POST',
      headers: { authorization: player1Auth },
      body: {
        venue_id: VENUE_A,
        from_table_number: 2,
        from_seat_number: 3,
        target_game_type: 'PLO',
        target_stakes: '2/5',
        presence_token: liveTable1Token,
      },
    });
    expect(wrongTableTokenRes.statusCode).toBe(403);
    expect(wrongTableTokenRes.body.error.code).toBe('TABLE_PRESENCE_REQUIRED');

    // Expired token (minted 25 minutes ago) -> 403 TABLE_PRESENCE_REQUIRED
    const expiredToken = mintTablePresenceToken({
      venueId: VENUE_A,
      tableNumber: 1,
      secret: process.env.COMMANDER_PIN_SESSION_SECRET,
      nowMs: Date.now() - 25 * 60_000,
    }).token;
    const expiredRes = await call(tableTransferHandler, {
      method: 'POST',
      headers: { authorization: player1Auth },
      body: {
        venue_id: VENUE_A,
        from_table_number: 1,
        from_seat_number: 3,
        target_game_type: 'PLO',
        target_stakes: '2/5',
        presence_token: expiredToken,
      },
    });
    expect(expiredRes.statusCode).toBe(403);

    // 3. Staff enqueues Patron A (#1), then Player 1 enqueues with live TBLPRES1 token (#2)
    const staffPost = await call(tableTransferHandler, {
      method: 'POST',
      headers: floorHdr,
      body: {
        venue_id: VENUE_A,
        player_name: 'Earlier Patron',
        from_table_number: 2,
        from_seat_number: 8,
        target_game_type: 'PLO',
        target_stakes: '2/5',
      },
    });
    expect(staffPost.statusCode).toBe(201);
    expect(staffPost.body.data.queue_order).toBe(1);

    const playerPost = await call(tableTransferHandler, {
      method: 'POST',
      headers: { authorization: player1Auth },
      body: {
        venue_id: VENUE_A,
        from_table_number: 1,
        from_seat_number: 3,
        target_game_type: 'PLO',
        target_stakes: '2/5',
        presence_token: liveTable1Token,
        notes: 'Ready With Rack',
      },
    });
    expect(playerPost.statusCode).toBe(201);
    expect(playerPost.body.data.queue_order).toBe(2);
    expect(playerPost.body.data.request.presence_verified).toBe(true);

    // 4. Player GET sees own request + anonymized queue rank (no other patron's name!)
    const playerGet = await call(tableTransferHandler, {
      method: 'GET',
      headers: { authorization: player1Auth },
      query: { venue_id: String(VENUE_A) },
    });
    expect(playerGet.statusCode).toBe(200);
    expect(playerGet.body.data.my_requests).toHaveLength(1);
    expect(playerGet.body.data.my_requests[0].queue_rank).toBe(2);
    expect(JSON.stringify(playerGet.body.data.queue_summary)).not.toContain('Earlier Patron');

    // 5. Staff GET sees full ordered queue; Staff PATCH updates status & stamps handled_by_staff_id
    const staffGet = await call(tableTransferHandler, {
      method: 'GET',
      headers: floorHdr,
      query: { venue_id: String(VENUE_A) },
    });
    expect(staffGet.statusCode).toBe(200);
    expect(staffGet.body.data.requests.map((r) => r.queue_order)).toEqual([1, 2]);

    const patchRes = await call(tableTransferHandler, {
      method: 'PATCH',
      headers: floorHdr,
      body: {
        id: playerPost.body.data.request.id,
        status: 'completed',
        target_table_number: 2,
      },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.body.data.request).toMatchObject({
      status: 'completed',
      handled_by_staff_id: STAFF_FLR_A_ID,
      target_table_number: 2,
    });
  });
});

// ─── 9. Lane B Design, Palette & Security Law Audit ──────────────────────────
describe('Lane B Design, Palette & Security Invariants', () => {
  const NEW_FILES = [
    'src/lib/commander/handForHandBarrier.js',
    'src/lib/commander/pkoBountyEngine.js',
    'src/lib/commander/dealerStringEquity.js',
    'src/lib/commander/broadcastStreamStats.js',
    'pages/api/floor/must-move-queue.js',
    'pages/api/tournaments/[id]/hand-for-hand.js',
    'pages/api/tables/[id]/presence-token.js',
    'pages/api/waitlist/table-transfer.js',
    'src/components/commander/floor/MustMoveChainPanel.jsx',
    'src/components/commander/td/HandForHandBarrierCard.jsx',
    'pages/commander/streaming/[tableId]/obs-gfx.js',
    'pages/commander/streaming/[tableId]/commentator.js',
  ];

  it('enforces zero emojis, zero em/en-dashes in UI strings, zero prohibited hex hues, and Cache-Control private no-store on all new API routes', () => {
    const EMOJI_RE = /\p{Extended_Pictographic}/u;
    const BANNED_HEX_RE = /#(22D3EE|86DAFF|38BDF8|F59E0B|EAB308)\b/i;

    for (const rel of NEW_FILES) {
      const src = readRepoFile(rel);
      expect(EMOJI_RE.test(src), `${rel} contains an emoji`).toBe(false);
      expect(BANNED_HEX_RE.test(src), `${rel} contains prohibited cyan/amber hex`).toBe(false);
      expect(/[—–]/.test(src), `${rel} contains em/en-dash`).toBe(false);

      if (rel.startsWith('pages/api/')) {
        expect(src, `${rel} missing private no-store`).toContain(
          "res.setHeader('Cache-Control', 'private, no-store')"
        );
        expect(src, `${rel} missing applyRateLimit`).toContain('applyRateLimit');
        expect(src, `${rel} missing reportApiError`).toContain('reportApiError');
      }
    }
  });
});
