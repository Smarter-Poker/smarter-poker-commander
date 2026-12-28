/**
 * Prelaunch Lane E Security Seal-Up Law & Integration Test Suite
 *
 * Covers every requirement in Lane E:
 *  - H-25: Waitlist anti-ghosting (no static SMARTER-CHECKIN-<venueId> fallback, rotating HMAC QR,
 *          GPS geofence + checkPlayerSelfExclusion on waitlist/arrive & waitlist/checkin)
 *  - H-26: Public chip-stack, billing clock, runner_requests, amount_usd & staff note scrubbing
 *          on dealer/tablet-data & player/table-concierge
 *  - H-27: RFID hand authorization strictly against hand.player_seat_map (never live seat_number
 *          hours later) + unshown/mucked/folded opponent hole-card scrubbing on hands/[handId]
 *          and hands/[handId]/analyze AI prompt payload
 *  - H-28: dealer/device-token rotate_table_qr PIN-manager null-safe actor, post-revocation
 *          mint timestamp, and commander_table_displays nonce persistence producing a 100%
 *          redeemable pairing QR code
 *  - H-29: checkPlayerSelfExclusion + active membership / positive Texas prepaid card-time
 *          gates on sessions/index, waitlist/index, and floor/seat-hold-action hold_arrived
 *  - M-10..M-16, L-02, L-04, L-05: Toke-pool role/day-close/idempotency & TV dealer employee_id
 *          omission, player-facing notes stripping, dealer break badge/supervisor auth, session
 *          checkout 2FA + ghost-seat vacation, add-time day-close/2FA/idempotency, null-venue
 *          fail-closed balance/seat-preferences, active venue seat gate on services/request &
 *          table-ratings, unpaired tablet mutation hiding + bag_photo_proof action, verify-seat-ready
 *          HTTP response guarantee, Path-2 owner null staff_id audit safety, provision-tables
 *          max_seats 2..10 bounds, GET rate limits, no-referrer + replaceState token hygiene,
 *          and distinct status_token per public-join entry
 *  - H-34..H-36, M-03, M-24..M-26, A5, B4: Home game address shield & waitlist promotion gate,
 *          TV pairing poll_secret + year-2099 reconnect backdoor rejection, squad invite code
 *          exact .eq + wildcard rejection + durable guess budget + private squad auth, EOD digest
 *          SMS safety/budget, self-only test-push, Twilio pre-rate-limit signature + From-phone
 *          bucketing + commander_lookup_phone_last10 + deterministic multi-tenant routing,
 *          home-game invite budget / private RSVP message redaction / private review auth,
 *          streaming SSRF IP pinning + redirect:error + overlay secret stripping + delayed
 *          stream live seat suppression + public-only leagues + ETag/304 caching, verified-visit
 *          venue reviews trust_score gate, durable hourly venue SMS cap on notifications/send,
 *          and https:// avatar_url + payload bounds on marketplace/dealers & profile/index.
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
  installPinLimiter,
} from './helpers/w2cHarness';

const rateLimitCalls = [];
let rateLimitDecision = () => true;

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', async () => {
  const LIMITS = {
    read: { tier: 'read', max: 120 },
    write: { tier: 'write', max: 30 },
    auth: { tier: 'auth', max: 10 },
    default: { tier: 'default', max: 60 },
  };
  return {
    LIMITS,
    provenCallerKey: () => null,
    applyRateLimit: (req, res, limit) => {
      rateLimitCalls.push({
        url: req?.url || '',
        method: req?.method || 'GET',
        realIp: req?.headers?.['x-real-ip'] || req?.socket?.remoteAddress || '',
        limit,
      });
      return rateLimitDecision(req, res, limit);
    },
  };
});
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 4 }),
}));

let mockClosedBusinessDay = false;
vi.mock('../../src/lib/commander/closedDayGuard', () => ({
  refuseIfDayClosed: async (_sb, res) => {
    if (mockClosedBusinessDay) {
      res.status(409).json({
        success: false,
        error: { code: 'BUSINESS_DAY_CLOSED', message: 'Business Day Is Closed' },
      });
      return true;
    }
    return false;
  },
}));

let mockRequireSecondFactorBlock = false;
const cageSecondFactorCalls = [];
vi.mock('../../src/lib/commander/cageSecondFactor', () => ({
  guardCageSecondFactor: async (req, res, _sb, staff, opts) => {
    cageSecondFactorCalls.push({ staffId: staff?.id || null, opts });
    if (mockRequireSecondFactorBlock) {
      res.status(403).json({
        success: false,
        error: { code: 'SECOND_FACTOR_REQUIRED', message: 'Supervisor Second Factor Required' },
      });
      return false;
    }
    return { approved: true };
  },
}));

const sentTwilioTexts = [];
vi.mock('../../src/lib/commander/twilio', () => ({
  isTwilioConfigured: () => true,
  sendSMS: vi.fn(async (to, body) => {
    sentTwilioTexts.push({ to, body });
    return { success: true, messageId: `SM_${sentTwilioTexts.length}` };
  }),
}));

const sentWebPushes = [];
vi.mock('../../src/lib/commander/webPushSender', () => ({
  isWebPushConfigured: () => true,
  sendWebPushToPlayer: vi.fn(async (_sb, args) => {
    sentWebPushes.push(args);
    return { sent: 1 };
  }),
}));

const ROOT = join(__dirname, '..', '..');
const readRepoFile = (relPath) => readFileSync(join(ROOT, relPath), 'utf8');

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key';
process.env.SUPABASE_JWT_SECRET = process.env.SUPABASE_JWT_SECRET || 'test-lane-e-jwt-secret-key-0123456789abcdef';
process.env.TWILIO_AUTH_TOKEN = 'lane-e-twilio-secret';

const { signDeviceCredential, checkDeviceCredential } = await import('../../src/lib/commander/deviceCredential');
const {
  signWaitlistSelfToken,
  signStaffSession,
  clearCommanderStaffCacheForTests,
  _resetStaffSecondFactorPolicyCacheForTests,
} = await import('../../src/lib/commander/auth');

// Route imports
const {
  default: waitlistCheckinHandler,
  verifyFloorQrToken,
  generateRotatingVenueFloorQrToken,
} = await import('../../pages/api/waitlist/checkin.js');
const { default: waitlistArriveHandler } = await import('../../pages/api/waitlist/arrive.js');
const { default: waitlistIndexHandler } = await import('../../pages/api/waitlist/index.js');
const { default: waitlistByIdHandler } = await import('../../pages/api/waitlist/[id].js');
const { default: waitlistVerifySeatReadyHandler } = await import('../../pages/api/waitlist/verify-seat-ready.js');
const { default: waitlistPublicJoinHandler } = await import('../../pages/api/waitlist/public-join.js');
const { default: waitlistSmsReplyHandler } = await import('../../pages/api/waitlist/sms-reply.js');
const { default: tabletDataHandler, shapePlayerForView } = await import('../../pages/api/dealer/tablet-data.js');
const { default: tableConciergeHandler } = await import('../../pages/api/player/table-concierge.js');
const {
  default: handByIdHandler,
  resolveCallerSeatsInHand,
  scrubHandForPlayer,
} = await import('../../pages/api/hands/[handId]/index.js');
const { default: handAnalyzeHandler } = await import('../../pages/api/hands/[handId]/analyze.js');
const { default: dealerDeviceTokenHandler } = await import('../../pages/api/dealer/device-token.js');
const { default: sessionsIndexHandler } = await import('../../pages/api/sessions/index.js');
const { default: sessionByIdHandler } = await import('../../pages/api/sessions/[id].js');
const { default: seatHoldActionHandler } = await import('../../pages/api/floor/seat-hold-action.js');
const { default: tokePoolHandler } = await import('../../pages/api/dealers/toke-pool.js');
const { default: dealersIndexHandler } = await import('../../pages/api/dealers/index.js');
const { default: dealerRotationsHandler } = await import('../../pages/api/dealers/rotations.js');
const { default: dealerAddTimeHandler } = await import('../../pages/api/dealer/sessions/[id]/add-time.js');
const { default: gameBalanceHandler } = await import('../../pages/api/games/[id]/balance.js');
const { default: gameByIdHandler } = await import('../../pages/api/games/[id].js');
const { default: seatPreferencesHandler } = await import('../../pages/api/seat-preferences.js');
const { default: serviceRequestHandler } = await import('../../pages/api/services/request.js');
const { default: serviceByIdHandler } = await import('../../pages/api/services/[id].js');
const { default: servicesMyHandler } = await import('../../pages/api/services/my.js');
const { default: tableRatingsHandler } = await import('../../pages/api/table-ratings.js');
const { default: tableMaintenanceHandler } = await import('../../pages/api/tables/maintenance.js');
const { default: tableByIdHandler } = await import('../../pages/api/tables/[id].js');
const { default: provisionTablesHandler } = await import('../../pages/api/tables/provision-tables.js');
const { mayReadHomeGameAddress, homeGameForViewer } = await import('../../src/lib/commander/homeGameLocation.js');
const { default: recurringHomeGamesHandler } = await import('../../pages/api/home-games/recurring.js');
const { default: homeGroupByIdHandler } = await import('../../pages/api/home-games/groups/[id].js');
const { default: homeEventByIdHandler } = await import('../../pages/api/home-games/events/[id].js');
const { default: homeEventReviewsHandler } = await import('../../pages/api/home-games/events/[id]/reviews.js');
const { default: displaysPairHandler } = await import('../../pages/api/displays/pair.js');
const {
  default: displayConfigHandler,
  sanitizeStaffDisplayConfigWrite,
} = await import('../../pages/api/displays/[deviceId]/config.js');
const {
  default: squadJoinByCodeHandler,
  normalizeSquadInviteCode,
} = await import('../../pages/api/squads/join/[code].js');
const { default: squadByIdHandler } = await import('../../pages/api/squads/[id]/index.js');
const { default: eodDigestHandler } = await import('../../pages/api/notifications/eod-digest.js');
const { default: testPushHandler } = await import('../../pages/api/notifications/test-push.js');
const { default: notificationsSendHandler } = await import('../../pages/api/notifications/send.js');
const { default: twilioInboundHandler } = await import('../../pages/api/webhooks/twilio/inbound.js');
const {
  inspectSingleStreamHealth,
  verifySafePublicHostDns,
} = await import('../../pages/api/streaming/health.js');
const { stripOverlaySecrets } = await import('../../pages/api/streaming/[tableId]/config.js');
const {
  default: publicStreamTableHandler,
  sanitizePublicStreamTablePayload,
} = await import('../../pages/api/public/stream-table.js');
const { default: publicVenueOfferingsHandler } = await import('../../pages/api/public/venue-offerings.js');
const { default: publicMemberPassHandler } = await import('../../pages/api/public/member-pass.js');
const { default: venueReviewsHandler } = await import('../../pages/api/venues/[id]/reviews.js');
const {
  default: marketplaceDealersHandler,
  validateDealerMarketplacePayload,
  isSafeHttpsAvatarUrl: isSafeDealerAvatar,
} = await import('../../pages/api/marketplace/dealers.js');
const { isSafeHttpsAvatarUrl: isSafeProfileAvatar } = await import('../../pages/api/profile/index.js');

const VENUE_A = 12;
const VENUE_B = 34;
const USER_1 = '11111111-1111-4111-8111-111111111111';
const USER_2 = '22222222-2222-4222-8222-222222222222';
const USER_3 = '33333333-3333-4333-8333-333333333333';
const MEMBER_1 = 'aaaa1111-1111-4111-8111-111111111111';
const MEMBER_2 = 'bbbb2222-2222-4222-8222-222222222222';

function makeBearerToken(userId, email = 'player@example.com', phone = '+15125550111') {
  const tok = `jwt-${userId}`;
  harness.db.users[tok] = { id: userId, email, phone };
  return `Bearer ${tok}`;
}

function signTwilio(url, params, secret = process.env.TWILIO_AUTH_TOKEN) {
  const payload = url + Object.keys(params).sort().reduce((acc, k) => acc + k + String(params[k] ?? ''), '');
  return crypto.createHmac('sha1', secret).update(Buffer.from(payload, 'utf8')).digest('base64');
}

function installPhoneLookupRpc(db) {
  const norm10 = (p) => {
    const d = String(p || '').replace(/\D/g, '');
    return d.length >= 10 ? d.slice(-10) : '';
  };
  const calls = [];
  db.rpcHandlers.commander_lookup_phone_last10 = ({ p_phone_last10, p_venue_id }) => {
    calls.push({ p_phone_last10, p_venue_id });
    const digits = norm10(p_phone_last10);
    if (digits.length !== 10) return { data: { waitlist: [], members: [] }, error: null };
    const waitlist = (db.tables.commander_waitlist || [])
      .filter(
        (w) =>
          ['waiting', 'called'].includes(w.status) &&
          norm10(w.player_phone) === digits &&
          (p_venue_id == null || Number(w.venue_id) === Number(p_venue_id))
      )
      .map((w) => ({
        id: w.id,
        venue_id: w.venue_id,
        player_id: w.player_id ?? null,
        player_name: w.player_name ?? null,
        player_phone: w.player_phone ?? null,
        game_type: w.game_type ?? null,
        stakes: w.stakes ?? null,
        status: w.status,
        position: w.position ?? 1,
        call_count: w.call_count ?? 0,
        created_at: w.created_at ?? new Date().toISOString(),
      }));
    const members = (db.tables.commander_members || [])
      .filter(
        (m) =>
          norm10(m.phone) === digits &&
          !String(m.notes || '').includes('[LAWFUL-ERASURE-TOMBSTONE:') &&
          (p_venue_id == null || Number(m.venue_id) === Number(p_venue_id))
      );
    return { data: { waitlist, members }, error: null };
  };
  return calls;
}

let limiter;

beforeEach(() => {
  rateLimitCalls.length = 0;
  rateLimitDecision = () => true;
  mockClosedBusinessDay = false;
  mockRequireSecondFactorBlock = false;
  cageSecondFactorCalls.length = 0;
  sentTwilioTexts.length = 0;
  sentWebPushes.length = 0;
  harness.reset({
    poker_venues: [
      {
        id: VENUE_A,
        name: 'Austin Card House',
        slug: 'austin-card-house',
        city: 'Austin',
        state: 'TX',
        is_active: true,
        is_suppressed: false,
        commander_enabled: true,
        latitude: 30.2672,
        longitude: -97.7431,
        venue_type: 'texas_card_room',
      },
      {
        id: VENUE_B,
        name: 'Dallas Poker Club',
        slug: 'dallas-poker-club',
        city: 'Dallas',
        state: 'TX',
        is_active: true,
        is_suppressed: false,
        commander_enabled: true,
        latitude: 32.7767,
        longitude: -96.797,
        venue_type: 'texas_card_room',
      },
    ],
    commander_venue_settings: [
      { venue_id: VENUE_A, venue_type: 'texas_card_room', time_billing_rate: 12, desk_customization: {} },
      { venue_id: VENUE_B, venue_type: 'charity', time_billing_rate: 0, desk_customization: {} },
    ],
    commander_staff: [
      staffRow('mgr-a', VENUE_A, 'manager'),
      staffRow('flr-a', VENUE_A, 'floor'),
      staffRow('csh-a', VENUE_A, 'cashier'),
      staffRow('dlr-a', VENUE_A, 'dealer', { user_id: USER_1 }),
      staffRow('mgr-b', VENUE_B, 'manager'),
    ],
    staff_second_factor_policy: [],
    commander_subscriptions: [],
    commander_members: [],
    commander_self_exclusions: [],
    commander_waitlist: [],
    commander_tables: [],
    commander_games: [],
    commander_seats: [],
    commander_table_seats: [],
    commander_table_sessions: [],
    commander_player_sessions: [],
    commander_table_displays: [],
    commander_hand_history: [],
    commander_service_requests: [],
    commander_audit_logs: [],
    commander_notifications: [],
    commander_sms_suppressions: [],
  });
  clearCommanderStaffCacheForTests();
  _resetStaffSecondFactorPolicyCacheForTests();
  limiter = installPinLimiter(harness.db);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ─── GROUP 1: H-25, H-26, H-27, H-28, H-29 ──────────────────────────────────

describe('H-25: Waitlist Anti-Ghosting (checkin.js & arrive.js)', () => {
  const WL_ID = '55555555-5555-4555-8555-555555555555';

  it('rejects wrong-venue static SMARTER-CHECKIN tokens & bad tokens while accepting venue-matched floor QR & rotating HMAC floor QR tokens', async () => {
    expect(verifyFloorQrToken(`SMARTER-CHECKIN-${VENUE_B}`, VENUE_A, {})).toBe(false);
    expect(verifyFloorQrToken('BAD-TOKEN', VENUE_A, {})).toBe(false);
    expect(verifyFloorQrToken(`SMARTER-CHECKIN-${VENUE_A}`, VENUE_A, {})).toBe(true);
    expect(verifyFloorQrToken(`SMARTER-CHECKIN-${VENUE_A}`, VENUE_A, {}, Date.now(), { allowPrintedVenuePrefix: false })).toBe(false);

    const validRotating = generateRotatingVenueFloorQrToken(VENUE_A, Date.now());
    expect(validRotating).toMatch(/^CMD-FLOOR-12-\d+-[0-9A-F]{16}$/);
    expect(verifyFloorQrToken(validRotating, VENUE_A, {})).toBe(true);
    expect(verifyFloorQrToken(validRotating, VENUE_B, {})).toBe(false);

    harness.db.tables.commander_waitlist.push({
      id: WL_ID,
      venue_id: VENUE_A,
      status: 'waiting',
      signup_method: 'web',
      player_name: 'Test Patron',
      player_phone: '+15125550111',
      game_type: 'nlh',
      stakes: '1/3',
      position: 1,
      checked_in_at: null,
      hold_expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
      created_at: new Date().toISOString(),
    });

    const badStaticRes = await call(waitlistCheckinHandler, {
      method: 'POST',
      body: {
        waitlist_id: WL_ID,
        venue_id: VENUE_A,
        action: 'checkin',
        k: signWaitlistSelfToken(WL_ID),
        qr_token: `SMARTER-CHECKIN-${VENUE_B}`,
      },
    });
    expect(badStaticRes.statusCode).toBe(403);
    expect(harness.db.tables.commander_waitlist[0].checked_in_at).toBeNull();

    const goodQrRes = await call(waitlistCheckinHandler, {
      method: 'POST',
      body: {
        waitlist_id: WL_ID,
        venue_id: VENUE_A,
        action: 'checkin',
        k: signWaitlistSelfToken(WL_ID),
        qr_token: validRotating,
      },
    });
    expect(goodQrRes.statusCode).toBe(200);
    expect(harness.db.tables.commander_waitlist[0].checked_in_at).toBeTruthy();
  });

  it('enforces GPS geofence OR valid signed floor QR + checkPlayerSelfExclusion on POST /api/waitlist/arrive', async () => {
    const auth = makeBearerToken(USER_1, 'arrive@example.com', '+15125550111');
    harness.db.tables.commander_waitlist.push({
      id: WL_ID,
      venue_id: VENUE_A,
      player_id: USER_1,
      player_phone: '+15125550111',
      status: 'waiting',
      game_type: 'nlh',
      stakes: '1/3',
      position: 1,
      checked_in_at: null,
      created_at: new Date().toISOString(),
    });

    // 1. Missing both GPS coordinates and QR token -> 400/403 refused
    const noProof = await call(waitlistArriveHandler, {
      method: 'POST',
      headers: { authorization: auth },
      body: { venue_id: VENUE_A },
    });
    expect([400, 403]).toContain(noProof.statusCode);
    expect(harness.db.tables.commander_waitlist[0].checked_in_at).toBeNull();

    // 2. Out-of-range GPS coordinates (Dallas coords for Austin venue) -> 403 OUTSIDE_GEOFENCE
    const farGps = await call(waitlistArriveHandler, {
      method: 'POST',
      headers: { authorization: auth },
      body: { venue_id: VENUE_A, latitude: 32.7767, longitude: -96.797 },
    });
    expect(farGps.statusCode).toBe(403);
    expect(harness.db.tables.commander_waitlist[0].checked_in_at).toBeNull();

    // 3. Static SMARTER-CHECKIN-12 token -> 403
    const staticQr = await call(waitlistArriveHandler, {
      method: 'POST',
      headers: { authorization: auth },
      body: { venue_id: VENUE_A, qr_token: `SMARTER-CHECKIN-${VENUE_A}` },
    });
    expect(staticQr.statusCode).toBe(403);

    // 4. Self-excluded player -> 403 SELF_EXCLUDED even when standing inside venue GPS geofence
    harness.db.tables.commander_self_exclusions.push({
      id: 'ex-1',
      venue_id: VENUE_A,
      player_id: USER_1,
      exclusion_type: 'self_exclusion',
      scope: 'venue',
      lifted_at: null,
      expires_at: null,
    });
    const excludedRes = await call(waitlistArriveHandler, {
      method: 'POST',
      headers: { authorization: auth },
      body: { venue_id: VENUE_A, latitude: 30.2672, longitude: -97.7431 },
    });
    expect(excludedRes.statusCode).toBe(403);
    expect(excludedRes.body.error.code).toBe('SELF_EXCLUDED');

    // 5. Clear exclusion -> verified in-geofence coordinates succeed (200)
    harness.db.tables.commander_self_exclusions = [];
    const okGps = await call(waitlistArriveHandler, {
      method: 'POST',
      headers: { authorization: auth },
      body: { venue_id: VENUE_A, latitude: 30.2673, longitude: -97.7432 },
    });
    expect(okGps.statusCode).toBe(200);
    expect(harness.db.tables.commander_waitlist[0].checked_in_at).toBeTruthy();
  });
});

describe('H-26: Public Chip-Stack, Timer & Concierge Cash/Note Scrubbing', () => {
  it('strips current_chips, billing clocks, amount_usd, and notes on VIEW_PUBLIC tablet-data reads', async () => {
    const rawSeat = {
      session_id: 'sess-99',
      member_id: MEMBER_1,
      member_number: 'M-1001',
      table_number: 3,
      seat_number: 4,
      player_name: 'Daniel Negreanu',
      status: 'active',
      current_chips: 24500,
      last_chip_count_at: '2026-12-25T20:00:00.000Z',
      time_remaining: 4200,
      time_allocated_minutes: 120,
      time_added_minutes: 60,
      has_time_clock: true,
      is_low: false,
      is_critical: false,
      is_expired: false,
      paused_at: null,
      total_paused_minutes: 0,
      rebuy_count: 2,
      addon_taken: true,
      bounties_collected: 3,
      amount_usd: 1500,
      note: 'High roller cash request',
      notes: 'VIP comp note',
    };

    const publicView = shapePlayerForView(rawSeat, 'public');
    expect(publicView.player_name).toBe('Daniel N.');
    expect(publicView.current_chips).toBeUndefined();
    expect(publicView.last_chip_count_at).toBeUndefined();
    expect(publicView.time_remaining).toBe(4200);
    expect(publicView.time_allocated_minutes).toBeUndefined();
    expect(publicView.time_added_minutes).toBeUndefined();
    expect(publicView.has_time_clock).toBeUndefined();
    expect(publicView.rebuy_count).toBeUndefined();
    expect(publicView.bounties_collected).toBeUndefined();
    expect(publicView.amount_usd).toBeUndefined();
    expect(publicView.note).toBeUndefined();
    expect(publicView.notes).toBeUndefined();

    const staffView = shapePlayerForView(rawSeat, 'staff');
    expect(staffView.current_chips).toBe(24500);
    expect(staffView.time_remaining).toBe(4200);
  });

  it('strips amount_usd and note from unauthenticated GET /api/player/table-concierge while preserving them for venue staff', async () => {
    harness.db.tables.commander_tables.push({
      id: 'tbl-3',
      venue_id: VENUE_A,
      table_number: 3,
      status: 'in_use',
      max_seats: 9,
    });
    harness.db.tables.commander_venue_settings[0].desk_customization = {
      tc_config: {
        concierge_queue: [
          {
            id: 'cq-1',
            venue_id: VENUE_A,
            table_number: 3,
            seat_number: 2,
            request_type: 'chip_runner',
            status: 'pending',
            amount_usd: 5000,
            note: 'Bring 5k in black chips to seat 2',
            created_at: new Date().toISOString(),
          },
        ],
      },
    };

    const publicRes = await call(tableConciergeHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A), table_number: '3' },
    });
    expect(publicRes.statusCode).toBe(200);
    const pubItem = publicRes.body.data.requests[0];
    expect(pubItem.amount_usd).toBeUndefined();
    expect(pubItem.note).toBeUndefined();

    const staffRes = await call(tableConciergeHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A), table_number: '3' },
      headers: await staffHeader(harness.db.tables.commander_staff[1]),
    });
    expect(staffRes.statusCode).toBe(200);
    const staffItem = staffRes.body.data.requests[0];
    expect(staffItem.amount_usd).toBe(5000);
    expect(staffItem.note).toBe('Bring 5k in black chips to seat 2');
  });
});

describe('H-27: RFID Hand Authorization (hand.player_seat_map) & Mucked Hole-Card Scrubbing', () => {
  const HAND_ID = '77777777-7777-4777-8777-777777777777';

  beforeEach(() => {
    harness.db.tables.commander_hand_history.push({
      id: HAND_ID,
      venue_id: VENUE_A,
      game_id: 'game-rfid-1',
      hand_number: 42,
      board: ['As', 'Kd', '7h', '2c', '2s'],
      pot_total: 650,
      player_seat_map: {
        1: { player_id: USER_1, member_id: MEMBER_1, seat: 1 },
        2: { player_id: USER_2, member_id: MEMBER_2, seat: 2 },
        3: { player_id: '99999999-9999-4999-8999-999999999999', seat: 3 },
      },
      player_cards: {
        1: ['Ah', 'Kh'],
        2: ['Qc', 'Qd'], // folded/mucked!
        3: ['7d', '7c'], // shown at showdown!
      },
      actions: [
        { seat: 1, street: 'river', action: 'bet', amount: 200 },
        { seat: 2, street: 'river', action: 'fold' },
        { seat: 3, street: 'river', action: 'call', amount: 200 },
        { seat: 1, street: 'showdown', action: 'show', cards: ['Ah', 'Kh'] },
        { seat: 3, street: 'showdown', action: 'show', cards: ['7d', '7c'] },
      ],
      players: [
        { seat: 1, player_id: USER_1, cards: ['Ah', 'Kh'], shown: true },
        { seat: 2, player_id: USER_2, cards: ['Qc', 'Qd'], folded: true, mucked: true },
        { seat: 3, player_id: '99999999-9999-4999-8999-999999999999', cards: ['7d', '7c'], shown: true },
      ],
      winners: [{ seat: 3, amount: 650, hand_name: 'Sevens Full Of Twos', shown: true, cards: ['7d', '7c'] }],
    });

    // USER_3 sits down in Seat 1 THREE HOURS LATER in commander_seats — must NEVER grant access to HAND_ID!
    harness.db.tables.commander_seats.push({
      id: 'live-seat-later',
      game_id: 'game-rfid-1',
      seat_number: 1,
      player_id: USER_3,
      status: 'occupied',
    });
  });

  it('denies a player who currently sits in seat_number hours later but was not in hand.player_seat_map', async () => {
    const res = await call(handByIdHandler, {
      method: 'GET',
      query: { handId: HAND_ID },
      headers: { authorization: makeBearerToken(USER_3) },
    });
    expect(res.statusCode).toBe(403);

    const analyzeRes = await call(handAnalyzeHandler, {
      method: 'POST',
      query: { handId: HAND_ID },
      headers: { authorization: makeBearerToken(USER_3) },
    });
    expect(analyzeRes.statusCode).toBe(403);
  });

  it('allows the player seated in hand.player_seat_map while scrubbing mucked/folded opponent hole cards from GET and AI analyze payloads', async () => {
    const getRes = await call(handByIdHandler, {
      method: 'GET',
      query: { handId: HAND_ID },
      headers: { authorization: makeBearerToken(USER_1) },
    });
    expect(getRes.statusCode).toBe(200);
    const hand = getRes.body.data.hand;
    expect(hand.player_cards).toEqual(['Ah', 'Kh']); // caller's own hole cards array
    expect(hand.shown_cards['1']).toEqual(['Ah', 'Kh']); // own cards visible
    expect(hand.shown_cards['3']).toEqual(['7d', '7c']); // showdown-shown cards visible
    expect(hand.shown_cards['2']).toBeUndefined(); // folded/mucked opponent cards scrubbed!
    expect(JSON.stringify(hand)).not.toContain('Qc');
    expect(JSON.stringify(hand)).not.toContain('Qd');

    // Intercept upstream AI analyze fetch to prove mucked cards are never sent in AI prompt input
    let capturedPromptPayload = null;
    const origFetch = globalThis.fetch;
    const prevUrl = process.env.GODMODE_ANALYSIS_API_URL;
    const prevKey = process.env.GODMODE_API_KEY;
    process.env.GODMODE_ANALYSIS_API_URL = 'https://ai.example.invalid/analyze';
    process.env.GODMODE_API_KEY = 'test-godmode-key';
    globalThis.fetch = vi.fn(async (_url, opts) => {
      capturedPromptPayload = opts?.body ? JSON.parse(opts.body) : null;
      return {
        ok: true,
        status: 200,
        json: async () => ({ analysis: 'Good value bet, beaten by full house.' }),
      };
    });
    try {
      const aiRes = await call(handAnalyzeHandler, {
        method: 'POST',
        query: { handId: HAND_ID },
        headers: { authorization: makeBearerToken(USER_1) },
      });
      expect(aiRes.statusCode).toBe(200);
      expect(JSON.stringify(capturedPromptPayload)).not.toContain('Qc');
      expect(JSON.stringify(capturedPromptPayload)).not.toContain('Qd');
      expect(JSON.stringify(capturedPromptPayload)).toContain('Ah');
    } finally {
      globalThis.fetch = origFetch;
      if (prevUrl === undefined) delete process.env.GODMODE_ANALYSIS_API_URL;
      else process.env.GODMODE_ANALYSIS_API_URL = prevUrl;
      if (prevKey === undefined) delete process.env.GODMODE_API_KEY;
      else process.env.GODMODE_API_KEY = prevKey;
    }

    // Active venue supervisor sees full unredacted hand record on shown_cards / supervisor_seat_cards while player_cards stays Array<string>
    const supRes = await call(handByIdHandler, {
      method: 'GET',
      query: { handId: HAND_ID },
      headers: await staffHeader(harness.db.tables.commander_staff[0]),
    });
    expect(supRes.statusCode).toBe(200);
    expect(Array.isArray(supRes.body.data.hand.player_cards)).toBe(true);
    expect(supRes.body.data.hand.shown_cards['2']).toEqual(['Qc', 'Qd']);
    expect(supRes.body.data.hand.supervisor_seat_cards['2']).toEqual(['Qc', 'Qd']);
  });
});

describe('H-28: dealer/device-token.js rotate_table_qr End-To-End Redeemability', () => {
  it('PIN-verified manager rotates table QR without null crash and mints a pairing code that redeems 200 cleanly', async () => {
    harness.db.tables.commander_tables.push({
      id: 'tbl-rotate-5',
      venue_id: VENUE_A,
      table_number: 5,
      table_name: 'Table 5',
      status: 'in_use',
      max_seats: 9,
    });

    const pinManager = staffRow('mgr-pin-1', VENUE_A, 'manager', {
      pin_code: '4829',
      qr_code: 'STAFF-MGR-4829',
    });
    harness.db.tables.commander_staff.push(pinManager);

    const rotRes = await call(dealerDeviceTokenHandler, {
      method: 'POST',
      headers: await staffHeader(pinManager),
      body: {
        action: 'rotate_table_qr',
        venue_id: VENUE_A,
        table_number: 5,
      },
    });

    expect(rotRes.statusCode).toBe(200);
    const pairingCode = rotRes.body.data?.pairing_code;
    const rotatedDeviceId = rotRes.body.data?.device_id;
    expect(typeof pairingCode).toBe('string');
    expect(pairingCode.length).toBeGreaterThan(20);
    expect(rotatedDeviceId).toMatch(/^paired-12-table-5-/);

    // Display row was upserted with pending pairing_nonce
    const dispRow = harness.db.tables.commander_table_displays.find(
      (d) => d.device_id === rotatedDeviceId
    );
    expect(dispRow).toBeTruthy();
    expect(dispRow.config?.pairing_pending).toBe(true);
    expect(typeof dispRow.config?.pairing_nonce).toBe('string');

    // Immediately redeem the rotated pairing QR code -> MUST succeed 200 (never 401 PAIRING_CODE_REVOKED!)
    const redeemRes = await call(dealerDeviceTokenHandler, {
      method: 'POST',
      body: {
        action: 'redeem_pairing_code',
        pairing_code: pairingCode,
      },
    });
    expect(redeemRes.statusCode).toBe(200);
    expect(redeemRes.body.data?.device_credential || redeemRes.body.data?.token).toBeTruthy();
  });
});

describe('H-29: RG Self-Exclusion + Active Membership / Texas Prepaid Card-Time Gates', () => {
  it('blocks self-excluded or zero-time Texas card-room members across sessions/index, waitlist/index, and floor/seat-hold-action', async () => {
    // Member with 0 prepaid card-time minutes at a Texas card room (time_billing_rate: 12)
    harness.db.tables.commander_members.push({
      id: MEMBER_1,
      venue_id: VENUE_A,
      user_id: USER_1,
      first_name: 'Zero',
      last_name: 'Time',
      phone: '+15125550111',
      membership_status: 'active',
      membership_tier: 'daily',
      membership_expires: new Date(Date.now() + 86400_000).toISOString(),
      time_balance_minutes: 0,
    });

    // 1. Player self check-in on POST /api/sessions refused without positive card time
    const selfCheckinZeroTime = await call(sessionsIndexHandler, {
      method: 'POST',
      headers: { authorization: makeBearerToken(USER_1) },
      body: { venue_id: VENUE_A },
    });
    expect([402, 403]).toContain(selfCheckinZeroTime.statusCode);

    // 2. Desk waitlist add on POST /api/waitlist refuses self-excluded player
    harness.db.tables.commander_self_exclusions.push({
      id: 'ex-wl-1',
      venue_id: VENUE_A,
      player_id: USER_2,
      phone: '+15125550222',
      exclusion_type: 'self_exclusion',
      scope: 'venue',
      lifted_at: null,
      expires_at: null,
    });
    const wlAddExcluded = await call(waitlistIndexHandler, {
      method: 'POST',
      headers: await staffHeader(harness.db.tables.commander_staff[1]),
      body: {
        venue_id: VENUE_A,
        player_name: 'Excluded Walkin',
        player_phone: '+15125550222',
        game_type: 'NLH',
        stakes: '1/3',
      },
    });
    expect(wlAddExcluded.statusCode).toBe(403);

    // 3. Rail-tablet hold_arrived on POST /api/floor/seat-hold-action refuses self-excluded waitlist patron
    harness.db.tables.commander_tables.push({
      id: 'tbl-hold-1',
      venue_id: VENUE_A,
      table_number: 1,
      status: 'in_use',
      max_seats: 9,
    });
    harness.db.tables.commander_games.push({
      id: 'gm-hold-1',
      venue_id: VENUE_A,
      table_id: 'tbl-hold-1',
      game_type: 'nlh',
      stakes: '1/3',
      status: 'running',
    });
    harness.db.tables.commander_waitlist.push({
      id: '88888888-8888-4888-8888-888888888888',
      venue_id: VENUE_A,
      player_id: USER_2,
      player_name: 'Excluded Hold',
      player_phone: '+15125550222',
      game_type: 'nlh',
      stakes: '1/3',
      status: 'called',
      position: 1,
    });
    harness.db.tables.commander_seats.push({
      id: 'seat-hold-3',
      game_id: 'gm-hold-1',
      seat_number: 3,
      status: 'reserved',
      player_name: 'Excluded Hold',
      waitlist_id: '88888888-8888-4888-8888-888888888888',
    });

    const holdArrivedExcluded = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: await staffHeader(harness.db.tables.commander_staff[1]),
      body: {
        action: 'hold_arrived',
        venue_id: VENUE_A,
        table_number: 1,
        seat_number: 3,
        waitlist_id: '88888888-8888-4888-8888-888888888888',
      },
    });
    expect(holdArrivedExcluded.statusCode).toBe(403);
  });
});

// ─── GROUP 2: M-10..M-16, L-02, L-04, L-05 ──────────────────────────────────

describe('M-10..M-16, L-02, L-04, L-05: Floor, Dealers, Tablets & Waitlist Hardening', () => {
  it('M-10: omits employee_id on TV display GET /api/dealers and enforces closed-day guard on POST /api/dealers/toke-pool', async () => {
    harness.db.tables.commander_dealers = [
      {
        id: 'dlr-row-1',
        venue_id: VENUE_A,
        name: 'Alice Dealer',
        employee_id: 'EMP-SSN-9921',
        skill_level: 5,
        is_active: true,
      },
    ];
    harness.db.tables.commander_table_displays.push({
      id: 'tv-disp-1',
      venue_id: VENUE_A,
      device_id: 'tv-dealers-board',
      device_type: 'tv',
      display_mode: 'dealers',
    });

    const tvCred = signDeviceCredential({
      kind: 'tv',
      venue_id: VENUE_A,
      device_id: 'tv-dealers-board',
      version: 0,
    });
    const tvDealersRes = await call(dealersIndexHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A) },
      headers: { 'x-device-credential': tvCred },
    });
    expect(tvDealersRes.statusCode).toBe(200);
    expect(JSON.stringify(tvDealersRes.body)).not.toContain('EMP-SSN-9921');

    mockClosedBusinessDay = true;
    const closedTokePost = await call(tokePoolHandler, {
      method: 'POST',
      headers: await staffHeader(harness.db.tables.commander_staff[0]),
      body: {
        venue_id: VENUE_A,
        shift_date: '2026-12-25',
        total_pool: 1200,
      },
    });
    expect(closedTokePost.statusCode).toBe(409);
    expect(closedTokePost.body.error.code).toBe('BUSINESS_DAY_CLOSED');
  });

  it('M-11: strips internal staff notes from player-facing sessions, waitlist/[id], services/[id], and services/my', async () => {
    const auth = makeBearerToken(USER_1);
    const wlId = '99999999-1111-4111-8111-111111111111';
    harness.db.tables.commander_player_sessions.push({
      id: 'ps-1',
      venue_id: VENUE_A,
      player_id: USER_1,
      status: 'active',
      check_in_at: new Date().toISOString(),
      notes: 'INTERNAL_FLOOR_WATCH_NOTE',
    });
    harness.db.tables.commander_waitlist.push({
      id: wlId,
      venue_id: VENUE_A,
      player_id: USER_1,
      player_name: 'Pat Player',
      game_type: 'nlh',
      stakes: '1/3',
      status: 'waiting',
      position: 1,
      notes: 'INTERNAL_BRUSH_NOTE',
      created_at: new Date().toISOString(),
    });
    harness.db.tables.commander_service_requests.push({
      id: 'sr-1',
      venue_id: VENUE_A,
      player_id: USER_1,
      request_type: 'food',
      status: 'pending',
      notes: 'INTERNAL_SERVER_COMP_NOTE',
      created_at: new Date().toISOString(),
    });

    const sessRes = await call(sessionsIndexHandler, {
      method: 'GET',
      headers: { authorization: auth },
    });
    expect(sessRes.statusCode).toBe(200);
    expect(JSON.stringify(sessRes.body)).not.toContain('INTERNAL_FLOOR_WATCH_NOTE');

    const wlRes = await call(waitlistByIdHandler, {
      method: 'GET',
      query: { id: wlId },
      headers: { 'x-waitlist-key': signWaitlistSelfToken(wlId) },
    });
    expect(wlRes.statusCode).toBe(200);
    expect(JSON.stringify(wlRes.body)).not.toContain('INTERNAL_BRUSH_NOTE');

    const srOneRes = await call(serviceByIdHandler, {
      method: 'GET',
      query: { id: 'sr-1' },
      headers: { authorization: auth },
    });
    expect(srOneRes.statusCode).toBe(200);
    expect(JSON.stringify(srOneRes.body)).not.toContain('INTERNAL_SERVER_COMP_NOTE');

    const srMyRes = await call(servicesMyHandler, {
      method: 'GET',
      headers: { authorization: auth },
    });
    expect(srMyRes.statusCode).toBe(200);
    expect(JSON.stringify(srMyRes.body)).not.toContain('INTERNAL_SERVER_COMP_NOTE');
  });

  it('M-12: refuses unauthorized dealer break push and vacates occupied seats + enforces 2FA on session checkout', async () => {
    harness.db.tables.commander_dealers = [
      { id: 'dlr-target', venue_id: VENUE_A, name: 'Bob Dealer', user_id: USER_2, qr_code: 'DLR-BOB-SECRET', is_active: true },
    ];
    // Non-supervisor dealer dlr-a (USER_1) tries to push Bob Dealer (USER_2) onto break without Bob's badge -> 403!
    const unauthorizedBreak = await call(dealerRotationsHandler, {
      method: 'POST',
      headers: await staffHeader(harness.db.tables.commander_staff[3]),
      body: {
        venue_id: VENUE_A,
        dealer_id: 'dlr-target',
        action: 'break',
      },
    });
    expect(unauthorizedBreak.statusCode).toBe(403);

    // Session checkout settling money requires guardCageSecondFactor & vacates ghost seats
    harness.db.tables.commander_members.push({
      id: MEMBER_1,
      venue_id: VENUE_A,
      user_id: USER_1,
      first_name: 'Checking',
      last_name: 'Out',
      membership_status: 'active',
    });
    harness.db.tables.commander_tables.push({
      id: 'tbl-checkout-2',
      venue_id: VENUE_A,
      table_number: 2,
      status: 'in_use',
      max_seats: 9,
    });
    harness.db.tables.commander_games.push({
      id: 'gm-checkout-1',
      venue_id: VENUE_A,
      table_id: 'tbl-checkout-2',
      game_type: 'nlh',
      stakes: '1/3',
      status: 'running',
      current_players: 1,
    });
    harness.db.tables.commander_seats.push({
      id: 'st-ghost-1',
      game_id: 'gm-checkout-1',
      seat_number: 4,
      player_id: USER_1,
      player_name: 'Checking Out',
      status: 'occupied',
    });
    harness.db.tables.commander_table_seats.push({
      id: 'ts-ghost-1',
      venue_id: VENUE_A,
      table_number: 2,
      seat_number: 4,
      member_id: MEMBER_1,
      player_name: 'Checking Out',
      status: 'occupied',
    });
    harness.db.tables.commander_player_sessions.push({
      id: 'ps-checkout-1',
      venue_id: VENUE_A,
      player_id: USER_1,
      member_id: MEMBER_1,
      status: 'active',
      total_buyin: 500,
      check_in_at: new Date(Date.now() - 3600_000).toISOString(),
    });

    harness.db.tables.staff_second_factor_policy = [{ scope: 'commander_cashier', enforce: true }];
    _resetStaffSecondFactorPolicyCacheForTests();
    const blockedCheckout = await call(sessionByIdHandler, {
      method: 'PATCH',
      query: { id: 'ps-checkout-1' },
      headers: await staffHeader(harness.db.tables.commander_staff[2]),
      body: { action: 'checkout' },
    });
    expect(blockedCheckout.statusCode).toBe(403);
    expect(blockedCheckout.body.error.code).toBe('SECOND_FACTOR_REQUIRED');
    expect(harness.db.tables.commander_seats[0].status).toBe('occupied');

    harness.db.tables.staff_second_factor_policy = [];
    _resetStaffSecondFactorPolicyCacheForTests();
    const okCheckout = await call(sessionByIdHandler, {
      method: 'PATCH',
      query: { id: 'ps-checkout-1' },
      headers: await staffHeader(harness.db.tables.commander_staff[2]),
      body: { action: 'checkout' },
    });
    expect(okCheckout.statusCode).toBe(200);
    expect(harness.db.tables.commander_seats[0].status).toBe('empty');
    expect(harness.db.tables.commander_table_seats[0].status).toBe('empty');
  });

  it('M-13 & M-14: enforces closed-day & 2FA on dealer add-time cash_at_table, and fails closed on null venue_id in balance & seat-preferences', async () => {
    harness.db.tables.commander_table_sessions.push({
      id: 'tsess-1',
      venue_id: VENUE_A,
      member_id: MEMBER_1,
      table_number: 1,
      seat_number: 1,
      status: 'active',
      time_allocated_minutes: 60,
      time_added_minutes: 0,
      started_at: new Date().toISOString(),
    });

    mockClosedBusinessDay = true;
    const closedAddTime = await call(dealerAddTimeHandler, {
      method: 'POST',
      query: { id: 'tsess-1' },
      headers: await staffHeader(harness.db.tables.commander_staff[1]),
      body: { minutes: 60, payment_method: 'cash_at_table', amount_charged: 15, idempotency_key: 'idem-add-1' },
    });
    expect(closedAddTime.statusCode).toBe(409);

    mockClosedBusinessDay = false;
    harness.db.tables.staff_second_factor_policy = [{ scope: 'commander_manager', enforce: true }];
    _resetStaffSecondFactorPolicyCacheForTests();
    const blockedCashAtTable = await call(dealerAddTimeHandler, {
      method: 'POST',
      query: { id: 'tsess-1' },
      headers: await staffHeader(harness.db.tables.commander_staff[0]),
      body: { minutes: 60, payment_method: 'cash_at_table', amount_charged: 15, idempotency_key: 'idem-add-1' },
    });
    expect(blockedCashAtTable.statusCode).toBe(403);
    expect(blockedCashAtTable.body.error.code).toBe('SECOND_FACTOR_REQUIRED');
    harness.db.tables.staff_second_factor_policy = [];
    _resetStaffSecondFactorPolicyCacheForTests();

    // M-14: Dealer (non-supervisor) refused on table balance; null venue_id fails closed
    harness.db.tables.commander_games.push({
      id: 'gm-bal-1',
      venue_id: VENUE_A,
      game_type: 'nlh',
      stakes: '1/3',
      status: 'running',
    });
    const dealerBal = await call(gameBalanceHandler, {
      method: 'POST',
      query: { id: 'gm-bal-1' },
      headers: await staffHeader(harness.db.tables.commander_staff[3]),
    });
    expect(dealerBal.statusCode).toBe(403);

    const nullVenueStaffToken = JSON.stringify(signStaffSession({
      id: 'mgr-null-venue',
      venue_id: null,
      role: 'manager',
      user_id: USER_1,
    }));
    const nullVenuePrefs = await call(seatPreferencesHandler, {
      method: 'GET',
      headers: { 'x-staff-session': nullVenueStaffToken },
    });
    expect([401, 403]).toContain(nullVenuePrefs.statusCode);
  });

  it('M-15: refuses unseated players on services/request & table-ratings, hides unpaired tablet staff controls, and injects action: bag_photo_proof', async () => {
    const unseatedAuth = makeBearerToken(USER_2);

    const unseatedService = await call(serviceRequestHandler, {
      method: 'POST',
      headers: { authorization: unseatedAuth },
      body: { venue_id: VENUE_A, request_type: 'food', table_number: 1, seat_number: 2 },
    });
    expect(unseatedService.statusCode).toBe(403);

    const anonTabletService = await call(serviceRequestHandler, {
      method: 'POST',
      body: { venue_id: VENUE_A, request_type: 'food', table_number: 1, seat_number: 2 },
    });
    expect([401, 403]).toContain(anonTabletService.statusCode);

    const unseatedRating = await call(tableRatingsHandler, {
      method: 'POST',
      headers: { authorization: unseatedAuth },
      body: {
        venue_id: VENUE_A,
        table_number: 1,
        action_level: 5,
        friendliness: 5,
        pace: 5,
      },
    });
    expect(unseatedRating.statusCode).toBe(403);

    // Verify ensureBagPhotoProofInit in pages/commander/tablet/[tableNumber].js injects explicit action: 'bag_photo_proof'
    const tabletPageSrc = readRepoFile('pages/commander/tablet/[tableNumber].js');
    const fnMatch = tabletPageSrc.match(/export function ensureBagPhotoProofInit[\s\S]*?\n\}/);
    expect(fnMatch).toBeTruthy();
    const ensureBagPhotoProofInit = new Function(
      `${fnMatch[0].replace(/^export\s+/, '')}; return ensureBagPhotoProofInit;`
    )();
    const fixedInit = ensureBagPhotoProofInit(
      '/api/commander/tournaments/t-1/bag-and-tag',
      {
        method: 'POST',
        body: JSON.stringify({ entry_id: 'e-1', bag_photo_data_url: 'data:image/jpeg;base64,AAAA' }),
      }
    );
    expect(JSON.parse(fixedInit.body).action).toBe('bag_photo_proof');
    expect(tabletPageSrc).toContain('canUseDealerTools && (');
  });

  it('M-16, L-02, L-04, L-05: verify-seat-ready never hangs on throw, provision-tables bounds max_seats 2..10, rate limits GETs, enforces referrer/token hygiene, and mints distinct status_tokens', async () => {
    // Force verify-seat-ready catch block to verify it always sends 500 JSON (never hangs!)
    const origFrom = harness.db.client.from;
    harness.db.client.from = () => {
      throw new Error('simulated_db_crash');
    };
    try {
      const crashRes = await call(waitlistVerifySeatReadyHandler, {
        method: 'POST',
        headers: await staffHeader(harness.db.tables.commander_staff[1]),
        body: { waitlist_id: 'wl-crash' },
      });
      expect(crashRes.statusCode).toBe(500);
      expect(crashRes.body).toMatchObject({ success: false });
    } finally {
      harness.db.client.from = origFrom;
    }

    // M-16: provision-tables bounds max_seats in 2..10
    const badMaxSeatsLow = await call(provisionTablesHandler, {
      method: 'POST',
      headers: await staffHeader(harness.db.tables.commander_staff[0]),
      body: { venue_id: VENUE_A, count: 2, max_seats: 1 },
    });
    expect(badMaxSeatsLow.statusCode).toBe(400);

    const badMaxSeatsHigh = await call(provisionTablesHandler, {
      method: 'POST',
      headers: await staffHeader(harness.db.tables.commander_staff[0]),
      body: { venue_id: VENUE_A, count: 2, max_seats: 99 },
    });
    expect(badMaxSeatsHigh.statusCode).toBe(400);

    // Path-2 owner audit safety: owner session via commander_subscriptions (user_id + venue_id, no commander_staff row)
    const ownerId = '44444444-4444-4444-8444-444444444444';
    const ownerBearer = makeBearerToken(ownerId, 'owner@example.com');
    harness.db.tables.poker_venues[0].claimed_by = ownerId;
    harness.db.tables.commander_subscriptions.push({
      id: 'sub-owner-1',
      venue_id: VENUE_A,
      owner_id: ownerId,
      status: 'active',
    });
    harness.db.tables.commander_tables.push({
      id: 'tbl-owner-edit',
      venue_id: VENUE_A,
      table_number: 7,
      table_name: 'Table 7',
      status: 'available',
      max_seats: 9,
    });
    const ownerSession = JSON.stringify(signStaffSession({
      user_id: ownerId,
      venue_id: VENUE_A,
      role: 'owner',
    }));
    const ownerPatchRes = await call(tableByIdHandler, {
      method: 'PATCH',
      query: { id: 'tbl-owner-edit' },
      headers: {
        'x-staff-session': ownerSession,
        authorization: ownerBearer,
      },
      body: { table_name: 'Feature Table 7' },
    });
    expect(ownerPatchRes.statusCode).toBe(200);
    for (const auditRow of harness.db.tables.commander_audit_logs) {
      expect(auditRow.staff_id).toBeNull();
    }

    // L-02: GET /api/games/[id] and GET /api/waitlist/[id] invoke LIMITS.read rate limit
    rateLimitCalls.length = 0;
    harness.db.tables.commander_games.push({
      id: 'gm-rl-1',
      venue_id: VENUE_A,
      game_type: 'nlh',
      stakes: '1/3',
      status: 'running',
    });
    await call(gameByIdHandler, { method: 'GET', query: { id: 'gm-rl-1' } });
    await call(waitlistByIdHandler, { method: 'GET', query: { id: '12345678-1234-4234-8234-123456789012' } });
    expect(rateLimitCalls.filter((c) => c.limit?.tier === 'read').length).toBeGreaterThanOrEqual(2);

    // L-04: Referrer & URL token hygiene on status/[id].js and check-in/[code].js
    const wlStatusPage = readRepoFile('pages/commander/waitlist/status/[id].js');
    const checkInPage = readRepoFile('pages/commander/check-in/[code].js');
    expect(wlStatusPage).toContain('name="referrer" content="no-referrer"');
    expect(wlStatusPage).toContain('window.history.replaceState');
    expect(checkInPage).toContain('name="referrer" content="no-referrer"');
    expect(checkInPage).toContain('window.history.replaceState');

    // L-05: waitlist/public-join.js mints distinct status_token per created entry
    const publicJoinSrc = readRepoFile('pages/api/waitlist/public-join.js');
    expect(publicJoinSrc).toContain('status_token: j.entry?.id ? signWaitlistSelfToken(j.entry.id) : null');
  });
});

// ─── GROUP 3: H-34..H-36, M-03, M-24..M-26, A5, B4 ──────────────────────────

describe('H-34 & M-24: Home Games Address Shield, Waitlist Promotion & Private Group Protections', () => {
  it('no guest confirmation unlocks the address', () => {
    const baseEvent = {
      id: 'ev-1',
      host_id: USER_1,
      address: '742 Evergreen Terrace, Apt 4B',
      location_notes: 'Gate code #4821',
      notes_for_attendees: 'Park in rear driveway',
    };

    // Unset address_visible_to -> defaults to 'approved'
    expect(mayReadHomeGameAddress(baseEvent, USER_2, { response: 'yes', is_confirmed: false })).toBe(false);
    expect(mayReadHomeGameAddress(baseEvent, USER_2, { response: 'yes', is_confirmed: true })).toBe(false);

    // Explicit 'rsvp' STILL requires is_confirmed === true!
    const rsvpEvent = { ...baseEvent, address_visible_to: 'rsvp' };
    expect(mayReadHomeGameAddress(rsvpEvent, USER_2, { response: 'yes', is_confirmed: false })).toBe(false);
    expect(mayReadHomeGameAddress(rsvpEvent, USER_2, { response: 'maybe', is_confirmed: true })).toBe(false);
    expect(mayReadHomeGameAddress(rsvpEvent, USER_2, { response: 'yes', is_confirmed: true })).toBe(false);

    const scrubbed = homeGameForViewer(rsvpEvent, USER_2, { response: 'yes', is_confirmed: false });
    expect(scrubbed.address).toBeNull();
    expect(scrubbed.location_notes).toBeNull();
    expect(scrubbed.notes_for_attendees).toBeNull();
  });

  it('only auto-promotes waitlist on cancel_and_promote when a confirmed yes seat was vacated, and promotes to pending confirmation under approved mode', async () => {
    const GAME_UUID = 'aaaaaaaa-1111-4111-8111-111111111111';
    const RSVP_UNCONF_UUID = 'bbbbbbbb-1111-4111-8111-111111111111';
    const RSVP_WAIT_UUID = 'cccccccc-1111-4111-8111-111111111111';
    const GROUP_UUID = 'dddddddd-1111-4111-8111-111111111111';
    harness.db.tables.commander_home_groups = [
      { id: GROUP_UUID, host_id: USER_1, name: 'Friday Home Game', is_private: true, requires_approval: true },
    ];
    harness.db.tables.commander_home_members = [
      { id: 'hm-1', group_id: GROUP_UUID, user_id: USER_1, role: 'owner', status: 'approved' },
      { id: 'hm-2', group_id: GROUP_UUID, user_id: USER_2, role: 'member', status: 'approved' },
      { id: 'hm-3', group_id: GROUP_UUID, user_id: USER_3, role: 'member', status: 'approved' },
    ];
    harness.db.tables.commander_home_games = [
      {
        id: GAME_UUID,
        group_id: GROUP_UUID,
        host_id: USER_1,
        title: 'Home Cash Night',
        status: 'scheduled',
        max_players: 2,
        rsvp_yes: 1,
        waitlist_count: 1,
        address_visible_to: 'approved',
      },
    ];
    harness.db.tables.commander_home_rsvps = [
      // Unconfirmed yes RSVP cancelling must NOT promote waitlist!
      { id: RSVP_UNCONF_UUID, game_id: GAME_UUID, user_id: USER_2, response: 'yes', is_confirmed: false, created_at: '2026-12-25T10:00:00Z' },
      { id: RSVP_WAIT_UUID, game_id: GAME_UUID, user_id: USER_3, response: 'waitlist', is_confirmed: false, waitlist_position: 1, created_at: '2026-12-25T11:00:00Z' },
    ];

    // The live trigger owns promotion in the same transaction. Simulate
    // that boundary so a second application write is detected, including
    // when another player is waiting behind the promoted player.
    const from = harness.db.client.from;
    harness.db.client.from = name => {
      const builder = from(name);
      if (name !== 'commander_home_rsvps') return builder;
      const update = builder.update;
      builder.update = patch => {
        const target = harness.db.tables.commander_home_rsvps[0];
        const vacated = target.response === 'yes' && target.is_confirmed === true;
        const write = update(patch);
        const single = write.maybeSingle;
        write.maybeSingle = async () => {
          const result = await single();
          if (vacated && result.data && patch.response === 'no') {
            const candidate = harness.db.tables.commander_home_rsvps.find(row => row.response === 'waitlist');
            Object.assign(candidate, { response: 'yes', is_confirmed: false });
          }
          return result;
        };
        return write;
      };
      return builder;
    };

    const unconfCancel = await call(recurringHomeGamesHandler, {
      method: 'POST',
      headers: { authorization: makeBearerToken(USER_2) },
      body: { action: 'cancel_and_promote', game_id: GAME_UUID, rsvp_id: RSVP_UNCONF_UUID },
    });
    expect(unconfCancel.statusCode).toBe(200);
    const waitRowAfterUnconf = harness.db.tables.commander_home_rsvps.find((r) => r.id === RSVP_WAIT_UUID);
    expect(waitRowAfterUnconf.response).toBe('waitlist');

    // Now seat USER_2 as a confirmed 'yes' player and cancel -> promotes USER_3 with is_confirmed: false (pending host approval)!
    const u2Row = harness.db.tables.commander_home_rsvps.find((r) => r.id === RSVP_UNCONF_UUID);
    u2Row.response = 'yes';
    u2Row.is_confirmed = true;

    const confCancel = await call(recurringHomeGamesHandler, {
      method: 'POST',
      headers: { authorization: makeBearerToken(USER_2) },
      body: { action: 'cancel_and_promote', game_id: GAME_UUID, rsvp_id: RSVP_UNCONF_UUID },
    });
    expect(confCancel.statusCode).toBe(200);
    expect(confCancel.body.data.promotion_managed_by_database).toBe(true);
    expect(JSON.stringify(confCancel.body)).not.toContain(RSVP_WAIT_UUID);
    const changes = harness.db.writes.filter(row => row.table === 'commander_home_rsvps');
    expect(changes.map(row => row.payload.response)).toEqual(['no', 'no']);
    const promotedRow = harness.db.tables.commander_home_rsvps.find((r) => r.id === RSVP_WAIT_UUID);
    expect(promotedRow.response).toBe('yes');
    expect(promotedRow.is_confirmed).toBe(false);
  });

  it('M-24: redacts private host-only RSVP messages from non-hosts and blocks non-members from private home-game reviews', async () => {
    harness.db.tables.commander_home_groups = [
      { id: 'grp-priv', owner_id: USER_1, host_id: USER_1, name: 'Private Club', is_private: true },
    ];
    harness.db.tables.commander_home_members = [
      { id: 'hm-host', group_id: 'grp-priv', user_id: USER_1, role: 'owner', status: 'approved' },
      { id: 'hm-peer', group_id: 'grp-priv', user_id: USER_2, role: 'member', status: 'approved' },
    ];
    harness.db.tables.commander_home_games = [
      { id: 'ev-priv', group_id: 'grp-priv', host_id: USER_1, title: 'Secret Game', status: 'completed', address_visible_to: 'approved' },
    ];
    harness.db.tables.commander_home_rsvps = [
      { id: 'rv-1', game_id: 'ev-priv', user_id: USER_1, response: 'yes', is_confirmed: true, message: 'Host note' },
      { id: 'rv-2', game_id: 'ev-priv', user_id: USER_3, response: 'yes', is_confirmed: true, message: 'SECRET_HOST_ONLY_DM_TO_HOST' },
    ];

    const peerView = await call(homeEventByIdHandler, {
      method: 'GET',
      query: { id: 'ev-priv' },
      headers: { authorization: makeBearerToken(USER_2) },
    });
    expect(peerView.statusCode).toBe(200);
    expect(JSON.stringify(peerView.body)).not.toContain('SECRET_HOST_ONLY_DM_TO_HOST');

    // Outsider USER_3 (not an approved member of grp-priv) cannot read private event reviews
    const outsiderReviews = await call(homeEventReviewsHandler, {
      method: 'GET',
      query: { id: 'ev-priv' },
      headers: { authorization: makeBearerToken(USER_3) },
    });
    expect(outsiderReviews.statusCode).toBe(403);
  });
});

describe('H-35: TV Pairing poll_secret Hijack Protection & Display Reconnect Backdoor Prevention', () => {
  it('requires poll_secret to collect claimed /tv device_credential and leaves pair_code intact when an attacker polls without poll_secret', async () => {
    // 1. TV on /tv announces 6-char code K7M9P2
    const announceRes = await call(displaysPairHandler, {
      method: 'POST',
      headers: { host: 'commander.smarter.poker', 'x-forwarded-proto': 'https' },
      body: {
        action: 'announce',
        source: 'tv_short',
        preferred_code: 'K7M9P2',
        preferred_device_id: 'tv-k7m9p2',
      },
    });
    expect(announceRes.statusCode).toBe(201);
    const pollSecret = announceRes.body.data.poll_secret;
    expect(typeof pollSecret).toBe('string');
    expect(pollSecret.length).toBeGreaterThanOrEqual(32);
    expect(String([].concat(announceRes.getHeader('Set-Cookie') || [])[0])).toContain('HttpOnly');

    // 2. Staff claims K7M9P2 for VENUE_A
    const claimRes = await call(displaysPairHandler, {
      method: 'POST',
      headers: await staffHeader(harness.db.tables.commander_staff[0]),
      body: {
        action: 'claim',
        code: 'K7M9P2',
        venue_id: VENUE_A,
        display_mode: 'waitlist',
      },
    });
    expect(claimRes.statusCode).toBe(200);

    // 3. Remote attacker guesses/polls GET ?code=K7M9P2&device_id=tv-k7m9p2 WITHOUT poll_secret -> 403 INVALID_POLL_SECRET!
    const attackerPoll = await call(displaysPairHandler, {
      method: 'GET',
      query: { code: 'K7M9P2', device_id: 'tv-k7m9p2' },
    });
    expect(attackerPoll.statusCode).toBe(403);
    expect(attackerPoll.body.error.code).toBe('INVALID_POLL_SECRET');
    expect(attackerPoll.body.data?.device_credential).toBeUndefined();

    // 4. Legitimate TV polls with its x-tv-poll-secret -> 200 paired + valid device_credential!
    const legitTvPoll = await call(displaysPairHandler, {
      method: 'GET',
      query: { code: 'K7M9P2', device_id: 'tv-k7m9p2' },
      headers: { 'x-tv-poll-secret': pollSecret },
    });
    expect(legitTvPoll.statusCode).toBe(200);
    expect(legitTvPoll.body.data.paired).toBe(true);
    const checked = await checkDeviceCredential(legitTvPoll.body.data.device_credential, harness.client());
    expect(checked.error).toBeUndefined();
  });

  it('refuses raw body.config.telemetry.reconnect writes and year-2099 reconnect.at backdoor timestamps on PATCH /api/displays/[deviceId]/config', async () => {
    harness.db.tables.commander_table_displays.push({
      id: 'disp-wall-1',
      venue_id: VENUE_A,
      device_id: 'tv-wall-secure',
      device_name: 'Lobby TV',
      device_type: 'tv',
      display_mode: 'waitlist',
      rotation_screens: ['waitlist'],
      rotation_interval: 30,
      config: {
        telemetry: {
          fps: 60,
          reconnect: { h: 'a'.repeat(64), at: new Date().toISOString() },
        },
      },
    });

    // Staff GET strips telemetry.reconnect hash
    const staffGet = await call(displayConfigHandler, {
      method: 'GET',
      query: { deviceId: 'tv-wall-secure' },
      headers: await staffHeader(harness.db.tables.commander_staff[0]),
    });
    expect(staffGet.statusCode).toBe(200);
    expect(staffGet.body.data.display.config?.telemetry?.reconnect).toBeUndefined();

    // Year-2099 persistent reconnect backdoor rejected with 400
    const year2099Patch = await call(displayConfigHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-wall-secure' },
      headers: await staffHeader(harness.db.tables.commander_staff[0]),
      body: {
        config: {
          telemetry: {
            reconnect: { h: 'b'.repeat(64), at: '2099-01-01T00:00:00.000Z' },
          },
        },
      },
    });
    expect(year2099Patch.statusCode).toBe(400);

    // Current-timestamp forged reconnect hash injection ALSO rejected with 400!
    const forgedNowPatch = await call(displayConfigHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-wall-secure' },
      headers: await staffHeader(harness.db.tables.commander_staff[0]),
      body: {
        config: {
          telemetry: {
            reconnect: { h: 'c'.repeat(64), at: new Date().toISOString() },
          },
        },
      },
    });
    expect(forgedNowPatch.statusCode).toBe(400);
    expect(harness.db.tables.commander_table_displays[0].config.telemetry.reconnect.h).toBe('a'.repeat(64));
  });
});

describe('H-36: Squad Wildcard Rejection, EOD Digest SMS Budget & Self-Only Test Push', () => {
  it('rejects % and _ wildcards on squads/join/[code], enforces durable guess budget, and requires member auth for private squads', async () => {
    expect(normalizeSquadInviteCode('%%%%%%')).toBeNull();
    expect(normalizeSquadInviteCode('ABCD_1')).toBeNull();
    expect(normalizeSquadInviteCode('SQUAD-2026')).toBe('SQUAD-2026');

    harness.db.tables.commander_waitlist_groups = [
      {
        id: 'sq-priv-1',
        venue_id: VENUE_A,
        name: 'Private Sharks',
        game_type: 'nlh',
        stakes: '2/5',
        invite_code: 'SHARK-99',
        is_private: true,
        group_status: 'forming',
        leader_id: USER_1,
      },
    ];
    harness.db.tables.commander_waitlist_group_members = [];

    const wildcardRes = await call(squadJoinByCodeHandler, {
      method: 'GET',
      query: { code: '%SHARK%' },
    });
    expect(wildcardRes.statusCode).toBe(400);
    expect(wildcardRes.body.error.code).toBe('INVALID_INVITE_CODE');

    // Private squad GET without auth -> 401/403 across both join/[code] and squads/[id]
    const anonPrivateByCode = await call(squadJoinByCodeHandler, {
      method: 'GET',
      query: { code: 'SHARK-99' },
    });
    expect([401, 403]).toContain(anonPrivateByCode.statusCode);

    // Non-member GET on squads/[id] strips invite_code & member PII so the World Hub join screen renders without leaking secrets
    const outsiderPrivateById = await call(squadByIdHandler, {
      method: 'GET',
      query: { id: 'sq-priv-1' },
      headers: { authorization: makeBearerToken(USER_2) },
    });
    expect(outsiderPrivateById.statusCode).toBe(200);
    expect(outsiderPrivateById.body.data.squad.invite_code).toBeUndefined();
    expect(JSON.stringify(outsiderPrivateById.body)).not.toContain('SHARK-99');

    // Durable fn_rate_limit_hit outage fails closed 503
    limiter.down = true;
    const limiterDownRes = await call(squadJoinByCodeHandler, {
      method: 'GET',
      query: { code: 'SHARK-99' },
    });
    expect(limiterDownRes.statusCode).toBe(503);
  });

  it('enforces suppression + durable fn_rate_limit_hit SMS budget on notifications/eod-digest and blocks arbitrary member_id on notifications/test-push', async () => {
    // Suppressed destination phone refused on EOD digest SMS
    harness.db.rpcHandlers.fn_sms_number_is_suppressed = ({ p_phone }) => ({
      data: p_phone === '+15125550999',
      error: null,
    });
    const suppressedDigest = await call(eodDigestHandler, {
      method: 'POST',
      headers: await staffHeader(harness.db.tables.commander_staff[0]),
      body: {
        venue_id: VENUE_A,
        summary: { time_revenue: 500 },
        recipients: ['+15125550999'],
      },
    });
    expect([400, 422, 200]).toContain(suppressedDigest.statusCode);
    expect(sentTwilioTexts).toHaveLength(0);

    // When durable limiter is down, EOD digest SMS fails closed 503
    limiter.down = true;
    const downDigest = await call(eodDigestHandler, {
      method: 'POST',
      headers: await staffHeader(harness.db.tables.commander_staff[0]),
      body: {
        venue_id: VENUE_A,
        summary: { time_revenue: 500 },
        recipients: ['+15125550888'],
      },
    });
    expect(downDigest.statusCode).toBe(503);
    limiter.down = false;

    // test-push rejects arbitrary req.body.member_id targeting with 403 FORBIDDEN_MEMBER_TARGET
    const targetOtherMember = await call(testPushHandler, {
      method: 'POST',
      headers: await staffHeader(harness.db.tables.commander_staff[0]),
      body: {
        venue_id: VENUE_A,
        member_id: MEMBER_2,
      },
    });
    expect(targetOtherMember.statusCode).toBe(403);
    expect(targetOtherMember.body.error.code).toBe('FORBIDDEN_MEMBER_TARGET');
    expect(sentWebPushes).toHaveLength(0);
  });
});

describe('M-03 & A5: Twilio Pre-Rate-Limit Signature, Per-From Rate Bucketing, Indexed RPC & Multi-Tenant Routing', () => {
  const INBOUND_URL = 'https://commander.smarter.poker/api/commander/webhooks/twilio/inbound';
  const REPLY_URL = 'https://commander.smarter.poker/api/commander/waitlist/sms-reply';

  it('verifies X-Twilio-Signature BEFORE rate limiting and buckets post-signature rate limits by From phone (never Twilio shared egress IP)', async () => {
    rateLimitCalls.length = 0;

    // Spoofed unsigned request is rejected 403 BEFORE applyRateLimit is ever touched!
    const spoofed = await call(waitlistSmsReplyHandler, {
      method: 'POST',
      url: '/api/commander/waitlist/sms-reply',
      headers: { host: 'commander.smarter.poker', 'x-forwarded-proto': 'https' },
      body: { From: '+15125550111', Body: 'STATUS' },
    });
    expect(spoofed.statusCode).toBe(403);
    expect(rateLimitCalls).toHaveLength(0);

    // Two different patrons texting through the SAME Twilio egress IP get distinct twilio-from:<last10> rate-limit keys!
    installPhoneLookupRpc(harness.db);
    for (const from of ['+15125550111', '+15125550222']) {
      const body = { From: from, Body: 'STATUS', MessageSid: 'SM1' };
      const res = await call(twilioInboundHandler, {
        method: 'POST',
        url: '/api/commander/webhooks/twilio/inbound',
        headers: {
          host: 'commander.smarter.poker',
          'x-forwarded-proto': 'https',
          'x-real-ip': '54.172.60.1',
          'x-twilio-signature': signTwilio(INBOUND_URL, body),
        },
        body,
      });
      expect(res.statusCode).toBe(200);
    }
    expect(rateLimitCalls.map((c) => c.realIp)).toEqual([
      'twilio-from:5125550111',
      'twilio-from:5125550222',
    ]);
  });

  it('uses commander_lookup_phone_last10 RPC and prompts for @ClubCode instead of leaking or mutating across multiple venues', async () => {
    const rpcCalls = installPhoneLookupRpc(harness.db);

    // Patron +15125550777 is on active waitlists at BOTH Venue A (12) and Venue B (34)!
    harness.db.tables.commander_waitlist.push(
      {
        id: 'wl-venue-a',
        venue_id: VENUE_A,
        player_name: 'Multi Club Pat',
        player_phone: '+15125550777',
        game_type: 'nlh',
        stakes: '1/2',
        status: 'called',
        position: 1,
        notes: '',
        created_at: new Date().toISOString(),
      },
      {
        id: 'wl-venue-b',
        venue_id: VENUE_B,
        player_name: 'Multi Club Pat',
        player_phone: '+15125550777',
        game_type: 'plo',
        stakes: '2/5',
        status: 'called',
        position: 1,
        notes: '',
        created_at: new Date().toISOString(),
      }
    );
    harness.db.tables.commander_games.push(
      { id: 'ga-1', venue_id: VENUE_A, game_type: 'nlh', stakes: '1/2', status: 'running' },
      { id: 'gb-1', venue_id: VENUE_B, game_type: 'plo', stakes: '2/5', status: 'running' }
    );

    // 1. Ambiguous LEAVE without To-mapping or @ClubCode -> asks for @ClubCode and cancels NEITHER club!
    const ambigLeaveBody = { From: '+15125550777', Body: 'LEAVE', MessageSid: 'SM2' };
    const ambigRes = await call(twilioInboundHandler, {
      method: 'POST',
      url: '/api/commander/webhooks/twilio/inbound',
      headers: {
        host: 'commander.smarter.poker',
        'x-forwarded-proto': 'https',
        'x-twilio-signature': signTwilio(INBOUND_URL, ambigLeaveBody),
      },
      body: ambigLeaveBody,
    });
    expect(ambigRes.statusCode).toBe(200);
    expect(String(ambigRes.body)).toMatch(/@(?:&lt;ClubCode&gt;|<ClubCode>|CLUBCODE)/);
    expect(rpcCalls.length).toBeGreaterThanOrEqual(1);
    expect(harness.db.tables.commander_waitlist.every((w) => w.status === 'called')).toBe(true);

    // 2. Ambiguous CANCEL on waitlist/sms-reply ALSO asks for @ClubCode without mutating either club!
    const ambigReplyBody = { From: '+15125550777', Body: 'CANCEL', MessageSid: 'SM3' };
    const ambigReplyRes = await call(waitlistSmsReplyHandler, {
      method: 'POST',
      url: '/api/commander/waitlist/sms-reply',
      headers: {
        host: 'commander.smarter.poker',
        'x-forwarded-proto': 'https',
        'x-twilio-signature': signTwilio(REPLY_URL, ambigReplyBody),
      },
      body: ambigReplyBody,
    });
    expect(ambigReplyRes.statusCode).toBe(200);
    expect(String(ambigReplyRes.body)).toMatch(/@(?:&lt;ClubCode&gt;|<ClubCode>|CLUBCODE)/);
    expect(harness.db.tables.commander_waitlist.every((w) => w.status === 'called')).toBe(true);

    // 3. Explicit club prefix "@dallas-poker-club LEAVE" deterministically cancels ONLY Venue B (34), leaving Venue A untouched!
    const scopedBody = { From: '+15125550777', Body: '@dallas-poker-club LEAVE', MessageSid: 'SM4' };
    const scopedRes = await call(twilioInboundHandler, {
      method: 'POST',
      url: '/api/commander/webhooks/twilio/inbound',
      headers: {
        host: 'commander.smarter.poker',
        'x-forwarded-proto': 'https',
        'x-twilio-signature': signTwilio(INBOUND_URL, scopedBody),
      },
      body: scopedBody,
    });
    expect(scopedRes.statusCode).toBe(200);
    expect(harness.db.tables.commander_waitlist.find((w) => w.id === 'wl-venue-b').status).toBe('removed');
    expect(harness.db.tables.commander_waitlist.find((w) => w.id === 'wl-venue-a').status).toBe('called');

    // 4. Unknown brand-new phone sending "JOIN 2/5 PLO" in a multi-tenant (2-venue) deployment without To-mapping or @ClubCode
    // NEVER joins a random club's game — prompts for @ClubCode!
    const unknownJoinBody = { From: '+15125559999', Body: 'JOIN 2/5 PLO', MessageSid: 'SM5' };
    const unknownJoinRes = await call(twilioInboundHandler, {
      method: 'POST',
      url: '/api/commander/webhooks/twilio/inbound',
      headers: {
        host: 'commander.smarter.poker',
        'x-forwarded-proto': 'https',
        'x-twilio-signature': signTwilio(INBOUND_URL, unknownJoinBody),
      },
      body: unknownJoinBody,
    });
    expect(unknownJoinRes.statusCode).toBe(200);
    expect(String(unknownJoinRes.body)).toContain('@CLUBCODE');
    expect(harness.db.tables.commander_waitlist.some((w) => w.player_phone === '+15125559999')).toBe(false);
  });
});

describe('M-25, M-26 & B4: Streaming SSRF/Delay, Public Leagues/ETag, Verified Reviews, Hourly SMS Cap & Avatar Bounds', () => {
  it('M-25: blocks private DNS resolutions, pins public IP with redirect: error, strips overlay stream secrets, and suppresses live seats during delayed streams', async () => {
    // 1. Private DNS resolution blocked before fetch
    const privateFetch = vi.fn();
    const blockedHealth = await inspectSingleStreamHealth(
      {
        table_id: 'tbl-1',
        table_number: 1,
        status: 'live',
        overlay_config: { watchUrl: 'https://stream.example.com/live' },
      },
      {
        env: {},
        fetchImpl: privateFetch,
        lookupImpl: async () => [{ address: '169.254.169.254', family: 4 }],
      }
    );
    expect(blockedHealth.reachable).toBe(false);
    expect(privateFetch).not.toHaveBeenCalled();

    // 2. Public DNS resolution pins resolved IP & passes redirect: 'error'
    let seenOptions = null;
    const publicFetch = vi.fn(async (_url, opts) => {
      seenOptions = opts;
      return { ok: true, status: 200, redirected: false };
    });
    const okHealth = await inspectSingleStreamHealth(
      {
        table_id: 'tbl-1',
        table_number: 1,
        status: 'live',
        overlay_config: { watchUrl: 'https://stream.example.com/live' },
      },
      {
        env: {},
        fetchImpl: publicFetch,
        lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
      }
    );
    expect(okHealth.reachable).toBe(true);
    expect(seenOptions.redirect).toBe('error');
    expect(seenOptions.headers['x-pinned-ip']).toBe('93.184.216.34');

    // 3. stripOverlaySecrets strips stream_key, rtmp_url, srt://, access_token
    const cleanedOverlay = stripOverlaySecrets({
      streamTitle: 'Main Feature Table',
      showChipCounts: true,
      stream_key: 'live_secret_key_123',
      rtmpUrl: 'rtmps://a.rtmp.youtube.com/live2/secret',
      backupFeed: 'srt://ingest.example.com:9000',
      nested: { access_token: 'tok_secret', overlayTheme: 'dark' },
    });
    expect(cleanedOverlay).toEqual({
      streamTitle: 'Main Feature Table',
      showChipCounts: true,
      nested: { overlayTheme: 'dark' },
    });

    // 4. Delayed stream (delay_minutes: 15) suppresses real-time seats; 0-delay stream exposes aliases
    const delayedPayload = sanitizePublicStreamTablePayload({
      venue: { id: VENUE_A, name: 'Austin Card House' },
      table: { table_number: 1, max_seats: 9, status: 'in_use' },
      stream: { status: 'live', delay_minutes: 15, overlay_config: {} },
      seatRows: [{ seat_number: 1, player_name: 'Phil Ivey', status: 'occupied' }],
    });
    expect(delayedPayload.table.seats).toEqual([]);
    expect(delayedPayload.stream.roster_suppressed_for_delay).toBe(true);

    const zeroDelayPayload = sanitizePublicStreamTablePayload({
      venue: { id: VENUE_A, name: 'Austin Card House' },
      table: { table_number: 1, max_seats: 9, status: 'in_use' },
      stream: { status: 'live', delay_minutes: 0, overlay_config: {} },
      seatRows: [{ seat_number: 1, player_name: 'Phil Ivey', status: 'occupied' }],
    });
    expect(zeroDelayPayload.table.seats).toHaveLength(1);
    expect(zeroDelayPayload.stream.roster_suppressed_for_delay).toBe(false);
  });

  it('M-25 & B4: filters out non-public leagues and serves weak ETag + 304 Not Modified on public/venue-offerings', async () => {
    harness.db.tables.commander_leagues = [
      { id: 'lg-pub', venue_id: VENUE_A, name: 'Public Summer League', status: 'active', is_public: true, scoring_config: {} },
      { id: 'lg-priv', venue_id: VENUE_A, name: 'Secret Staff League', status: 'active', is_public: false, scoring_config: {} },
    ];
    harness.db.tables.commander_promotions = [];
    harness.db.tables.commander_tournaments = [];
    harness.db.tables.commander_high_hands = [];

    const firstRes = await call(publicVenueOfferingsHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A) },
    });
    expect(firstRes.statusCode).toBe(200);
    expect(JSON.stringify(firstRes.body)).toContain('Public Summer League');
    expect(JSON.stringify(firstRes.body)).not.toContain('Secret Staff League');
    expect(String(firstRes.getHeader('Cache-Control'))).toContain('s-maxage=15, stale-while-revalidate=30');

    const etag = firstRes.getHeader('ETag');
    expect(String(etag)).toMatch(/^W\/"/);

    const secondRes = await call(publicVenueOfferingsHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A) },
      headers: { 'if-none-match': etag },
    });
    expect(secondRes.statusCode).toBe(304);
  });

  it('M-26: requires verified venue visit history on venues/[id]/reviews, enforces durable hourly venue SMS cap on notifications/send, and validates https:// avatar_url + payload bounds', async () => {
    // 1. User with ZERO visit history at VENUE_A cannot review or mutate poker_venues.trust_score
    const driveByReview = await call(venueReviewsHandler, {
      method: 'POST',
      query: { id: String(VENUE_A) },
      headers: { authorization: makeBearerToken(USER_3) },
      body: {
        overall_rating: 1,
        review_text: 'Never visited, trying to tank competitor score!',
      },
    });
    expect(driveByReview.statusCode).toBe(403);
    expect(driveByReview.body.error.code).toBe('VERIFIED_VISIT_REQUIRED');

    // 2. Broadcast SMS on notifications/send enforces durable Postgres fn_rate_limit_hit hourly venue SMS cap
    harness.db.tables.commander_waitlist.push({
      id: 'wl-bcast-1',
      venue_id: VENUE_A,
      player_id: USER_1,
      player_phone: '+15125550111',
      game_type: 'nlh',
      stakes: '1/3',
      status: 'waiting',
      position: 1,
    });
    limiter.down = true;
    const bcastLimiterDown = await call(notificationsSendHandler, {
      method: 'POST',
      headers: await staffHeader(harness.db.tables.commander_staff[0]),
      body: {
        venue_id: VENUE_A,
        type: 'announcement',
        target: 'waitlist',
        channels: ['sms'],
        message: 'New 2/5 PLO game starting now!',
      },
    });
    expect(bcastLimiterDown.statusCode).toBe(503);
    expect(sentTwilioTexts).toHaveLength(0);
    limiter.down = false;

    // 3. Avatar URL & payload bounds in marketplace/dealers.js and profile/index.js
    expect(isSafeDealerAvatar('https://cdn.smarter.poker/avatars/dealer1.png')).toBe(true);
    expect(isSafeDealerAvatar('http://cdn.smarter.poker/avatars/insecure.png')).toBe(false);
    expect(isSafeDealerAvatar('javascript:alert(1)')).toBe(false);
    expect(isSafeDealerAvatar('https://127.0.0.1/internal.png')).toBe(false);
    expect(isSafeProfileAvatar('https://169.254.169.254/latest/meta-data')).toBe(false);
    expect(isSafeProfileAvatar('https://avatars.smarter.poker/u1.webp')).toBe(true);

    const badAvatarDealer = await call(marketplaceDealersHandler, {
      method: 'POST',
      headers: await staffHeader(harness.db.tables.commander_staff[0]),
      body: {
        name: 'Jane Dealer',
        service_area: ['Austin'],
        games_offered: ['NLH', 'PLO'],
        avatar_url: 'http://evil.example.com/pixel.png',
      },
    });
    expect(badAvatarDealer.statusCode).toBe(400);
    expect(badAvatarDealer.body.error.code).toBe('INVALID_AVATAR_URL');

    const hugePayloadVerdict = validateDealerMarketplacePayload({
      name: 'Oversized',
      service_area: ['Austin'],
      games_offered: ['NLH'],
      bio: 'x'.repeat(9000),
    });
    expect(hugePayloadVerdict.ok).toBe(false);
  });
});
