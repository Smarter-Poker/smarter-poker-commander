/**
 * Phase 11 - Club JAQK 24/7 Live Sample Account, Heartbeat & Sandbox Law Suite
 *
 * Verifies:
 *   1. Real owner (`daniel@bekavactrading.com` / `role: 'owner'`) immunity in
 *      `isClubJaqkDemoStaff` while `demo@clubjaqk.com` on `venue_id = 1996` is
 *      identified as demo staff.
 *   2. `isClubJaqkDemoPhone` & `src/lib/commander/twilio.js` outbound comms
 *      quarantine (`sendSMS`, `sendSeatNotification`, `sendTournamentNotification`)
 *      returning `{ success: true, simulated: true, sid: 'SM_JAQK_DEMO_SIMULATED' }`
 *      with zero network calls, plus 100% export parity with `commander-shared`.
 *   3. `ensureClubJaqkDemoAccount` idempotency, manager permissions, and
 *      SHA-256 `${user.id}:1234` admin PIN alignment with `pin-verify.js`.
 *   4. `runClubJaqk24x7FloorHeartbeat` 6-table cash floor + dealer rotation +
 *      player breathing, 16-player waitlist seeding & 45m call expiry, and
 *      3-state autonomous tournament clock math & Level > 15 rollover.
 *   5. `check-subscription.js` Pin 6 compliance, owner PII redaction, and signed
 *      `demo_staff_session` issuance, plus `jaqk-status`, `jaqk-launch`,
 *      `jaqk-heartbeat`, and destructive PIN/billing/staff/venue-name guards.
 *   6. Static source contracts: `pages/commander/demo.js` uses
 *      `completeCommanderLogin` from `src/lib/commander/staffSession` with zero
 *      direct `commander_staff` writes and zero emojis across all Phase 11 files.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { signStaffSession, clearCommanderStaffCacheForTests } from '../../src/lib/commander/auth';
import { mintProbeTicket } from '../../src/lib/probe/ticket.js';
import {
  JAQK_VENUE_ID,
  JAQK_DEMO_EMAIL,
  JAQK_DEMO_PASSWORD,
  JAQK_DEMO_PIN,
  JAQK_DEMO_DISPLAY_NAME,
  DEMO_TWO_FACTOR_DECLINED_KEY,
  isClubJaqkDemoEmail,
  isClubJaqkDemoStaff,
  isClubJaqkDemoPhone,
  isSyntheticCommanderPersonName,
  purgeSyntheticClubJaqkRecords,
  ensureClubJaqkDemoAccount,
  runClubJaqk24x7FloorHeartbeat,
} from '../../src/lib/commander/clubJaqkDemo24x7';

const ROOT = process.cwd();
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

let mockSignInResult = null;

function createTestSupabaseClient(_url, key) {
  // Isolated anon client in jaqk-launch.js uses publishable/anon key for signInWithPassword
  if (key && !String(key).includes('service')) {
    return {
      auth: {
        signInWithPassword: vi.fn(async ({ email, password }) => {
          if (typeof mockSignInResult === 'function') {
            return mockSignInResult({ email, password });
          }
          return (
            mockSignInResult || {
              data: {
                session: {
                  access_token: 'demo-jwt-access-token',
                  refresh_token: 'demo-jwt-refresh-token',
                  user: {
                    id: 'demo-user-1996',
                    email,
                    user_metadata: { full_name: JAQK_DEMO_DISPLAY_NAME, is_demo_sandbox: true },
                  },
                },
                user: {
                  id: 'demo-user-1996',
                  email,
                  user_metadata: { full_name: JAQK_DEMO_DISPLAY_NAME, is_demo_sandbox: true },
                },
              },
              error: null,
            }
          );
        }),
      },
    };
  }
  return harness.client();
}

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: createTestSupabaseClient }));
vi.mock('@supabase/supabase-js', () => ({ createClient: createTestSupabaseClient }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {}, auth: {} },
  rateLimit: () => ({ allowed: true }),
}));
vi.mock('../../src/lib/commander/rateLimit', () => ({
  checkMemoryRateLimit: () => ({ allowed: true, remaining: 39 }),
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', async (importOriginal) => ({
  ...(await importOriginal()),
  logAudit: vi.fn(async () => null),
  logAction: vi.fn(async () => null),
}));

const routes = {};
beforeAll(async () => {
  process.env.COMMANDER_STAFF_SESSION_SECRET = 'w2c-test-staff-session-secret';
  process.env.COMMANDER_PIN_SESSION_SECRET = 'w2c-test-pin-session-secret';
  process.env.SUPABASE_JWT_SECRET = 'w2c-test-jwt-secret';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'w2c-test-service-key';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'sb_publishable_test_anon';

  routes.checkSubscription = (await import('../../pages/api/check-subscription')).default;
  routes.jaqkStatus = (await import('../../pages/api/demo/jaqk-status')).default;
  routes.jaqkLaunch = (await import('../../pages/api/demo/jaqk-launch')).default;
  routes.jaqkHeartbeat = (await import('../../pages/api/demo/jaqk-heartbeat')).default;
  routes.pinSetup = (await import('../../pages/api/admin/pin-setup')).default;
  routes. pinVerifyMod = await import('../../pages/api/admin/pin-verify');
  routes.changePin = (await import('../../pages/api/staff/change-pin')).default;
  routes.manageSubscription = (await import('../../pages/api/manage-subscription')).default;
  routes.createSubscription = (await import('../../pages/api/create-subscription')).default;
  routes.staffById = (await import('../../pages/api/staff/[id]')).default;
  routes.settings = (await import('../../pages/api/settings')).default;
  routes.twilioLocal = await import('../../src/lib/commander/twilio');
  routes.twilioVendor = await import('@smarter-poker/commander-shared/lib/commander/twilio');
}, 120_000);

const REAL_OWNER_USER = {
  id: 'owner-dan-uuid',
  email: 'daniel@bekavactrading.com',
  user_metadata: { full_name: 'Daniel Bekavac' },
};
const DEMO_USER = {
  id: 'demo-user-1996',
  email: JAQK_DEMO_EMAIL,
  user_metadata: { full_name: JAQK_DEMO_DISPLAY_NAME, is_demo_sandbox: true },
};

beforeEach(() => {
  mockSignInResult = null;
  clearCommanderStaffCacheForTests();
  const db = harness.reset({
    poker_venues: [
      {
        id: JAQK_VENUE_ID,
        name: 'Club JAQK',
        city: 'Chicago',
        state: 'IL',
        country: 'US',
        claimed_by: REAL_OWNER_USER.id,
        email: 'daniel@bekavactrading.com',
        phone: '+13125550199',
        commander_enabled: true,
        commander_tier: 'club',
        is_active: true,
        poker_tables: 20,
      },
    ],
    commander_subscriptions: [
      {
        id: 'real-owner-sub-1996',
        venue_id: JAQK_VENUE_ID,
        owner_id: REAL_OWNER_USER.id,
        tier: 'club',
        status: 'active',
        billing_email: 'daniel@bekavactrading.com',
        billing_name: 'Daniel Bekavac Private Billing',
        stripe_customer_id: 'cus_SECRET_REAL_OWNER',
      },
    ],
    commander_staff: [
      staffRow('staff-owner-1996', JAQK_VENUE_ID, 'owner', {
        user_id: REAL_OWNER_USER.id,
        linked_user_id: REAL_OWNER_USER.id,
        email: 'daniel@bekavactrading.com',
        display_name: 'Daniel Bekavac',
      }),
      staffRow('dealer-1', JAQK_VENUE_ID, 'dealer', { display_name: 'Dealer Alex' }),
      staffRow('dealer-2', JAQK_VENUE_ID, 'dealer', { display_name: 'Dealer Maya' }),
      staffRow('dealer-3', JAQK_VENUE_ID, 'dualrate', { display_name: 'Dual-Rate Sam' }),
    ],
    commander_tables: [1, 2, 3, 4, 8, 12, 15, 16, 17].map((num) => ({
      id: `tbl-${num}`,
      venue_id: JAQK_VENUE_ID,
      table_number: num,
      table_name: `Table ${num}`,
      max_seats: 9,
      status: 'available',
      mode: 'cash',
    })),
    commander_games: [],
    commander_waitlist: [],
    commander_tournaments: [],
    commander_admin_pins: [],
    commander_venue_settings: [{ venue_id: JAQK_VENUE_ID, room_open: true }],
    profiles: [],
  });
  installPinLimiter(db);
  db.users['owner-token'] = REAL_OWNER_USER;
  db.users['demo-token'] = DEMO_USER;
  db.client.auth.admin.getUserById = async (uid) => {
    if (uid === DEMO_USER.id) return { data: { user: DEMO_USER }, error: null };
    const created = db.authAdmin.created.find((u) => u.id === uid);
    return created ? { data: { user: created }, error: null } : { data: { user: null }, error: { message: 'not found' } };
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('1. Club JAQK Demo Identity & Real Owner Immunity', () => {
  it('identifies demo@clubjaqk.com while guaranteeing daniel@bekavactrading.com and owner roles return false', () => {
    expect(isClubJaqkDemoEmail('demo@clubjaqk.com')).toBe(true);
    expect(isClubJaqkDemoEmail('  DEMO@ClubJAQK.com ')).toBe(true);
    expect(isClubJaqkDemoEmail('daniel@bekavactrading.com')).toBe(false);

    // Real owner is NEVER flagged as demo staff under any combination
    expect(
      isClubJaqkDemoStaff(
        { id: 'staff-owner-1996', venue_id: 1996, role: 'owner', email: 'daniel@bekavactrading.com' },
        REAL_OWNER_USER,
      ),
    ).toBe(false);
    expect(
      isClubJaqkDemoStaff({ id: 'staff-owner-1996', venue_id: 1996, role: 'owner', display_name: 'Club JAQK Sample Manager' }),
    ).toBe(false);

    // Demo sample manager on venue 1996 returns true
    expect(isClubJaqkDemoStaff({ id: 'demo-staff', venue_id: 1996, role: 'manager', email: 'demo@clubjaqk.com' })).toBe(true);
    expect(isClubJaqkDemoStaff({ id: 'demo-staff', venue_id: 1996, role: 'manager', is_demo: true })).toBe(true);
    expect(isClubJaqkDemoStaff({ id: 'demo-staff', venue_id: 1996, role: 'manager', display_name: JAQK_DEMO_DISPLAY_NAME })).toBe(true);
    expect(isClubJaqkDemoStaff({ id: 'demo-staff', venue_id: 1996, role: 'manager' }, DEMO_USER)).toBe(true);

    // Other venues return false
    expect(isClubJaqkDemoStaff({ id: 'other', venue_id: 1828, role: 'manager', email: 'demo@clubjaqk.com' })).toBe(false);
  });
});

describe('2. Outbound Twilio SMS Quarantine (#25)', () => {
  it('matches 555900xxxx and 55501xxxxx demo phone numbers and rejects real carrier numbers', () => {
    expect(isClubJaqkDemoPhone('+1 (555) 900-1001')).toBe(true);
    expect(isClubJaqkDemoPhone('555-900-9999')).toBe(true);
    expect(isClubJaqkDemoPhone('1-555-014-2233')).toBe(true);
    expect(isClubJaqkDemoPhone('+13125552671')).toBe(false);
    expect(isClubJaqkDemoPhone('+12024561111')).toBe(false);
  });

  it('exports 100% of vendor/commander-shared twilio symbols and simulates Club JAQK / 555 texts with zero network calls', async () => {
    for (const exportName of Object.keys(routes.twilioVendor)) {
      expect(typeof routes.twilioLocal[exportName], `missing twilio export: ${exportName}`).toBe(
        typeof routes.twilioVendor[exportName],
      );
    }
    expect(typeof routes.twilioLocal.sendTournamentNotification).toBe('function');

    const fetchSpy = vi.fn(async () => {
      throw new Error('Network fetch must never execute for Club JAQK quarantined SMS');
    });
    vi.stubGlobal('fetch', fetchSpy);

    const r1 = await routes.twilioLocal.sendSeatNotification('+15559001004', 'Any Venue', '1/3 NLH');
    expect(r1).toMatchObject({ success: true, simulated: true, sid: 'SM_JAQK_DEMO_SIMULATED' });

    const r2 = await routes.twilioLocal.sendSeatNotification('+13124449999', 'Club JAQK', '2/5 NLH');
    expect(r2).toMatchObject({ success: true, simulated: true, sid: 'SM_JAQK_DEMO_SIMULATED' });

    const r3 = await routes.twilioLocal.sendTournamentNotification('+15559001009', 'Club JAQK', 'Nightly Bounty', 'Table 15 Seat 4');
    expect(r3).toMatchObject({ success: true, simulated: true, sid: 'SM_JAQK_DEMO_SIMULATED' });

    const r4 = await routes.twilioLocal.sendSMS('555-019-8877', 'Test sample message');
    expect(r4).toMatchObject({ success: true, simulated: true, sid: 'SM_JAQK_DEMO_SIMULATED' });

    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('3. ensureClubJaqkDemoAccount & 24/7 Autonomous Floor Heartbeat', () => {
  it('idempotently provisions demo@clubjaqk.com, manager permissions, and SHA-256 admin PIN hash matching pin-verify.js', async () => {
    const first = await ensureClubJaqkDemoAccount(harness.client());
    expect(first.user.email).toBe(JAQK_DEMO_EMAIL);
    expect(first.staff).toMatchObject({
      venue_id: JAQK_VENUE_ID,
      email: JAQK_DEMO_EMAIL,
      display_name: JAQK_DEMO_DISPLAY_NAME,
      role: 'manager',
      is_active: true,
    });
    expect(first.staff.permissions).toMatchObject({
      manage_games: true,
      manage_waitlist: true,
      manage_tournaments: true,
      manage_tables: true,
    });

    const expectedSha = routes.pinVerifyMod.deriveLegacyAdminPinSha256(first.user.id, JAQK_DEMO_PIN);
    expect(first.pinHash).toBe(expectedSha);
    expect(harness.db.tables.commander_admin_pins[0]).toMatchObject({
      user_id: first.user.id,
      pin_hash: expectedSha,
      fail_count: 0,
      locked_until: null,
    });

    // Second call reuses existing staff row without creating a duplicate user or duplicate staff row
    const createdBefore = harness.db.authAdmin.created.length;
    const second = await ensureClubJaqkDemoAccount(harness.client());
    expect(second.user.id).toBe(first.user.id);
    expect(harness.db.authAdmin.created.length).toBe(createdBefore);
    const demoStaffRows = harness.db.tables.commander_staff.filter((s) => s.email === JAQK_DEMO_EMAIL);
    expect(demoStaffRows).toHaveLength(1);
  });

  it('maintains 6 cash games, 16 demo waitlist entries, and ticks/rolls over 3-state live tournaments 24/7', async () => {
    const baseNow = new Date('2026-12-30T18:00:00.000Z');

    // Seed a stale registration tournament from 3 days ago + an expired >45m called waitlist entry
    harness.db.tables.commander_tournaments.push({
      id: 'stale-reg-dec26',
      venue_id: JAQK_VENUE_ID,
      name: 'Frozen Old Registration Event',
      tournament_type: 'freezeout',
      status: 'registration',
      buyin_amount: 100,
      starting_chips: 15000,
      scheduled_start: '2026-12-26T18:00:00.000Z',
    });
    harness.db.tables.commander_waitlist.push({
      id: 'old-called-1',
      venue_id: JAQK_VENUE_ID,
      game_type: 'nlh',
      stakes: '1/2',
      player_name: 'Harrison Reed',
      player_phone: '+15559001099',
      position: 1,
      status: 'called',
      last_called_at: '2026-12-30T16:30:00.000Z',
    });

    const hb1 = await runClubJaqk24x7FloorHeartbeat(harness.client(), { now: baseNow });
    expect(hb1).toMatchObject({
      ok: true,
      venueId: JAQK_VENUE_ID,
      venueName: 'Club JAQK',
      runningCashGamesCount: 6,
    });
    expect(hb1.activeWaitlistCount).toBeGreaterThanOrEqual(14);
    expect(hb1.liveTournament).toMatchObject({
      name: 'Club JAQK 24/7 Live Deepstack Championship',
      currentLevel: 3,
      levelTimeRemaining: 540,
    });
    expect(hb1.registeringTournament?.name).toBe('Club JAQK Nightly $5K GTD Bounty Turbo');
    expect(hb1.completedTournament?.name).toBe('Club JAQK Morning High-Hand Deepstack');

    // Stale Dec 26 registration was cleaned up to cancelled
    const staleRow = harness.db.tables.commander_tournaments.find((t) => t.id === 'stale-reg-dec26');
    expect(staleRow.status).toBe('cancelled');

    // Expired >45m called waitlist row transitioned to seated, and all active phones are 555900xxxx
    const oldCalled = harness.db.tables.commander_waitlist.find((w) => w.id === 'old-called-1');
    expect(oldCalled.status).toBe('seated');
    const activeWl = harness.db.tables.commander_waitlist.filter((w) => ['waiting', 'called'].includes(w.status));
    expect(activeWl.every((w) => isClubJaqkDemoPhone(w.player_phone))).toBe(true);

    // 3 tournament tables (15, 16, 17) are in_use with mode = 'tournament'
    const tourneyTables = harness.db.tables.commander_tables.filter((t) => t.mode === 'tournament' && t.status === 'in_use');
    expect(tourneyTables).toHaveLength(3);

    // Advance 32 minutes -> dealer rotates (30m bucket) & live tournament advances from Level 3 to Level 5!
    const dealerBefore = harness.db.tables.commander_games.find((g) => g.status === 'running').dealer_staff_id;
    const later32m = new Date(baseNow.getTime() + 32 * 60 * 1000);
    const hb2 = await runClubJaqk24x7FloorHeartbeat(harness.client(), { now: later32m });
    expect(hb2.liveTournament.currentLevel).toBe(5);
    expect(hb2.liveTournament.id).toBe(hb1.liveTournament.id);
    const dealerAfter = harness.db.tables.commander_games.find((g) => g.status === 'running').dealer_staff_id;
    expect(dealerAfter).not.toBe(dealerBefore);

    // Advance 4 hours -> live tournament exceeds Level 15, rolls over to completed with final_payouts, and spawns fresh Level 3 event!
    const later4h = new Date(baseNow.getTime() + 4 * 60 * 60 * 1000);
    const hb3 = await runClubJaqk24x7FloorHeartbeat(harness.client(), { now: later4h });
    expect(hb3.liveTournament.id).not.toBe(hb1.liveTournament.id);
    expect(hb3.liveTournament.currentLevel).toBe(3);

    const rolledTournament = harness.db.tables.commander_tournaments.find((t) => t.id === hb1.liveTournament.id);
    expect(rolledTournament.status).toBe('completed');
    expect(rolledTournament.players_remaining).toBe(1);
    expect(Array.isArray(rolledTournament.final_payouts)).toBe(true);
    expect(rolledTournament.final_payouts[0]).toMatchObject({ place: 1, amount: 4200 });
  });
});

describe('4. Demo API Endpoints & Destructive Sandbox Guards', () => {
  it('check-subscription mints sanitized demoSubscription + manager staff_session with zero real owner PII', async () => {
    const res = await call(routes.checkSubscription, {
      method: 'POST',
      headers: { authorization: 'Bearer demo-token' },
      body: { preferred_venue_id: 1996 },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.subscription).toMatchObject({
      id: 'club-jaqk-demo-sub-1996',
      venue_id: JAQK_VENUE_ID,
      tier: 'club',
      status: 'active',
      billing_name: 'Club JAQK 24/7 Sample Account',
      is_demo: true,
    });
    expect(res.body.staff_session).toMatchObject({
      user_id: DEMO_USER.id,
      venue_id: JAQK_VENUE_ID,
      role: 'manager',
      is_demo: true,
    });
    expect(typeof res.body.staff_session.sig).toBe('string');

    // Zero leak of real owner email, Stripe customer ID, or claimed_by UUID anywhere in response
    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain('daniel@bekavactrading.com');
    expect(serialized).not.toContain('cus_SECRET_REAL_OWNER');
    expect(serialized).not.toContain(REAL_OWNER_USER.id);

    // Real owner signing in still receives their real owner role & subscription untouched
    const ownerRes = await call(routes.checkSubscription, {
      method: 'POST',
      headers: { authorization: 'Bearer owner-token' },
      body: {},
    });
    expect(ownerRes.statusCode).toBe(200);
    expect(ownerRes.body.staff_session.role).toBe('owner');
    expect(ownerRes.body.subscription.id).toBe('real-owner-sub-1996');
  });

  it('jaqk-status, jaqk-launch, and jaqk-heartbeat enforce auth, caching, and self-healing sign-in', async () => {
    // Public GET jaqk-status lazily boots the 24/7 floor and sets edge cache header
    const statusRes = await call(routes.jaqkStatus, { method: 'GET' });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.getHeader('cache-control')).toBe('public, max-age=15, stale-while-revalidate=45');
    expect(statusRes.body.floor.runningCashGamesCount).toBe(6);
    expect(statusRes.body.credentials).toEqual({
      email: JAQK_DEMO_EMAIL,
      password: JAQK_DEMO_PASSWORD,
      pin: JAQK_DEMO_PIN,
      launchUrl: 'https://smarter.poker/commander/demo',
    });
    expect(JSON.stringify(statusRes.body)).not.toContain('daniel@bekavactrading.com');

    // POST jaqk-launch self-heals password mismatch on first attempt and sets PIN cookie
    let attempts = 0;
    mockSignInResult = () => {
      attempts += 1;
      if (attempts === 1) {
        return { data: { session: null, user: null }, error: { message: 'Invalid login credentials' } };
      }
      return {
        data: {
          session: {
            access_token: 'healed-demo-access',
            refresh_token: 'healed-demo-refresh',
            user: DEMO_USER,
          },
          user: DEMO_USER,
        },
        error: null,
      };
    };
    const launchRes = await call(routes.jaqkLaunch, { method: 'POST', body: {} });
    expect(launchRes.statusCode).toBe(200);
    expect(attempts).toBe(2);
    expect(launchRes.body).toMatchObject({
      ok: true,
      access_token: 'healed-demo-access',
      refresh_token: 'healed-demo-refresh',
    });
    expect(String(launchRes.getHeader('set-cookie') || '')).toContain('commander_admin_session=');

    // POST jaqk-heartbeat rejects unauthenticated callers, accepts signed probe ticket and demo bearer
    const unauthHb = await call(routes.jaqkHeartbeat, { method: 'POST', body: {} });
    expect(unauthHb.statusCode).toBe(401);

    const ticket = mintProbeTicket(process.env.SUPABASE_JWT_SECRET);
    const ticketHb = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      headers: { 'x-probe-ticket': ticket },
      body: { forceReset: true },
    });
    expect(ticketHb.statusCode).toBe(200);
    expect(ticketHb.body).toMatchObject({ ok: true, auth: 'internal-scheduler', forceReset: true });

    const demoHb = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      headers: { authorization: 'Bearer demo-token' },
      body: { forceReset: true },
    });
    expect(demoHb.statusCode).toBe(200);
    expect(demoHb.body).toMatchObject({ ok: true, auth: 'demo-session', forceReset: true });
  });

  it('blocks PIN rotation, Stripe billing, staff owner/demo deletion, and Club JAQK rename in demo mode', async () => {
    const ensured = await ensureClubJaqkDemoAccount(harness.client());
    const demoSession = signStaffSession({
      id: ensured.staff.id,
      user_id: DEMO_USER.id,
      venue_id: JAQK_VENUE_ID,
      role: 'manager',
      email: JAQK_DEMO_EMAIL,
      display_name: JAQK_DEMO_DISPLAY_NAME,
      is_demo: true,
    });
    const demoHeaders = {
      'x-staff-session': JSON.stringify(demoSession),
      authorization: 'Bearer demo-token',
    };

    // 1. Admin PIN setup locked at 1234
    const pinRes = await call(routes.pinSetup, {
      method: 'POST',
      headers: { authorization: 'Bearer demo-token' },
      body: { pin: '9999', current_pin: '1234' },
    });
    expect(pinRes.statusCode).toBe(403);
    expect(pinRes.body.demo_protected).toBe(true);

    // 2. Self-service staff PIN change locked
    const staffPinRes = await call(routes.changePin, {
      method: 'POST',
      headers: demoHeaders,
      body: { current_pin: '1234', new_pin: '5829' },
    });
    expect(staffPinRes.statusCode).toBe(403);
    expect(staffPinRes.body.demo_protected).toBe(true);

    // 3. Stripe billing portal & new subscription creation blocked
    const manageSubRes = await call(routes.manageSubscription, {
      method: 'POST',
      headers: demoHeaders,
      body: {},
    });
    expect(manageSubRes.statusCode).toBe(403);
    expect(manageSubRes.body.demo_protected).toBe(true);

    const createSubRes = await call(routes.createSubscription, {
      method: 'POST',
      body: {
        selectedTier: 'club',
        clubInfo: { name: 'Fake Fork' },
        ownerInfo: { name: 'Demo', email: JAQK_DEMO_EMAIL, phone: '+15559001001' },
      },
    });
    expect(createSubRes.statusCode).toBe(403);
    expect(createSubRes.body.demo_protected).toBe(true);

    // 4. Demo manager cannot modify or delete owner staff row or demo@clubjaqk.com row
    const delOwnerRes = await call(routes.staffById, {
      method: 'DELETE',
      query: { id: 'staff-owner-1996' },
      headers: demoHeaders,
    });
    expect(delOwnerRes.statusCode).toBe(403);

    const patchDemoSelfRes = await call(routes.staffById, {
      method: 'PATCH',
      query: { id: ensured.staff.id },
      headers: demoHeaders,
      body: { is_active: false },
    });
    expect(patchDemoSelfRes.statusCode).toBe(403);
    expect(patchDemoSelfRes.body.demo_protected).toBe(true);

    // 5. Demo manager cannot rename Club JAQK in Settings
    const renameVenueRes = await call(routes.settings, {
      method: 'PUT',
      headers: demoHeaders,
      body: { venue_profile: { name: 'Hijacked Room Name' } },
    });
    expect(renameVenueRes.statusCode).toBe(403);
    expect(renameVenueRes.body.demo_protected).toBe(true);
    expect(harness.db.tables.poker_venues[0].name).toBe('Club JAQK');
  });
});

describe('5. Static Source Laws (completeCommanderLogin authority & zero-emoji law)', () => {
  it('pages/commander/demo.js uses completeCommanderLogin and never writes commander_staff directly', () => {
    const demoPageSrc = read('pages/commander/demo.js');
    expect(demoPageSrc).toMatch(
      /import\s*\{[^}]*\bcompleteCommanderLogin\b[^}]*\}\s*from\s*['"]\.\.\/\.\.\/src\/lib\/commander\/staffSession['"]/,
    );
    expect(demoPageSrc).toMatch(/\bcompleteCommanderLogin\s*\(/);
    expect(demoPageSrc).not.toMatch(/localStorage\.setItem\(\s*['"]commander_staff['"]/);
    expect(demoPageSrc.indexOf("sessionStorage.setItem('commander_return_url'")).toBeGreaterThan(-1);
    expect(demoPageSrc.indexOf("sessionStorage.setItem('commander_return_url'")).toBeLessThan(
      demoPageSrc.indexOf('completeCommanderLogin('),
    );
  });

  it('contains zero emoji pictographs across all Phase 11 Club JAQK source files', () => {
    const emojiRe = /\p{Extended_Pictographic}/u;
    const files = [
      'src/lib/commander/clubJaqkDemo24x7.js',
      'src/lib/commander/twilio.js',
      'pages/api/demo/jaqk-status.js',
      'pages/api/demo/jaqk-launch.js',
      'pages/api/demo/jaqk-heartbeat.js',
      'pages/commander/demo.js',
      'pages/commander/login.js',
      'src/components/commander/demo/ClubJaqkDemoSandboxBar.jsx',
    ];
    for (const f of files) {
      expect(emojiRe.test(read(f)), `${f} must contain zero emojis`).toBe(false);
    }
    expect(emojiRe.test(read('src/components/commander/security/StaffTwoFactorPrompt.jsx'))).toBe(false);
  });

  it('uses human manager display name Marcus Sterling, stamps 2FA opt-out metadata, purges synthetic Test member names, and renders sleek collapsible Hide/Show dock', async () => {
    expect(JAQK_DEMO_DISPLAY_NAME).toBe('Marcus Sterling');
    expect(isSyntheticCommanderPersonName('Test', 'Aspen')).toBe(true);
    expect(isSyntheticCommanderPersonName('Test Player 04')).toBe(true);
    expect(isSyntheticCommanderPersonName('Club JAQK Sample Manager')).toBe(true);
    expect(isSyntheticCommanderPersonName('Pat Cashier')).toBe(true);
    expect(isSyntheticCommanderPersonName('Marcus', 'Chen', 'marcus.chen@gmail.com')).toBe(false);
    expect(isSyntheticCommanderPersonName('Marcus Sterling', '', JAQK_DEMO_EMAIL)).toBe(false);

    harness.db.tables.commander_members = [
      { id: 'm-bad-1', venue_id: JAQK_VENUE_ID, member_number: 'JAQK-T1', first_name: 'Test', last_name: 'Aspen', email: 'test.aspen@clubjaqk.local' },
      { id: 'm-bad-2', venue_id: JAQK_VENUE_ID, member_number: 'JAQK-T2', first_name: 'Sample', last_name: 'User', email: 'user@example.com' },
      { id: 'm-good-1', venue_id: JAQK_VENUE_ID, member_number: 'JAQK-00099', first_name: 'Gavin', last_name: 'Sharp', email: 'gavin.sharp@gmail.com' },
    ];
    harness.db.tables.commander_waitlist.push({
      id: 'wl-bad-1',
      venue_id: JAQK_VENUE_ID,
      player_name: 'Test Player 12',
      player_phone: '+15559001088',
      status: 'waiting',
    });
    harness.db.tables.commander_tournaments.push({
      id: 't-bad-1',
      venue_id: JAQK_VENUE_ID,
      name: 'Test Freeroll E2E',
      status: 'cancelled',
    });
    harness.db.tables.commander_staff.push(
      staffRow('staff-pat', JAQK_VENUE_ID, 'cashier', { display_name: 'Pat Cashier' }),
    );

    const purgeResult = await purgeSyntheticClubJaqkRecords(harness.client(), JAQK_VENUE_ID);
    expect(purgeResult).toMatchObject({
      deletedMembers: 2,
      deletedWaitlist: 1,
      deletedTournaments: 1,
      renamedStaff: 1,
    });
    expect(harness.db.tables.commander_members.some((m) => isSyntheticCommanderPersonName(m.first_name, m.last_name, m.email))).toBe(false);
    expect(harness.db.tables.commander_members.length).toBeGreaterThanOrEqual(8);
    expect(harness.db.tables.commander_staff.find((s) => s.id === 'staff-pat').display_name).toBe('Patrick Callahan');

    const ensured = await ensureClubJaqkDemoAccount(harness.client());
    expect(ensured.staff.display_name).toBe('Marcus Sterling');

    const barSrc = read('src/components/commander/demo/ClubJaqkDemoSandboxBar.jsx');
    expect(barSrc).toContain('data-testid="jaqk-demo-collapse-btn"');
    expect(barSrc).toContain('overflow-x-auto');
    expect(barSrc).toContain('flex-nowrap');
    expect(barSrc).toContain('window.localStorage?.setItem(COLLAPSED_STORAGE_KEY');
    expect(DEMO_TWO_FACTOR_DECLINED_KEY).toBe('commander_two_factor_prompt_declined');
  });
});
