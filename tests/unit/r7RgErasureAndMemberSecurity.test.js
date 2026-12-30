/**
 * Round 7 Slice R7-1 — Responsible Gaming, Lawful Erasure, Kiosk/Comp/Search/Offline/Wallet
 * Security & Swallowed Supabase Error Regression Suite.
 *
 * Uses REAL `auth.js` signed staff sessions (`w2cHarness`) and real in-memory DB fakes
 * (including `createMaxRowsSupabase` 1,000-row PostgREST ceiling enforcement).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { createMaxRowsSupabase } from '../helpers/maxRowsSupabaseFake';
import { compLiabilityAging } from './helpers/cmdRpcHarness';
import {
  scanSwallowedSupabaseErrors,
  scanSwallowedSupabaseErrorsInSource,
} from '../../scripts/scan-swallowed-supabase-errors.mjs';

const ROOT = join(__dirname, '..', '..');

const customDbState = vi.hoisted(() => ({
  overrideClient: null,
  webPushCalls: [],
  webPushConfigured: true,
  blockedAlerts: [],
}));

const dynamicClient = new Proxy({}, {
  get: (_t, prop) => (customDbState.overrideClient || harness.client())[prop],
});

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => dynamicClient,
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => dynamicClient,
}));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {} },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAudit: vi.fn(async () => null),
  logAction: vi.fn(async () => null),
  AuditActions: {},
}));
vi.mock('../../src/lib/commander/webPushSender', () => ({
  isWebPushConfigured: () => customDbState.webPushConfigured,
  sendWebPushToPlayer: vi.fn(async (_sb, args) => {
    customDbState.webPushCalls.push(args);
    return { sent: 1 };
  }),
}));
vi.mock('../../src/lib/commander/blockedScanAlert', () => ({
  emitBlockedScanSecurityAlert: vi.fn(async (_sb, args) => {
    customDbState.blockedAlerts.push(args);
    return { ok: true };
  }),
}));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 4 }),
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 4,
  clearVenueRolloverCache: () => {},
  clearVenueTimeZoneCache: () => {},
}));

const {
  exclusionAppliesToVenue,
  checkPlayerSelfExclusion,
  getExcludedPlayerIdsForVenue,
  evaluateMemberSelfExclusionNotes,
} = await import('../../src/lib/commander/selfExclusionGuard.js');
const {
  lookupVenueMemberByScan,
  extractRevokedQrCodesFromMember,
  checkMemberScanEligibility,
} = await import('../../src/lib/commander/memberQrLookup.js');
const {
  createMemberPassToken,
  verifyMemberPassToken,
} = await import('../../src/lib/commander/memberPassToken.js');
const { mintMobilePassToken } = await import('../../src/lib/commander/mobilePassToken.js');
const {
  saveOfflineQrSnapshot,
  lookupOfflineQr,
  clearOfflineQrCache,
} = await import('../../src/lib/commander/offlineQrCache.js');
const { signStaffSession } = await import('../../src/lib/commander/auth.js');

const { default: exclusionHandler } = await import('../../pages/api/responsible-gaming/exclusion.js');
const {
  default: lawfulErasureHandler,
  REDACTED_MEMBER_FIELDS,
} = await import('../../pages/api/compliance/lawful-erasure.js');
const { default: kioskAccountHandler } = await import('../../pages/api/kiosk/account.js');
const { default: compsExpiryHandler } = await import('../../pages/api/comps/expiry.js');
const { default: memberSearchHandler } = await import('../../pages/api/members/search.js');
const { default: offlineCacheHandler } = await import('../../pages/api/members/offline-cache.js');
const { default: walletPassHandler } = await import('../../pages/api/members/wallet-pass.js');
const { default: profilesSearchHandler } = await import('../../pages/api/members/profiles-search.js');

const VENUE_ID = 12;
const OTHER_VENUE = 99;
const OWNER_STAFF_ID = '11111111-1111-4111-8111-111111111101';
const OWNER_PROFILE_ID = '99999999-9999-4999-8999-999999999901';
const MANAGER_ID = '11111111-1111-4111-8111-111111111102';
const CASHIER_ID = '11111111-1111-4111-8111-111111111103';
const FLOOR_ID = '11111111-1111-4111-8111-111111111104';
const DEALER_ID = '11111111-1111-4111-8111-111111111105';
const SECURITY_ID = '11111111-1111-4111-8111-111111111106';
const BRUSH_ID = '11111111-1111-4111-8111-111111111107';
const OTHER_OWNER_ID = '11111111-1111-4111-8111-111111111199';

const OWNER = staffRow(OWNER_STAFF_ID, VENUE_ID, 'owner', { pin: '9911' });
const MANAGER = staffRow(MANAGER_ID, VENUE_ID, 'manager', { pin: '3333' });
const CASHIER = staffRow(CASHIER_ID, VENUE_ID, 'cashier');
const FLOOR = staffRow(FLOOR_ID, VENUE_ID, 'floor');
const DEALER = staffRow(DEALER_ID, VENUE_ID, 'dealer');
const SECURITY = staffRow(SECURITY_ID, VENUE_ID, 'security');
const BRUSH = staffRow(BRUSH_ID, VENUE_ID, 'brush');
const OTHER_OWNER = staffRow(OTHER_OWNER_ID, OTHER_VENUE, 'owner', { pin: '8811' });

const MEMBER_1 = '22222222-2222-4222-8222-222222222201';
const MEMBER_2 = '22222222-2222-4222-8222-222222222202';
const USER_1 = '33333333-3333-4333-8333-333333333301';
const USER_2 = '33333333-3333-4333-8333-333333333302';

function seedDb(extra = {}) {
  customDbState.overrideClient = null;
  customDbState.webPushCalls = [];
  customDbState.webPushConfigured = true;
  customDbState.blockedAlerts = [];

  const db = harness.reset({
    commander_staff: [OWNER, MANAGER, CASHIER, FLOOR, DEALER, SECURITY, BRUSH, OTHER_OWNER],
    poker_venues: [
      { id: VENUE_ID, name: 'Club Twelve', timezone: 'America/Chicago' },
      { id: OTHER_VENUE, name: 'Club Ninety Nine', timezone: 'America/Chicago' },
    ],
    commander_venue_settings: [
      {
        venue_id: VENUE_ID,
        room_open: true,
        desk_customization: {
          comp_expiry_policy: { comp_expiry_days: 90, comp_expiry_warning_days: 14 },
          tc_config: { member_card_theme: 'light' },
        },
      },
    ],
    commander_members: [],
    commander_self_exclusions: [],
    commander_member_invites: [],
    commander_player_preferences: [],
    commander_notifications: [],
    commander_member_comp_log: [],
    commander_checkins: [],
    commander_table_sessions: [],
    commander_comp_transactions: [],
    commander_time_purchases: [],
    commander_audit_logs: [],
    commander_subscriptions: [],
    profiles: [],
    ...extra,
  });

  installPinLimiter(db);
  db.rpcHandlers.fn_commander_comp_liability_aging = (args) => compLiabilityAging(db, args);
  db.rpcHandlers.commander_member_play_rewards = () => ({ data: { points: 50, hours: 5, tier: 'Silver' }, error: null });

  // Support .overlaps(), .not(), and ilike inside .or() on memoryDb
  const baseFrom = db.client.from;
  db.client.from = (name) => {
    const b = baseFrom(name);
    const baseOr = b.or.bind(b);
    b.or = (expr) => {
      if (String(expr).includes('.ilike.')) {
        const parts = String(expr).split(',');
        const matchedIds = (db.tables[name] || [])
          .filter((r) => parts.some((part) => {
            const [col, op, ...rest] = part.split('.');
            if (op !== 'ilike') return false;
            const pat = rest.join('.').replace(/^%|%$/g, '').toLowerCase();
            return typeof r[col] === 'string' && r[col].toLowerCase().includes(pat);
          }))
          .map((r) => r.id);
        return b.in('id', matchedIds);
      }
      return baseOr(expr);
    };
    b.overlaps = (col, vals) => {
      const target = (Array.isArray(vals) ? vals : []).map(String);
      const matchedIds = (db.tables[name] || [])
        .filter((r) => Array.isArray(r[col]) && r[col].some((v) => target.includes(String(v))))
        .map((r) => r.id);
      return b.in('id', matchedIds);
    };
    b.not = (col, op, val) => {
      if (op === 'is' && val === null) {
        const matchedIds = (db.tables[name] || []).filter((r) => r[col] !== null && r[col] !== undefined).map((r) => r.id);
        return b.in('id', matchedIds);
      }
      return b;
    };
    return b;
  };

  return db;
}

beforeEach(() => {
  vi.stubEnv('COMMANDER_STAFF_SESSION_SECRET', 'w2c-test-staff-session-secret');
  vi.stubEnv('COMMANDER_PIN_SESSION_SECRET', 'r7-test-witness-signing-secret');
  seedDb();
});

afterEach(() => {
  customDbState.overrideClient = null;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// ============================================================================
// 1. P0-1 PLATFORM-WIDE SELF-EXCLUSION BYPASS
// ============================================================================
describe('P0-1 — Self-Exclusion Guard & Staff Enrollment Keying', () => {
  it('exclusionAppliesToVenue honors network, global, and all scopes while scoping venue rows strictly', () => {
    expect(exclusionAppliesToVenue({ scope: 'network', venue_id: null }, 12)).toBe(true);
    expect(exclusionAppliesToVenue({ scope: 'global', venue_id: null }, 12)).toBe(true);
    expect(exclusionAppliesToVenue({ scope: 'all', venue_id: null }, 12)).toBe(true);
    expect(exclusionAppliesToVenue({ scope: 'GLOBAL', venue_id: 99 }, 12)).toBe(true);
    expect(exclusionAppliesToVenue({ scope: 'venue', venue_id: 12 }, 12)).toBe(true);
    expect(exclusionAppliesToVenue({ scope: 'venue', venue_id: 99 }, 12)).toBe(false);
    expect(exclusionAppliesToVenue({ scope: 'venue', venue_id: null }, 12)).toBe(false);
  });

  it('POST /api/responsible-gaming/exclusion keys linked members by user_id + member_id, and unlinked by member.id + member_id', async () => {
    const db = seedDb({
      commander_members: [
        { id: MEMBER_1, user_id: USER_1, venue_id: VENUE_ID, first_name: 'Linked', last_name: 'Player', membership_status: 'active' },
        { id: MEMBER_2, user_id: null, venue_id: VENUE_ID, first_name: 'Room', last_name: 'Only', membership_status: 'active' },
      ],
    });
    const mgrHeaders = await staffHeader(MANAGER);

    const linkedRes = await call(exclusionHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: { staff_assisted: true, venue_id: VENUE_ID, member_id: MEMBER_1, exclusion_type: 'self', scope: 'venue', duration_days: 30 },
    });
    expect(linkedRes.statusCode).toBe(201);
    expect(linkedRes.body.data.exclusion.player_id).toBe(USER_1);
    expect(linkedRes.body.data.exclusion.member_id).toBe(MEMBER_1);

    const unlinkedRes = await call(exclusionHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: { staff_assisted: true, venue_id: VENUE_ID, member_id: MEMBER_2, exclusion_type: 'cooling_off', scope: 'venue', duration_days: 14 },
    });
    expect(unlinkedRes.statusCode).toBe(201);
    expect(unlinkedRes.body.data.exclusion.player_id).toBe(MEMBER_2);
    expect(unlinkedRes.body.data.exclusion.member_id).toBe(MEMBER_2);

    // GET resolves member names cleanly for both linked (player_id=user_id) and unlinked rows
    const listRes = await call(exclusionHandler, {
      method: 'GET',
      headers: mgrHeaders,
      query: { venue_id: String(VENUE_ID), status: 'active' },
    });
    expect(listRes.statusCode).toBe(200);
    const linkedEntry = listRes.body.data.exclusions.find((e) => e.member_id === MEMBER_1);
    const unlinkedEntry = listRes.body.data.exclusions.find((e) => e.member_id === MEMBER_2);
    expect(linkedEntry?.player_name).toBe('Linked Player');
    expect(unlinkedEntry?.player_name).toBe('Room Only');

    // Venue ban + lift reinstates linked member using exclusion.member_id even though player_id === USER_1
    const banRes = await call(exclusionHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: { staff_assisted: true, venue_id: VENUE_ID, member_id: MEMBER_1, exclusion_type: 'venue_ban', scope: 'venue' },
    });
    expect(banRes.statusCode).toBe(201);
    expect(db.tables.commander_members.find((m) => m.id === MEMBER_1).membership_status).toBe('banned');

    const liftRes = await call(exclusionHandler, {
      method: 'PATCH',
      headers: mgrHeaders,
      body: { exclusion_id: banRes.body.data.exclusion.id, action: 'lift' },
    });
    expect(liftRes.statusCode).toBe(200);
    expect(db.tables.commander_members.find((m) => m.id === MEMBER_1).membership_status).toBe('active');
  });

  it('checkPlayerSelfExclusion blocks legacy member-keyed exclusions when joining via user_id, normalized phone, case-insensitive email, or non-first identifier', async () => {
    const futureIso = new Date(Date.now() + 30 * 86400000).toISOString();
    seedDb({
      commander_members: [
        {
          id: MEMBER_1,
          user_id: USER_1,
          venue_id: VENUE_ID,
          first_name: 'Alice',
          last_name: 'SelfEx',
          phone: '3125550199',
          email: 'Alice.Poker@Club.Test',
          membership_status: 'active',
          notes: null,
        },
        {
          id: MEMBER_2,
          user_id: null,
          venue_id: VENUE_ID,
          first_name: 'Bob',
          last_name: 'StatusEx',
          phone: '(555) 222-3333',
          email: 'bob@club.test',
          membership_status: 'excluded',
          notes: null,
        },
      ],
      commander_self_exclusions: [
        // Legacy staff-assisted exclusion row keyed ONLY on member.id (NOT user_id)
        {
          id: 'ex-legacy-1',
          player_id: MEMBER_1,
          member_id: MEMBER_1,
          venue_id: VENUE_ID,
          exclusion_type: 'self',
          exclusion_status: 'active',
          scope: 'venue',
          expires_at: futureIso,
          lifted_at: null,
        },
      ],
    });

    // 1. Player joins with ONLY platform user_id -> resolves commander_members.user_id -> catches member-keyed exclusion!
    const byUserId = await checkPlayerSelfExclusion(harness.client(), { venueId: VENUE_ID, playerId: USER_1 });
    expect(byUserId.excluded).toBe(true);
    expect(byUserId.source).toBe('commander_self_exclusions');

    // 2. Player passes an unrelated memberId PLUS formatted phone -> non-mutually-exclusive lookup catches phone -> follows to exclusion!
    const byFormattedPhone = await checkPlayerSelfExclusion(harness.client(), {
      venueId: VENUE_ID,
      memberId: 'unrelated-member-id',
      playerPhone: '(312) 555-0199',
    });
    expect(byFormattedPhone.excluded).toBe(true);
    expect(byFormattedPhone.source).toBe('commander_self_exclusions');

    // 3. Player passes unrelated phone PLUS differently-cased email -> catches email -> follows to exclusion!
    const byCaseInsensitiveEmail = await checkPlayerSelfExclusion(harness.client(), {
      venueId: VENUE_ID,
      playerPhone: '999-999-9999',
      playerEmail: 'alice.poker@club.test',
    });
    expect(byCaseInsensitiveEmail.excluded).toBe(true);
    expect(byCaseInsensitiveEmail.source).toBe('commander_self_exclusions');

    // 4. Member with membership_status === 'excluded' blocked via normalized phone
    const byExcludedStatus = await checkPlayerSelfExclusion(harness.client(), {
      venueId: VENUE_ID,
      playerPhone: '5552223333',
    });
    expect(byExcludedStatus.excluded).toBe(true);
    expect(byExcludedStatus.source).toBe('commander_members_status');
  });

  it('checkPlayerSelfExclusion catches global/all scopes and legacy cross-venue network exclusions without leaking venue-only bans across venues', async () => {
    const futureIso = new Date(Date.now() + 30 * 86400000).toISOString();
    seedDb({
      commander_members: [
        { id: MEMBER_1, user_id: USER_1, venue_id: VENUE_ID, membership_status: 'active', notes: null },
        { id: MEMBER_2, user_id: USER_2, venue_id: VENUE_ID, membership_status: 'banned', notes: null },
      ],
      commander_self_exclusions: [
        {
          id: 'ex-global-legacy',
          player_id: MEMBER_1,
          member_id: MEMBER_1,
          venue_id: null,
          exclusion_type: 'self',
          exclusion_status: 'active',
          scope: 'global',
          expires_at: futureIso,
          lifted_at: null,
        },
      ],
    });

    // Global exclusion from Venue 12 (keyed on MEMBER_1) still blocks USER_1 at Venue 99!
    const globalAtOther = await checkPlayerSelfExclusion(harness.client(), { venueId: OTHER_VENUE, playerId: USER_1 });
    expect(globalAtOther.excluded).toBe(true);

    // Venue-only local ban of USER_2 at Venue 12 does NOT ban USER_2 at Venue 99!
    const localBanAtOther = await checkPlayerSelfExclusion(harness.client(), { venueId: OTHER_VENUE, playerId: USER_2 });
    expect(localBanAtOther.excluded).toBe(false);
    expect(localBanAtOther.unavailable).toBe(false);

    // Note evaluator helper works directly
    const noteVerdict = evaluateMemberSelfExclusionNotes({
      id: MEMBER_2,
      notes: `[SELF_EXCLUSION:type=cooling_off;until=${futureIso}]`,
    });
    expect(noteVerdict.excluded).toBe(true);
    expect(noteVerdict.source).toBe('commander_members_note');
  });

  it('getExcludedPlayerIdsForVenue includes network/global/all scopes, collects BOTH player_id & member_id, paginates >1,000 rows, and fails closed on DB error', async () => {
    const rows = Array.from({ length: 1050 }, (_, i) => ({
      id: `ex-${String(i + 1).padStart(5, '0')}`,
      venue_id: i % 4 === 0 ? VENUE_ID : null,
      scope: i % 4 === 0 ? 'venue' : i % 4 === 1 ? 'network' : i % 4 === 2 ? 'global' : 'all',
      player_id: `u-${i + 1}`,
      member_id: `m-${i + 1}`,
      exclusion_status: 'active',
      expires_at: null,
      lifted_at: null,
    }));
    rows.push({
      id: 'ex-other-venue',
      venue_id: OTHER_VENUE,
      scope: 'venue',
      player_id: 'u-other',
      member_id: 'm-other',
      exclusion_status: 'active',
      expires_at: null,
      lifted_at: null,
    });
    const sb = createMaxRowsSupabase({ commander_self_exclusions: rows });

    const excluded = await getExcludedPlayerIdsForVenue(sb, VENUE_ID);
    expect(excluded).toContain('u-1');
    expect(excluded).toContain('m-1');
    expect(excluded).toContain('u-1050');
    expect(excluded).toContain('m-1050');
    expect(excluded).not.toContain('u-other');
    expect(excluded).not.toContain('m-other');
    expect(excluded.length).toBe(2100);

    // Fail closed on error
    const brokenSb = {
      from: () => ({
        select: () => ({
          is: () => ({
            or: () => ({
              order: () => ({
                limit: async () => ({ data: null, error: { code: '57014', message: 'statement timeout' } }),
              }),
            }),
          }),
        }),
      }),
    };
    await expect(getExcludedPlayerIdsForVenue(brokenSb, VENUE_ID)).rejects.toBeTruthy();
  });
});

// ============================================================================
// 2. P0-2 GDPR/CCPA LAWFUL ERASURE — PREVIOUS QR, INVITES & STAFF_ID FK
// ============================================================================
describe('P0-2 — Lawful Erasure clears previous_qr_codes, purges/redacts invites fail-closed, and uses pinStaff.id FK', () => {
  it('clears previous_qr_codes (preventing 409 CARD_REPLACED leak), deletes member invites, and writes pinStaff.id for Path-2 owner sessions', async () => {
    const db = seedDb({
      commander_members: [
        {
          id: MEMBER_1,
          venue_id: VENUE_ID,
          member_number: 'MEM-701',
          first_name: 'Pat',
          last_name: 'Privacy',
          email: 'pat@secret.test',
          phone: '555-0199',
          qr_code: 'CMD-12-CURR0001',
          previous_qr_codes: ['CMD-12-OLD00001', 'CMD-12-OLD00002'],
          card_version: 3,
          membership_status: 'active',
          membership_active: true,
          notes: 'VIP [REVOKED_QR:CMD-12-OLD00000]',
        },
      ],
      commander_member_invites: [
        {
          id: 'inv-1',
          venue_id: VENUE_ID,
          member_id: MEMBER_1,
          email: 'pat@secret.test',
          token_hash: 'a'.repeat(64),
          created_at: '2026-12-01T00:00:00.000Z',
          expires_at: '2026-12-31T00:00:00.000Z',
          claimed_at: null,
        },
        {
          id: 'inv-other-member',
          venue_id: VENUE_ID,
          member_id: MEMBER_2,
          email: 'other@club.test',
          token_hash: 'b'.repeat(64),
          created_at: '2026-12-01T00:00:00.000Z',
          expires_at: '2026-12-31T00:00:00.000Z',
          claimed_at: null,
        },
      ],
      commander_subscriptions: [
        { venue_id: VENUE_ID, owner_id: OWNER_PROFILE_ID, status: 'active', tier: 'club' },
      ],
    });

    // Capture BOTH rpc and fallback insert paths — first test Path-2 owner session where
    // staff.id === OWNER_PROFILE_ID (NOT a commander_staff.id) while owner_pin resolves OWNER_STAFF_ID!
    const rpcStaffIds = [];
    db.rpcHandlers.log_audit_event = (args) => {
      rpcStaffIds.push(args.p_staff_id);
      // Force fallback to direct insert so we ALSO verify fallback commander_audit_logs.staff_id!
      return { data: null, error: { message: 'simulate rpc fallback' } };
    };

    const path2OwnerSession = signStaffSession({
      user_id: OWNER_PROFILE_ID,
      venue_id: VENUE_ID,
      role: 'owner',
    });

    expect(REDACTED_MEMBER_FIELDS).toContain('previous_qr_codes');

    const res = await call(lawfulErasureHandler, {
      method: 'POST',
      headers: { 'x-staff-session': JSON.stringify(path2OwnerSession) },
      body: {
        venue_id: VENUE_ID,
        member_id: MEMBER_1,
        legal_basis: 'gdpr',
        reason: 'Verified GDPR Article 17 erasure request #9001',
        owner_pin: '9911',
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.tombstone.redacted_fields).toContain('previous_qr_codes');
    expect(res.body.data.tombstone.purged_invite_count).toBe(1);

    // 1. previous_qr_codes cleared & retired QR scan returns 404 (NEVER leaks 409 CARD_REPLACED!)
    const erased = db.tables.commander_members[0];
    expect(erased.qr_code).toBeNull();
    expect(erased.previous_qr_codes).toEqual([]);
    const retiredScan = await lookupVenueMemberByScan(harness.client(), {
      venueId: VENUE_ID,
      rawInput: 'CMD-12-OLD00001',
    });
    expect(retiredScan.ok).toBe(false);
    expect(retiredScan.status).toBe(404);
    expect(retiredScan.code).toBe('NOT_FOUND');

    // 2. Member's invites deleted while other member's invite stays intact
    expect(db.tables.commander_member_invites.map((i) => i.id)).toEqual(['inv-other-member']);

    // 3. BOTH RPC p_staff_id AND fallback commander_audit_logs.staff_id used pinStaff.id (OWNER_STAFF_ID), NEVER profiles.id!
    expect(rpcStaffIds).toEqual([OWNER_STAFF_ID]);
    expect(db.tables.commander_audit_logs).toHaveLength(1);
    expect(db.tables.commander_audit_logs[0].staff_id).toBe(OWNER_STAFF_ID);
    expect(db.tables.commander_audit_logs[0].staff_id).not.toBe(OWNER_PROFILE_ID);
    expect(erased.last_edited_by_staff_id).toBe(OWNER_STAFF_ID);
  });

  it('falls back to in-place invite PII redaction on 42501 DELETE permission denied, and fails closed 500 on real DB error', async () => {
    const db = seedDb({
      commander_members: [
        {
          id: MEMBER_1,
          venue_id: VENUE_ID,
          member_number: 'MEM-702',
          first_name: 'Sam',
          last_name: 'Redacted',
          email: 'sam@secret.test',
          qr_code: 'CMD-12-SAM00001',
          previous_qr_codes: ['CMD-12-SAMOLD01'],
          membership_status: 'active',
        },
      ],
      commander_member_invites: [
        {
          id: 'inv-42501',
          venue_id: VENUE_ID,
          member_id: MEMBER_1,
          email: 'sam@secret.test',
          token_hash: 'c'.repeat(64),
          invited_by_staff_id: CASHIER_ID,
          created_at: new Date(Date.now() + 5000).toISOString(), // even future/clock-skew created_at stays valid!
          expires_at: new Date(Date.now() + 86400000).toISOString(),
          claimed_at: null,
          claimed_by_user_id: USER_1,
        },
      ],
    });

    // Inject 42501 on DELETE commander_member_invites
    const origFrom = db.client.from;
    db.client.from = (table) => {
      const b = origFrom(table);
      if (table === 'commander_member_invites') {
        b.delete = () => {
          const denied = {
            eq: () => denied,
            then: (ok, bad) => Promise.resolve({ data: null, error: { code: '42501', message: 'permission denied for delete' } }).then(ok, bad),
          };
          return denied;
        };
      }
      return b;
    };

    const res = await call(lawfulErasureHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: {
        venue_id: VENUE_ID,
        member_id: MEMBER_1,
        legal_basis: 'ccpa',
        reason: 'Verified CCPA erasure under SELECT/INSERT/UPDATE grant',
        owner_pin: '9911',
      },
    });
    expect(res.statusCode).toBe(200);
    const inv = db.tables.commander_member_invites[0];
    expect(inv.email).toBe('redacted@erased.invalid');
    expect(inv.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(inv.token_hash).not.toBe('c'.repeat(64));
    expect(inv.claimed_at).toBeTruthy();
    expect(inv.claimed_by_user_id).toBeNull();
    expect(inv.invited_by_staff_id).toBeNull();
    expect(Date.parse(inv.expires_at)).toBeGreaterThan(Date.parse(inv.created_at));

    // Real DB error on commander_member_invites fails closed 500 BEFORE touching commander_members or audit logs!
    const db2 = seedDb({
      commander_members: [
        {
          id: MEMBER_2,
          venue_id: VENUE_ID,
          member_number: 'MEM-703',
          first_name: 'Intact',
          last_name: 'Member',
          email: 'intact@club.test',
          membership_status: 'active',
        },
      ],
    });
    db2.failTables.commander_member_invites = true;

    const failRes = await call(lawfulErasureHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: {
        venue_id: VENUE_ID,
        member_id: MEMBER_2,
        legal_basis: 'ccpa',
        reason: 'Verified CCPA request simulating invite table outage',
        owner_pin: '9911',
      },
    });
    expect(failRes.statusCode).toBe(500);
    expect(failRes.body.error.code).toBe('INVITE_ERASURE_FAILED');
    expect(db2.tables.commander_members[0].first_name).toBe('Intact');
    expect(db2.tables.commander_audit_logs).toHaveLength(0);
  });
});

// ============================================================================
// 3. P1-1 KIOSK ACCOUNT RG/BAN/ERASURE FAIL-CLOSED GATE
// ============================================================================
describe('P1-1 — POST /api/kiosk/account RG, Ban, Erasure & Outage Fail-Closed Gate', () => {
  const validProfile = {
    first_name: 'New',
    last_name: 'Name',
    phone: '3125550199',
    email: 'updated@club.test',
    address: { street: '1 Main', city: 'Chicago', state: 'IL', zip: '60601' },
  };

  it('refuses lawfully erased, banned, suspended, and DB/note self-excluded members on BOTH read and update, and 503s on DB outage', async () => {
    const futureIso = new Date(Date.now() + 30 * 86400000).toISOString();
    const db = seedDb({
      commander_members: [
        {
          id: MEMBER_1,
          user_id: USER_1,
          venue_id: VENUE_ID,
          first_name: 'Self',
          last_name: 'Excluded',
          phone: '3125550101',
          email: 'orig@club.test',
          qr_code: 'CMD-12-SELFEX01',
          membership_status: 'active',
          membership_active: true,
        },
        {
          id: MEMBER_2,
          user_id: null,
          venue_id: VENUE_ID,
          first_name: 'REDACTED',
          last_name: 'ERASURE',
          qr_code: 'CMD-12-ERASED01',
          membership_status: 'active',
          notes: '[LAWFUL-ERASURE-TOMBSTONE: basis=gdpr; sha256=1234; at=2026-12-13T00:00:00.000Z]',
        },
        {
          id: 'm-pending-ex',
          user_id: USER_2,
          venue_id: VENUE_ID,
          first_name: 'Pending',
          last_name: 'Excluded',
          qr_code: 'CMD-12-PENDEX01',
          membership_status: 'expired',
          membership_expires: null,
        },
      ],
      commander_self_exclusions: [
        {
          id: 'ex-kiosk-1',
          player_id: USER_1,
          member_id: MEMBER_1,
          venue_id: VENUE_ID,
          exclusion_type: 'self',
          exclusion_status: 'active',
          scope: 'venue',
          expires_at: futureIso,
          lifted_at: null,
        },
        {
          id: 'ex-kiosk-pending',
          player_id: USER_2,
          member_id: 'm-pending-ex',
          venue_id: null,
          exclusion_type: 'self',
          exclusion_status: 'active',
          scope: 'global',
          expires_at: futureIso,
          lifted_at: null,
        },
      ],
    });
    const headers = await staffHeader(BRUSH);

    // 1. DB self-excluded blocked on read AND update + emits security alert + zero PII modified
    const exRead = await call(kioskAccountHandler, {
      method: 'POST',
      headers,
      body: { venue_id: VENUE_ID, qr_code: 'CMD-12-SELFEX01', action: 'read' },
    });
    expect(exRead.statusCode).toBe(403);
    expect(exRead.body.code).toBe('SELF_EXCLUDED');
    expect(exRead.body.data).toBeUndefined();

    const exUpdate = await call(kioskAccountHandler, {
      method: 'POST',
      headers,
      body: { venue_id: VENUE_ID, qr_code: 'CMD-12-SELFEX01', action: 'update', profile: validProfile },
    });
    expect(exUpdate.statusCode).toBe(403);
    expect(exUpdate.body.code).toBe('SELF_EXCLUDED');
    expect(db.tables.commander_members[0].email).toBe('orig@club.test');
    expect(customDbState.blockedAlerts.some((a) => a.code === 'SELF_EXCLUDED' && a.memberId === MEMBER_1)).toBe(true);

    // 2. Pending-payment member who is ALSO globally self-excluded gets 403 SELF_EXCLUDED (NOT bypassed!)
    const pendEx = await call(kioskAccountHandler, {
      method: 'POST',
      headers,
      body: { venue_id: VENUE_ID, qr_code: 'CMD-12-PENDEX01', action: 'read' },
    });
    expect(pendEx.statusCode).toBe(403);
    expect(pendEx.body.code).toBe('SELF_EXCLUDED');

    // 3. Lawfully erased member refused on read & update
    const erasedRead = await call(kioskAccountHandler, {
      method: 'POST',
      headers,
      body: { venue_id: VENUE_ID, qr_code: 'CMD-12-ERASED01', action: 'read' },
    });
    expect(erasedRead.statusCode).toBe(403);
    expect(erasedRead.body.code).toBe('ALREADY_ERASED');

    // 4. Exclusion DB outage fails closed 503 on BOTH read & update
    db.tables.commander_self_exclusions.length = 0;
    db.failTables.commander_self_exclusions = true;
    const outageRead = await call(kioskAccountHandler, {
      method: 'POST',
      headers,
      body: { venue_id: VENUE_ID, qr_code: 'CMD-12-SELFEX01', action: 'read' },
    });
    expect(outageRead.statusCode).toBe(503);
    expect(outageRead.body.code).toBe('EXCLUSION_CHECK_UNAVAILABLE');

    const outageUpdate = await call(kioskAccountHandler, {
      method: 'POST',
      headers,
      body: { venue_id: VENUE_ID, qr_code: 'CMD-12-SELFEX01', action: 'update', profile: validProfile },
    });
    expect(outageUpdate.statusCode).toBe(503);
    expect(db.tables.commander_members[0].email).toBe('orig@club.test');
  });
});

// ============================================================================
// 4. P1-2 COMP EXPIRY SOLICITATION SUPPRESSION (RG / BAN / OPT-OUT / 503)
// ============================================================================
describe('P1-2 — POST /api/comps/expiry send_warnings suppresses excluded, banned, erased, and opted-out players', () => {
  it('filters DB exclusions, note exclusions, bans, erased records, global/venue opt-outs, and push opt-outs; fails closed 503 on outage', async () => {
    const staleDate = new Date(Date.now() - 82 * 86400000).toISOString();
    const createdDate = new Date(Date.now() - 200 * 86400000).toISOString();
    const futureIso = new Date(Date.now() + 30 * 86400000).toISOString();

    const db = seedDb({
      commander_members: [
        { id: 'm-ok', user_id: 'u-ok', venue_id: VENUE_ID, first_name: 'Good', last_name: 'Player', comp_balance: 40, membership_status: 'active', last_visit: staleDate, created_at: createdDate },
        { id: 'm-push-off', user_id: 'u-push-off', venue_id: VENUE_ID, first_name: 'NoPush', last_name: 'Player', comp_balance: 35, membership_status: 'active', last_visit: staleDate, created_at: createdDate },
        { id: 'm-db-ex-user', user_id: 'u-ex', venue_id: VENUE_ID, first_name: 'DbEx', last_name: 'User', comp_balance: 50, membership_status: 'active', last_visit: staleDate, created_at: createdDate },
        { id: 'm-db-ex-mem', user_id: null, venue_id: VENUE_ID, first_name: 'DbEx', last_name: 'Member', comp_balance: 50, membership_status: 'active', last_visit: staleDate, created_at: createdDate },
        { id: 'm-note-ex', user_id: 'u-note', venue_id: VENUE_ID, first_name: 'Note', last_name: 'Excl', comp_balance: 50, membership_status: 'active', notes: `[SELF_EXCLUSION:type=cooling_off;until=${futureIso}]`, last_visit: staleDate, created_at: createdDate },
        { id: 'm-banned', user_id: 'u-ban', venue_id: VENUE_ID, first_name: 'Ban', last_name: 'Ned', comp_balance: 50, membership_status: 'banned', last_visit: staleDate, created_at: createdDate },
        { id: 'm-erased', user_id: null, venue_id: VENUE_ID, first_name: 'REDACTED', last_name: 'ERASURE', comp_balance: 50, membership_status: 'suspended', notes: '[LAWFUL-ERASURE-TOMBSTONE: basis=ccpa; sha256=1234; at=2026-12-13T00:00:00.000Z]', last_visit: staleDate, created_at: createdDate },
        { id: 'm-opt-out-global', user_id: 'u-opt-global', venue_id: VENUE_ID, first_name: 'Opt', last_name: 'Global', comp_balance: 50, membership_status: 'active', last_visit: staleDate, created_at: createdDate },
        { id: 'm-opt-out-inapp', user_id: 'u-opt-inapp', venue_id: VENUE_ID, first_name: 'Opt', last_name: 'InApp', comp_balance: 50, membership_status: 'active', last_visit: staleDate, created_at: createdDate },
      ],
      commander_self_exclusions: [
        { id: 'ex-1', venue_id: null, scope: 'global', player_id: 'u-ex', member_id: null, exclusion_status: 'active', expires_at: futureIso, lifted_at: null },
        { id: 'ex-2', venue_id: VENUE_ID, scope: 'venue', player_id: 'm-db-ex-mem', member_id: 'm-db-ex-mem', exclusion_status: 'active', expires_at: futureIso, lifted_at: null },
      ],
      commander_player_preferences: [
        { venue_id: null, player_id: 'u-opt-global', notification_preferences: { promotions: false } },
        { venue_id: VENUE_ID, player_id: 'u-opt-inapp', notification_preferences: { in_app: false } },
        { venue_id: VENUE_ID, player_id: 'u-push-off', notification_preferences: { push: false, promotions: true, in_app: true } },
      ],
    });

    const ownerHeaders = await staffHeader(OWNER);
    const res = await call(compsExpiryHandler, {
      method: 'POST',
      headers: ownerHeaders,
      body: { venue_id: VENUE_ID, action: 'send_warnings' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.warned_count).toBe(2); // ONLY m-ok & m-push-off!
    expect(res.body.data.skipped_excluded).toBe(5);
    expect(res.body.data.skipped_opted_out).toBe(2);
    expect(db.tables.commander_notifications.map((n) => n.metadata.member_id).sort()).toEqual(['m-ok', 'm-push-off']);
    // Web push sent ONLY to m-ok (u-push-off opted out of push!)
    expect(customDbState.webPushCalls.map((c) => c.playerId)).toEqual(['u-ok']);

    // Fail closed 503 on self-exclusion DB error
    db.failTables.commander_self_exclusions = true;
    const prevCount = db.tables.commander_notifications.length;
    const outageRes = await call(compsExpiryHandler, {
      method: 'POST',
      headers: ownerHeaders,
      body: { venue_id: VENUE_ID, action: 'send_warnings' },
    });
    expect(outageRes.statusCode).toBe(503);
    expect(outageRes.body.code).toBe('EXCLUSION_CHECK_UNAVAILABLE');
    expect(db.tables.commander_notifications.length).toBe(prevCount);
  });
});

// ============================================================================
// 5. P1-3 BROKEN RG ENRICHMENT & REVOKED QR DETECTION IN members/search.js
// ============================================================================
describe('P1-3 — GET /api/members/search fixes noteEval, fails closed 503 on RG DB error, and catches previous_qr_codes', () => {
  it('enriches note-tag self-exclusions (fixing undefined noteEval.exclusion), catches previous_qr_codes, and fails closed 503 on exclusion DB failure', async () => {
    const futureIso = new Date(Date.now() + 20 * 86400000).toISOString();
    const db = seedDb({
      commander_members: [
        {
          id: MEMBER_1,
          user_id: USER_1,
          venue_id: VENUE_ID,
          first_name: 'Nora',
          last_name: 'NoteExcluded',
          phone: '5551112222',
          member_number: 'M-801',
          qr_code: 'CMD-12-NEWCARD1',
          previous_qr_codes: ['CMD-12-RETIRED9'],
          card_version: 2,
          membership_status: 'active',
          notes: `[SELF_EXCLUSION:type=cooling_off;until=${futureIso}]`,
        },
      ],
    });
    const mgrHeaders = await staffHeader(MANAGER);

    // 1. Note-tag exclusion MUST surface is_excluded: true + expires_at + reason!
    const noteSearch = await call(memberSearchHandler, {
      method: 'GET',
      headers: mgrHeaders,
      query: { venue_id: String(VENUE_ID), q: '5551112222' },
    });
    expect(noteSearch.statusCode).toBe(200);
    const hit = noteSearch.body.data.find((m) => m.id === MEMBER_1);
    expect(hit).toBeTruthy();
    expect(hit.is_excluded).toBe(true);
    expect(hit.exclusion_expires_at).toBe(futureIso);
    expect(hit.exclusion_reason).toContain('Self-Exclusion');

    // 2. Searching retired QR from previous_qr_codes surfaces card_revoked + card_replaced
    const retiredSearch = await call(memberSearchHandler, {
      method: 'GET',
      headers: mgrHeaders,
      query: { venue_id: String(VENUE_ID), q: 'CMD-12-RETIRED9' },
    });
    expect(retiredSearch.statusCode).toBe(200);
    expect(retiredSearch.body.card_revoked).toBe(true);
    expect(retiredSearch.body.card_replaced).toBe(true);
    expect(retiredSearch.body.card_version).toBe(2);

    // 3. DB failure on commander_self_exclusions MUST fail closed 503 (never silently return is_excluded: false!)
    db.failTables.commander_self_exclusions = true;
    const outageSearch = await call(memberSearchHandler, {
      method: 'GET',
      headers: mgrHeaders,
      query: { venue_id: String(VENUE_ID), q: '5551112222' },
    });
    expect(outageSearch.statusCode).toBe(503);
    expect(outageSearch.body.code).toBe('EXCLUSION_CHECK_UNAVAILABLE');
  });
});

// ============================================================================
// 6. P1-5 OFFLINE-CACHE RBAC, >1,000 PAGINATION & SPLIT-BRAIN REVOKED QR
// ============================================================================
describe('P1-5 — GET /api/members/offline-cache enforces RBAC, paginates >1,000 rows, fails closed 503, and unions revoked QRs', () => {
  it('blocks dealer/security/brush with 403, paginates >1,000 members & exclusions, unions previous_qr_codes + [REVOKED_QR:], and 503s on DB outage', async () => {
    // 1. RBAC via real auth.js
    for (const denied of [DEALER, SECURITY, BRUSH]) {
      const res = await call(offlineCacheHandler, {
        method: 'GET',
        headers: await staffHeader(denied),
        query: { venue_id: String(VENUE_ID) },
      });
      expect(res.statusCode, `role ${denied.role} must get 403`).toBe(403);
    }

    // 2. >1,000 members + >1,000 exclusions using MaxRowsSupabaseFake (1,000-row PostgREST cap!)
    const manyMembers = Array.from({ length: 1050 }, (_, i) => ({
      id: `mem-${String(i + 1).padStart(5, '0')}`,
      user_id: `usr-${String(i + 1).padStart(5, '0')}`,
      venue_id: VENUE_ID,
      first_name: 'Player',
      last_name: String(i + 1),
      member_number: `M-${i + 1}`,
      membership_tier: 'standard',
      membership_status: 'active',
      qr_code: `CMD-12-LIVE${String(i + 1).padStart(4, '0')}`,
      card_version: i === 1049 ? 3 : 1,
      previous_qr_codes: i === 1049 ? ['CMD-12-PREV1050'] : [],
      notes: i === 1049 ? 'Lost card [REVOKED_QR:CMD-12-NOTE1050]' : null,
    }));
    const manyExclusions = Array.from({ length: 1050 }, (_, i) => ({
      id: `ex-${String(i + 1).padStart(5, '0')}`,
      venue_id: i === 1049 ? null : VENUE_ID,
      scope: i === 1049 ? 'global' : 'venue',
      player_id: `usr-${String(i + 1).padStart(5, '0')}`,
      member_id: `mem-${String(i + 1).padStart(5, '0')}`,
      exclusion_status: 'active',
      expires_at: null,
      lifted_at: null,
    }));
    const maxSb = createMaxRowsSupabase({
      commander_staff: [CASHIER],
      commander_members: manyMembers,
      commander_self_exclusions: manyExclusions,
    });
    customDbState.overrideClient = maxSb;

    const okRes = await call(offlineCacheHandler, {
      method: 'GET',
      headers: await staffHeader(CASHIER),
      query: { venue_id: String(VENUE_ID) },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.body.data.entries).toHaveLength(1050);

    const lastEntry = okRes.body.data.entries.find((e) => e.id === 'mem-01050');
    expect(lastEntry).toBeTruthy();
    expect(lastEntry.is_self_excluded).toBe(true);
    // Split-brain union: BOTH previous_qr_codes AND [REVOKED_QR:] tag exported!
    expect(lastEntry.previous_qr_codes).toEqual(
      expect.arrayContaining(['CMD-12-PREV1050', 'CMD-12-NOTE1050'])
    );

    // Offline scanner rejects BOTH retired codes with 409 CARD_REPLACED!
    clearOfflineQrCache(VENUE_ID);
    saveOfflineQrSnapshot(VENUE_ID, okRes.body.data);
    expect(lookupOfflineQr(VENUE_ID, 'CMD-12-PREV1050')).toMatchObject({ ok: false, status: 409, code: 'CARD_REPLACED' });
    expect(lookupOfflineQr(VENUE_ID, 'CMD-12-NOTE1050')).toMatchObject({ ok: false, status: 409, code: 'CARD_REPLACED' });
    expect(lookupOfflineQr(VENUE_ID, 'CMD-12-LIVE1050')).toMatchObject({ ok: false, status: 403, code: 'SELF_EXCLUDED' });
    clearOfflineQrCache(VENUE_ID);

    // 3. DB outage fails closed 503
    customDbState.overrideClient = null;
    const db = seedDb();
    db.failTables.commander_self_exclusions = true;
    const errRes = await call(offlineCacheHandler, {
      method: 'GET',
      headers: await staffHeader(CASHIER),
      query: { venue_id: String(VENUE_ID) },
    });
    expect(errRes.statusCode).toBe(503);
  });
});

// ============================================================================
// 7. P1-8 WALLET-PASS, P2-1 PROFILES-SEARCH, P2-4 MEMBER PASS TOKEN
// ============================================================================
describe('P1-8, P2-1, P2-4 — wallet-pass RBAC/RG/erasure, profiles-search cross-tenant DOB isolation, memberPassToken graceful missing key', () => {
  it('wallet-pass enforces CASHIER_VIEW_ROLES, rejects erased (409) & banned/excluded (403), fails closed (503) on outage, and succeeds for active member', async () => {
    const futureIso = new Date(Date.now() + 30 * 86400000).toISOString();
    const db = seedDb({
      commander_members: [
        { id: 'm-act', user_id: USER_1, venue_id: VENUE_ID, first_name: 'Act', last_name: 'Ive', member_number: 'M-1', qr_code: 'CMD-12-ACT00001', membership_status: 'active', card_version: 2 },
        { id: 'm-era', venue_id: VENUE_ID, first_name: 'REDACTED', last_name: 'ERASURE', member_number: 'M-2', qr_code: 'CMD-12-ERA00001', membership_status: 'suspended', notes: '[LAWFUL-ERASURE-TOMBSTONE: basis=gdpr; sha256=1234; at=2026-12-13T00:00:00.000Z]' },
        { id: 'm-ban', venue_id: VENUE_ID, first_name: 'Ban', last_name: 'Ned', member_number: 'M-3', qr_code: 'CMD-12-BAN00001', membership_status: 'banned' },
        { id: 'm-exc', user_id: USER_2, venue_id: VENUE_ID, first_name: 'Ex', last_name: 'Cluded', member_number: 'M-4', qr_code: 'CMD-12-EXC00001', membership_status: 'active' },
      ],
      commander_self_exclusions: [
        { id: 'ex-wp', player_id: USER_2, member_id: 'm-exc', venue_id: VENUE_ID, scope: 'venue', exclusion_status: 'active', expires_at: futureIso, lifted_at: null },
      ],
    });

    // Denied roles -> 403
    for (const denied of [DEALER, SECURITY, BRUSH]) {
      const r = await call(walletPassHandler, {
        method: 'GET',
        headers: await staffHeader(denied),
        query: { memberId: 'm-act' },
      });
      expect(r.statusCode).toBe(403);
    }

    const cashierHeaders = await staffHeader(CASHIER);

    // Lawfully erased -> 409 ALREADY_ERASED
    const era = await call(walletPassHandler, { method: 'GET', headers: cashierHeaders, query: { memberId: 'm-era' } });
    expect(era.statusCode).toBe(409);
    expect(era.body.code).toBe('ALREADY_ERASED');

    // Banned -> 403 MEMBER_BANNED
    const ban = await call(walletPassHandler, { method: 'GET', headers: cashierHeaders, query: { memberId: 'm-ban' } });
    expect(ban.statusCode).toBe(403);
    expect(ban.body.code).toBe('MEMBER_BANNED');

    // Self-excluded -> 403 SELF_EXCLUDED
    const exc = await call(walletPassHandler, { method: 'GET', headers: cashierHeaders, query: { memberId: 'm-exc' } });
    expect(exc.statusCode).toBe(403);
    expect(exc.body.code).toBe('SELF_EXCLUDED');

    // Active member -> 200 with valid signed token
    const ok = await call(walletPassHandler, { method: 'GET', headers: cashierHeaders, query: { memberId: 'm-act' } });
    expect(ok.statusCode).toBe(200);
    expect(verifyMemberPassToken(ok.body.data.pass_token)).toEqual({
      valid: true,
      memberId: 'm-act',
      venueId: VENUE_ID,
      cardVersion: 2,
    });

    // DB outage -> 503 EXCLUSION_CHECK_UNAVAILABLE
    db.failTables.commander_self_exclusions = true;
    const outage = await call(walletPassHandler, { method: 'GET', headers: cashierHeaders, query: { memberId: 'm-act' } });
    expect(outage.statusCode).toBe(503);
    expect(outage.body.code).toBe('EXCLUSION_CHECK_UNAVAILABLE');
  });

  it('profiles-search NEVER leaks cross-tenant commander_members.date_of_birth for non-members of the requesting venue', async () => {
    seedDb({
      profiles: [
        {
          id: USER_1,
          username: 'otherclubplayer',
          display_name: 'Other Club Player',
          full_name: 'Other Club Player',
          first_name: 'Other',
          last_name: 'Player',
          birthday: null,
          birth_year: null,
          is_horse: false,
        },
        {
          id: USER_2,
          username: 'ownclubplayer',
          display_name: 'Own Club Player',
          full_name: 'Own Club Player',
          first_name: 'Own',
          last_name: 'Player',
          birthday: null,
          birth_year: null,
          is_horse: false,
        },
      ],
      commander_members: [
        // USER_1 is ONLY a member of OTHER_VENUE (99) — Venue 12 MUST NOT see their DOB!
        { id: MEMBER_1, user_id: USER_1, venue_id: OTHER_VENUE, first_name: 'Other', last_name: 'Player', date_of_birth: '1985-07-22' },
        // USER_2 IS a member of VENUE_ID (12) — Venue 12 MAY see its own member's birth month/year!
        { id: MEMBER_2, user_id: USER_2, venue_id: VENUE_ID, first_name: 'Own', last_name: 'Player', date_of_birth: '1990-03-14' },
      ],
    });

    const cashierHeaders = await staffHeader(CASHIER);

    harness.db.tables.hub_listed_profiles = harness.db.tables.profiles.slice();
    const crossRes = await call(profilesSearchHandler, {
      method: 'GET',
      headers: cashierHeaders,
      query: { q: USER_1, venue_id: String(VENUE_ID) },
    });
    expect(crossRes.statusCode).toBe(200);
    expect(crossRes.body.data.profiles).toHaveLength(1);
    expect(crossRes.body.data.profiles[0].birth_month_year).toBeNull();
    expect(crossRes.body.data.profiles[0].linked_member).toBeNull();

    const ownRes = await call(profilesSearchHandler, {
      method: 'GET',
      headers: cashierHeaders,
      query: { q: USER_2, venue_id: String(VENUE_ID) },
    });
    expect(ownRes.statusCode).toBe(200);
    expect(ownRes.body.data.profiles[0].birth_month_year).toBe('Mar 1990');
    expect(ownRes.body.data.profiles[0].linked_member?.id).toBe(MEMBER_2);
  });

  it('memberPassToken handles missing signing secret gracefully without uncaught throw', () => {
    const prevStaff = process.env.COMMANDER_STAFF_SESSION_SECRET;
    const prevJwt = process.env.SUPABASE_JWT_SECRET;
    const prevSvc = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.COMMANDER_STAFF_SESSION_SECRET;
    delete process.env.SUPABASE_JWT_SECRET;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    try {
      expect(() => createMemberPassToken({ memberId: 'm-1', venueId: 12, cardVersion: 1 })).not.toThrow();
      expect(createMemberPassToken({ memberId: 'm-1', venueId: 12, cardVersion: 1 })).toBeNull();

      const fakeToken = 'v1.eyJtIjoibS0xIiwidiI6MTIsImN2IjoxfQ.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      expect(() => verifyMemberPassToken(fakeToken)).not.toThrow();
      expect(verifyMemberPassToken(fakeToken)).toEqual({
        valid: false,
        reason: 'signing_unavailable',
        error: 'Pass Verification Unavailable',
      });
    } finally {
      if (prevStaff !== undefined) process.env.COMMANDER_STAFF_SESSION_SECRET = prevStaff;
      if (prevJwt !== undefined) process.env.SUPABASE_JWT_SECRET = prevJwt;
      if (prevSvc !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = prevSvc;
    }
  });
});

// ============================================================================
// 8. P1-1 (AUDIT 3) memberQrLookup SWALLOWED ERRORS & SCANNER EXTENSION
// ============================================================================
describe('P1-1 (Audit 3) — memberQrLookup fails closed on DB errors, unifies revoked QRs, and scanner covers src/lib/**', () => {
  it('fails closed 503 CARD_VERIFICATION_UNAVAILABLE on previous_qr_codes (non-42703), [REVOKED_QR:] notes, and cross-club DB errors, while tolerating 42703 only', async () => {
    const makeLookupClient = ({ overlapsErr = null, notesErr = null, crossErr = null }) => ({
      from: () => ({
        select: (cols) => ({
          eq: () => ({
            ilike: (col) => ({
              limit: async () => {
                if (col === 'notes' && notesErr) return { data: null, error: notesErr };
                return { data: [], error: null };
              },
            }),
            overlaps: () => ({
              limit: async () => (overlapsErr ? { data: null, error: overlapsErr } : { data: [], error: null }),
            }),
          }),
          ilike: () => ({
            neq: () => ({
              limit: async () => (crossErr ? { data: null, error: crossErr } : { data: [], error: null }),
            }),
          }),
          _cols: cols,
        }),
      }),
    });

    // 1. Non-42703 error on previous_qr_codes -> 503 fail-closed
    const prevErrRes = await lookupVenueMemberByScan(
      makeLookupClient({ overlapsErr: { code: '57014', message: 'db timeout' } }),
      { venueId: VENUE_ID, rawInput: 'CMD-12-LOST0001' }
    );
    expect(prevErrRes).toMatchObject({ ok: false, status: 503, code: 'CARD_VERIFICATION_UNAVAILABLE' });

    // 2. 42703 missing previous_qr_codes column falls through cleanly to 404 when no notes/cross-club match
    const missingColRes = await lookupVenueMemberByScan(
      makeLookupClient({ overlapsErr: { code: '42703', message: 'column previous_qr_codes does not exist' } }),
      { venueId: VENUE_ID, rawInput: 'CMD-12-LOST0001' }
    );
    expect(missingColRes).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });

    // 3. Error on [REVOKED_QR:] notes check -> 503 fail-closed
    const notesErrRes = await lookupVenueMemberByScan(
      makeLookupClient({ notesErr: { code: '08006', message: 'connection dropped' } }),
      { venueId: VENUE_ID, rawInput: 'CMD-12-LOST0001' }
    );
    expect(notesErrRes).toMatchObject({ ok: false, status: 503, code: 'CARD_VERIFICATION_UNAVAILABLE' });

    // 4. Error on cross-club check -> 503 fail-closed
    const crossErrRes = await lookupVenueMemberByScan(
      makeLookupClient({ crossErr: { code: '53300', message: 'too many connections' } }),
      { venueId: VENUE_ID, rawInput: 'CMD-12-LOST0001' }
    );
    expect(crossErrRes).toMatchObject({ ok: false, status: 503, code: 'CARD_VERIFICATION_UNAVAILABLE' });
  });

  it('extractRevokedQrCodesFromMember unions previous_qr_codes + [REVOKED_QR:] notes and rejects CMDV2 passes minted for previous_qr_codes cards', async () => {
    const member = {
      id: MEMBER_1,
      venue_id: VENUE_ID,
      first_name: 'Rot',
      last_name: 'Ated',
      qr_code: 'CMD-12-NEW00001',
      card_version: 2,
      previous_qr_codes: ['CMD-12-OLDARR01'],
      notes: 'Replaced [REVOKED_QR:CMD-12-OLDNOTE1] [REVOKED_QR:cmd-12-oldarr01]',
    };
    expect(extractRevokedQrCodesFromMember(member)).toEqual(['CMD-12-OLDARR01', 'CMD-12-OLDNOTE1']);

    seedDb({ commander_members: [member] });
    const oldPass = mintMobilePassToken({
      venueId: VENUE_ID,
      memberId: MEMBER_1,
      cardQrCode: 'CMD-12-OLDARR01',
    });
    const scanRes = await lookupVenueMemberByScan(harness.client(), {
      venueId: VENUE_ID,
      rawInput: oldPass.token,
    });
    expect(scanRes).toMatchObject({ ok: false, status: 403, code: 'CARD_REVOKED' });
  });

  it('checkMemberScanEligibility checks compliance BEFORE pending-payment status', async () => {
    seedDb({
      commander_self_exclusions: [
        { id: 'ex-pend', player_id: USER_1, member_id: MEMBER_1, venue_id: VENUE_ID, scope: 'venue', exclusion_status: 'active', expires_at: null, lifted_at: null },
      ],
    });
    const elig = await checkMemberScanEligibility(harness.client(), {
      venueId: VENUE_ID,
      member: {
        id: MEMBER_1,
        user_id: USER_1,
        venue_id: VENUE_ID,
        membership_status: 'expired',
        membership_expires: null,
      },
    });
    expect(elig).toMatchObject({ ok: false, status: 403, code: 'SELF_EXCLUDED' });
  });

  it('scan-swallowed-supabase-errors.mjs scans BOTH pages/api/** and src/lib/** with 0 violations and catches pre-built query awaits', () => {
    const repoResult = scanSwallowedSupabaseErrors(ROOT);
    expect(repoResult.total, JSON.stringify(repoResult.byFile, null, 2)).toBe(0);
    expect(repoResult.byFile).toEqual({});

    const prebuiltViolation = `
      const q = supabase.from('commander_members').select('id').eq('venue_id', 12);
      const { data } = await q.overlaps('previous_qr_codes', ['A']).limit(1);
    `;
    expect(scanSwallowedSupabaseErrorsInSource(prebuiltViolation)).toHaveLength(1);
  });
});
