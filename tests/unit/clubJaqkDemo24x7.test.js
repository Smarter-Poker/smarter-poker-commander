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
import { transformSync } from 'esbuild';
import { harness, call, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { signStaffSession, clearCommanderStaffCacheForTests } from '../../src/lib/commander/auth';
import { signPhoneProof } from '../../src/lib/commander/phoneProof';
import { mintProbeTicket } from '../../src/lib/probe/ticket.js';
import {
  JAQK_VENUE_ID,
  JAQK_DEMO_EMAIL,
  JAQK_DEMO_PASSWORD,
  JAQK_DEMO_PIN,
  JAQK_DEMO_DISPLAY_NAME,
  DEMO_TWO_FACTOR_DECLINED_KEY,
  PROSPECT_CONTEXT_SESSION_KEY,
  GM_TOUR_SESSION_KEY,
  JAQK_OUTREACH_COOKIE_NAME,
  JAQK_GM_TOUR_STEPS,
  isClubJaqkDemoEmail,
  isClubJaqkDemoStaff,
  isClubJaqkDemoPhone,
  isSyntheticCommanderPersonName,
  normalizeProspectContactEmail,
  extractProspectContextFromQuery,
  resolveJaqkDemoSurfaceKey,
  mergeExploredDemoSurfaces,
  recordJaqkOutreachDemoEngagement,
  requestJaqkCustomRoomMirror,
  notifyWorldHubCommanderTrialProvisioned,
  purgeSyntheticClubJaqkRecords,
  ensureClubJaqkDemoAccount,
  runClubJaqk24x7FloorHeartbeat,
  checkClubJaqk24x7FloorFreshness,
  JAQK_SAFE_AVATAR_URL,
  distributeExactTournamentStacks,
  JAQK_SECONDARY_TOURNAMENT_NAME,
} from '../../src/lib/commander/clubJaqkDemo24x7';
import { isPublicTournamentRow, isClubJaqkSampleVenueId } from '../../src/lib/commander/publicVisibility';
import { isTableSeatPaid } from '../../src/lib/commander/tournamentEntryPaid';
import {
  extractProspectContextFromQuery as extractProspectFromClientModule,
  JAQK_GM_TOUR_STEPS as gmTourStepsFromClientModule,
  readTabGmTourProgress,
  markTabGmTourStepVisited,
  buildSelfServeTrialRegisterHref,
  resolveRegisterProspectPrefill,
  resolveStarterBlueprintKey,
  resolveTrialFastTrackPrefill,
  normalizeProspectCallbackPhone,
  normalizeProspectVertical,
  notifyWorldHubTrialStarted,
} from '../../src/lib/commander/clubJaqkDemoProspect';
import { ROOM_STARTER_BLUEPRINTS } from '../../src/lib/commander/sandboxMode';
import * as clubJaqkDemoProspectMod from '../../src/lib/commander/clubJaqkDemoProspect';
import * as sandboxBarMod from '../../src/components/commander/demo/ClubJaqkDemoSandboxBar';
import * as safeRedirectPathMod from '../../src/lib/commander/safeRedirectPath';

const {
  extractProspectContextFromQuery: extractProspectFromSandboxBar,
  formatShortMirrorOrgLabel,
  readTabProspectContext,
  saveTabProspectContext,
  buildUseInMyRoomHref,
  buildAbsoluteSelfServeTrialUrl,
  copySelfServeTrialLinkToClipboard,
  normalizeOwnerProposalEmail,
  resolveOwnerProposalPrefill,
  buildOwnerProposalRequestPayload,
  buildSetupCallRequestPayload,
  SETUP_CALL_SLOTS,
} = sandboxBarMod;

function loadDemoPageExports() {
  const src = readFileSync(join(process.cwd(), 'pages/commander/demo.js'), 'utf8');
  const { code } = transformSync(src, { loader: 'jsx', format: 'cjs' });
  const mod = { exports: {} };
  const customRequire = (id) => {
    if (id.endsWith('/clubJaqkDemoProspect')) return clubJaqkDemoProspectMod;
    if (id.endsWith('/ClubJaqkDemoSandboxBar')) return sandboxBarMod;
    if (id.endsWith('/safeRedirectPath')) return safeRedirectPathMod;
    if (id.endsWith('/staffSession')) return { completeCommanderLogin: vi.fn(async () => true) };
    if (id.endsWith('/SEOHead')) return { default: () => null };
    if (id === 'react') {
      return {
        default: { createElement: () => null },
        createElement: () => null,
        useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
        useEffect: () => {},
        useCallback: (fn) => fn,
        useRef: (v) => ({ current: v }),
      };
    }
    if (id === 'next/router') return { useRouter: () => ({ query: {}, isReady: true }) };
    if (id === 'next/link') return { default: () => null };
    if (id === 'lucide-react') return new Proxy({}, { get: () => () => null });
    throw new Error(`Unexpected require in demo.js test loader: ${id}`);
  };
  const fn = new Function('exports', 'require', 'module', code);
  fn(mod.exports, customRequire, mod);
  return mod.exports;
}

const {
  resolveDemoSurfaceTarget,
  extractDemoQueryProspect,
  resolveBrowserQueryProspect,
  mergeDemoProspectPrefill,
} = loadDemoPageExports();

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
  const jaqkLaunchMod = await import('../../pages/api/demo/jaqk-launch');
  routes.jaqkLaunch = jaqkLaunchMod.default;
  routes.extractOutreachTokenFromLaunchRequest =
    jaqkLaunchMod.extractOutreachTokenFromLaunchRequest;
  const jaqkHeartbeatMod = await import('../../pages/api/demo/jaqk-heartbeat');
  routes.jaqkHeartbeat = jaqkHeartbeatMod.default;
  routes.dispatchJaqkOwnerProposalToHub = jaqkHeartbeatMod.dispatchJaqkOwnerProposalToHub;
  routes.validateOwnerProposalEmail = jaqkHeartbeatMod.validateOwnerProposalEmail;
  routes.extractOwnerProposalOutreachToken = jaqkHeartbeatMod.extractOwnerProposalOutreachToken;
  routes.pinSetup = (await import('../../pages/api/admin/pin-setup')).default;
  routes. pinVerifyMod = await import('../../pages/api/admin/pin-verify');
  routes.changePin = (await import('../../pages/api/staff/change-pin')).default;
  routes.manageSubscription = (await import('../../pages/api/manage-subscription')).default;
  routes.createSubscription = (await import('../../pages/api/create-subscription')).default;
  routes.staffById = (await import('../../pages/api/staff/[id]')).default;
  routes.staffIndex = (await import('../../pages/api/staff/index')).default;
  routes.staffWebauthn = (await import('../../pages/api/staff/webauthn')).default;
  routes.staffGenerateClaim = (await import('../../pages/api/staff/generate-claim')).default;
  routes.devicesRevoke = (await import('../../pages/api/devices/revoke')).default;
  routes.closeDay = (await import('../../pages/api/close-day')).default;
  routes.settings = (await import('../../pages/api/settings')).default;
  routes.tablesIndex = (await import('../../pages/api/tables/index')).default;
  routes.tournamentsIndex = (await import('../../pages/api/tournaments/index')).default;
  routes.liveClock = (await import('../../pages/api/displays/live-clock')).default;
  routes.tournamentLifecycleCron = (await import('../../pages/api/cron/tournament-lifecycle')).default;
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
    harness.db.tables.commander_venue_settings[0].desk_customization = {
      last_daily_factory_reset_ct_date: '2026-12-30',
      jaqk_reset_epoch: 1,
    };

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

    // 5 tournament tables (15, 16, 17 for NLH Deepstack + 18, 19 for PLO Bounty) are in_use with mode = 'tournament'
    const tourneyTables = harness.db.tables.commander_tables.filter((t) => t.mode === 'tournament' && t.status === 'in_use');
    expect(tourneyTables).toHaveLength(5);
    expect(hb1.runningTournamentsCount).toBe(2);
    expect(hb1.secondaryLiveTournament?.name).toBe(JAQK_SECONDARY_TOURNAMENT_NAME);
    expect(hb1.seatedCashPlayersCount).toBeGreaterThanOrEqual(42);
    expect(hb1.seatedTournamentPlayersCount).toBeGreaterThanOrEqual(30);
    expect(hb1.playersInRoomCount).toBe(hb1.seatedCashPlayersCount + hb1.seatedTournamentPlayersCount);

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

  it('contains zero emoji pictographs and keeps client bundles free of server-only clubJaqkDemo24x7 imports', () => {
    const emojiRe = /\p{Extended_Pictographic}/u;
    const files = [
      'src/lib/commander/clubJaqkDemo24x7.js',
      'src/lib/commander/clubJaqkDemoProspect.js',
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
    expect(read('src/lib/commander/clubJaqkDemoProspect.js')).not.toMatch(/\bnode:/);
    expect(read('pages/commander/demo.js')).not.toContain('clubJaqkDemo24x7');
    expect(read('src/components/commander/demo/ClubJaqkDemoSandboxBar.jsx')).not.toContain('clubJaqkDemo24x7');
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
    expect(barSrc).toContain('data-testid="jaqk-use-in-my-room-link"');
    expect(barSrc).toContain('overflow-x-auto');
    expect(barSrc).toContain('flex-nowrap');
    expect(barSrc).toContain('window.localStorage?.setItem(COLLAPSED_STORAGE_KEY');
    expect(barSrc).not.toMatch(/role\s*=\s*["']dialog["']/i);
    expect(barSrc).not.toMatch(/localStorage\??\.setItem\(\s*PROSPECT_CONTEXT_SESSION_KEY/);
    expect(DEMO_TWO_FACTOR_DECLINED_KEY).toBe('commander_two_factor_prompt_declined');
  });
});

describe('6. Phase 13 Outreach Attribution, Tab Isolation & In-Place Multi-Visitor Reset (#5b, #10, #19)', () => {
  it('isolates prospect context strictly in window.sessionStorage per tab and builds 1-click Use In My Room prefill URLs (#10, #19)', () => {
    expect(PROSPECT_CONTEXT_SESSION_KEY).toBe('jaqk_prospect_context');
    expect(JAQK_OUTREACH_COOKIE_NAME).toBe('sp_jaqk_outreach');
    expect(buildUseInMyRoomHref(null)).toBe('https://smarter.poker/start/poker-club?demo=jaqk');

    const sharedLocal = new Map();
    const tabASession = new Map();
    const tabBSession = new Map();
    const makeStore = (map) => ({
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
    });

    // Tab A: Prospect from Lone Star Card House
    vi.stubGlobal('window', {
      localStorage: makeStore(sharedLocal),
      sessionStorage: makeStore(tabASession),
    });
    vi.stubGlobal('document', { cookie: '' });

    const tokenA = 'ao_0123456789abcdef0123456789ab';
    const savedA = saveTabProspectContext({
      outreachToken: tokenA,
      organizationName: 'Lone Star Card House',
      city: 'Houston',
      state: 'tx',
      venueId: 2104,
      venueSlug: 'lone-star-card-house',
      pokerTables: 18,
    });
    expect(savedA).toMatchObject({
      outreachToken: tokenA,
      organizationName: 'Lone Star Card House',
      city: 'Houston',
      state: 'TX',
      venueId: 2104,
      venueSlug: 'lone-star-card-house',
      pokerTables: 18,
    });
    expect(sharedLocal.size).toBe(0);
    expect(tabASession.has('jaqk_prospect_context')).toBe(true);

    const hrefA = buildUseInMyRoomHref(readTabProspectContext());
    const parsedA = new URL(hrefA);
    expect(parsedA.origin + parsedA.pathname).toBe('https://smarter.poker/start/poker-club');
    expect(parsedA.searchParams.get('demo')).toBe('jaqk');
    expect(parsedA.searchParams.get('outreach')).toBe(tokenA);
    expect(parsedA.searchParams.get('org')).toBe('Lone Star Card House');
    expect(parsedA.searchParams.get('city')).toBe('Houston');
    expect(parsedA.searchParams.get('state')).toBe('TX');
    expect(parsedA.searchParams.get('venue')).toBe('lone-star-card-house');
    expect(parsedA.searchParams.get('tables')).toBe('18');

    // Tab B: Concurrent anonymous manager in separate tab sees ZERO bleed from Tab A
    vi.stubGlobal('window', {
      localStorage: makeStore(sharedLocal),
      sessionStorage: makeStore(tabBSession),
    });
    expect(readTabProspectContext()).toBeNull();
    expect(buildUseInMyRoomHref(readTabProspectContext())).toBe(
      'https://smarter.poker/start/poker-club?demo=jaqk',
    );

    // Cookie fallback when sp_jaqk_outreach cookie was set on redirect in Tab B
    const tokenB = 'ao_fedcba9876543210fedcba987654';
    vi.stubGlobal('document', { cookie: `other=1; sp_jaqk_outreach=${tokenB}` });
    expect(readTabProspectContext()).toMatchObject({ outreachToken: tokenB });
  });

  it('bridges demo launch & surface switches to World Hub record_demo_engagement with PII scrubbing & fault isolation (#5b)', async () => {
    const token = 'ao_abcdef0123456789abcdef012345';
    let storedLaunchedAt = null;
    let storedSurfaces = [];
    const hubRequests = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init = {}) => {
        const body = JSON.parse(String(init.body || '{}'));
        hubRequests.push({ url: String(url), method: init.method, body });
        const isFirstDemoLaunch = !storedLaunchedAt;
        if (!storedLaunchedAt) {
          storedLaunchedAt = '2026-12-30T22:35:00.000Z';
        }
        storedSurfaces = mergeExploredDemoSurfaces(storedSurfaces, body.surface, 12);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            isFirstDemoLaunch,
            surfacesExplored: storedSurfaces,
            prefill: {
              outreachToken: token,
              organizationName: 'Austin Social Card Club',
              city: 'Austin',
              state: 'TX',
              venueId: 2290,
              venueSlug: 'austin-social-card-club',
              pokerTables: 24,
              vertical: 'poker_clubs',
              // Simulate extra sensitive keys to prove Commander strips any unexpected PII
              prospectEmail: 'private.owner@austincardroom.com',
              prospectPhone: '+15125550177',
            },
          }),
        };
      }),
    );

    // 1. First launch on Waitlist Desk bridges to World Hub and returns sanitized room prefill
    const firstLaunch = await call(routes.jaqkLaunch, {
      method: 'POST',
      body: { surface: '/commander/waitlist/desk', outreachToken: token },
    });
    expect(firstLaunch.statusCode).toBe(200);
    expect(hubRequests).toHaveLength(1);
    expect(hubRequests[0]).toMatchObject({
      url: 'https://smarter.poker/api/growth/capture',
      method: 'POST',
      body: {
        action: 'record_demo_engagement',
        outreachToken: token,
        surface: 'waitlist',
      },
    });
    expect(firstLaunch.body.prospectPrefill).toEqual({
      outreachToken: token,
      organizationName: 'Austin Social Card Club',
      city: 'Austin',
      state: 'TX',
      venueId: 2290,
      venueSlug: 'austin-social-card-club',
      pokerTables: 24,
      vertical: 'poker_clubs',
    });
    const rawJson = JSON.stringify(firstLaunch.body);
    expect(rawJson).not.toContain('private.owner@austincardroom.com');
    expect(rawJson).not.toContain('+15125550177');

    // 2. Second launch by same prospect on Cashier appends surface idempotently
    const secondLaunch = await call(routes.jaqkLaunch, {
      method: 'POST',
      body: { surface: '/commander/cashier', outreachToken: token },
    });
    expect(secondLaunch.statusCode).toBe(200);
    expect(storedSurfaces).toEqual(['waitlist', 'cashier']);

    // 3. Lightweight surface tracking via jaqk-heartbeat appends unique surfaces (capped at 12)
    const trackRes1 = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      headers: { authorization: 'Bearer demo-token' },
      body: { trackSurface: '/commander/tournaments', outreachToken: token },
    });
    expect(trackRes1.statusCode).toBe(200);
    expect(trackRes1.body).toMatchObject({
      ok: true,
      trackedSurface: 'tournaments',
      demoSurfacesExplored: ['waitlist', 'cashier', 'tournaments'],
    });

    // Duplicate surface post is idempotent
    const trackDup = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      headers: { authorization: 'Bearer demo-token' },
      body: { trackSurface: 'waitlist', outreachToken: token },
    });
    expect(trackDup.body.demoSurfacesExplored).toEqual(['waitlist', 'cashier', 'tournaments']);

    // 4. Fault isolation: if World Hub fetch rejects, jaqk-launch still succeeds with 200 OK
    const failingEngagement = await recordJaqkOutreachDemoEngagement({
      outreachToken: token,
      surface: 'kiosk',
      fetchImpl: async () => {
        throw new Error('Upstream Hub Timeout');
      },
    });
    expect(failingEngagement).toBeNull();

    // Max-12 cap helper verification
    expect(resolveJaqkDemoSurfaceKey('/commander/displays/waitlist')).toBe('tv');
    expect(resolveJaqkDemoSurfaceKey('/commander/table-tablets')).toBe('ipad');
    const twelve = mergeExploredDemoSurfaces(
      ['dashboard', 'waitlist', 'tables', 'tournaments', 'tv', 'ipad', 'cashier', 'kiosk', 'members', 'promotions', 'reports', 'analytics'],
      'settings',
      12,
    );
    expect(twelve).toHaveLength(12);
    expect(twelve).not.toContain('settings');
  });

  it('re-hydrates cash games, waitlist, and live tournaments IN-PLACE on forceReset without deleting active row IDs under concurrent visitors (#19)', async () => {
    const t0 = new Date('2026-12-30T20:00:00.000Z');
    const initial = await runClubJaqk24x7FloorHeartbeat(harness.client(), { now: t0 });
    expect(initial.runningCashGamesCount).toBe(6);

    const initialGameIds = harness.db.tables.commander_games
      .filter((g) => g.status === 'running')
      .map((g) => g.id)
      .sort();
    const initialWaitlistIds = harness.db.tables.commander_waitlist
      .filter((w) => ['waiting', 'called'].includes(w.status))
      .map((w) => w.id)
      .sort();
    const initialRunningTourneyId = initial.liveTournament.id;
    const initialRegTourneyId = initial.registeringTournament.id;

    // Simulate Visitor A mutating a running game's seat count, opening an extra rogue game, and adding a synthetic test waitlist player
    harness.db.tables.commander_games[0].current_players = 2;
    harness.db.tables.commander_games.push({
      id: 'rogue-extra-game-99',
      venue_id: JAQK_VENUE_ID,
      table_id: 'tbl-15',
      game_type: 'nlh',
      stakes: '10/25',
      status: 'running',
      current_players: 4,
    });
    harness.db.tables.commander_waitlist.push({
      id: 'wl-synthetic-99',
      venue_id: JAQK_VENUE_ID,
      player_name: 'Test Player 99',
      player_phone: '+15559001999',
      status: 'waiting',
      game_type: 'nlh',
      stakes: '1/2',
      position: 99,
    });

    const tReset = new Date(t0.getTime() + 18 * 60 * 1000);
    const afterReset = await runClubJaqk24x7FloorHeartbeat(harness.client(), {
      forceReset: true,
      now: tReset,
    });

    expect(afterReset.runningCashGamesCount).toBe(6);
    const resetGameIds = harness.db.tables.commander_games
      .filter((g) => g.status === 'running')
      .map((g) => g.id)
      .sort();
    expect(resetGameIds).toEqual(initialGameIds);
    expect(harness.db.tables.commander_games.find((g) => g.id === 'rogue-extra-game-99').status).toBe('closed');
    expect(harness.db.tables.commander_games[0].current_players).toBeGreaterThanOrEqual(7);

    // Synthetic waitlist row purged while all 16 canonical waitlist row IDs stayed stable in-place
    expect(harness.db.tables.commander_waitlist.find((w) => w.id === 'wl-synthetic-99')).toBeUndefined();
    const resetWaitlistIds = harness.db.tables.commander_waitlist
      .filter((w) => ['waiting', 'called'].includes(w.status))
      .map((w) => w.id)
      .sort();
    expect(resetWaitlistIds).toEqual(initialWaitlistIds);

    // Running & registering tournament IDs preserved in-place for concurrent visitors
    expect(afterReset.liveTournament.id).toBe(initialRunningTourneyId);
    expect(afterReset.liveTournament.currentLevel).toBe(3);
    expect(afterReset.registeringTournament.id).toBe(initialRegTourneyId);
  });
});

describe('7. Phase 14 1-Click Custom Room Mirror & Pre-Filled Venue/Series Demo Deep-Links (#10)', () => {
  it('extractProspectContextFromQuery sanitizes router.query, URLSearchParams, and raw query strings across all re-exports', () => {
    expect(extractProspectContextFromQuery).toBe(extractProspectFromClientModule);
    expect(extractProspectFromSandboxBar).toBe(extractProspectFromClientModule);

    expect(extractProspectContextFromQuery(null)).toBeNull();
    expect(extractProspectContextFromQuery({})).toBeNull();
    expect(extractProspectContextFromQuery('?manual=1&surface=tables')).toBeNull();

    const parsedString = extractProspectContextFromQuery(
      '?org=Texas+Card+House+Austin&city=Austin&state=tx&venue=texas-card-house-austin&venueId=2104&tables=25',
    );
    expect(parsedString).toEqual({
      outreachToken: null,
      organizationName: 'Texas Card House Austin',
      city: 'Austin',
      state: 'TX',
      venueId: 2104,
      venueSlug: 'texas-card-house-austin',
      pokerTables: 25,
      vertical: 'poker_clubs',
    });

    const token = 'ao_0123456789abcdef0123456789ab';
    const parsedRouterObj = extractProspectContextFromQuery({
      org: ['Lodge Card Club', 'Ignored Second'],
      city: 'Round Rock',
      state: 'invalid-state',
      venue: 'lodge-card-club',
      venue_id: '2911',
      tables: '999',
      outreach: token,
      vertical: 'charities',
    });
    expect(parsedRouterObj).toEqual({
      outreachToken: token,
      organizationName: 'Lodge Card Club',
      city: 'Round Rock',
      state: null,
      venueId: 2911,
      venueSlug: 'lodge-card-club',
      pokerTables: 300,
      vertical: 'charities',
    });

    // Rejects forged outreach token while preserving organic room context
    const forgedTokenParsed = extractProspectContextFromQuery(
      new URLSearchParams('org=Aria+Poker+Room&state=NV&outreach=not_an_ao_token'),
    );
    expect(forgedTokenParsed).toMatchObject({
      outreachToken: null,
      organizationName: 'Aria Poker Room',
      state: 'NV',
    });

    // Persist mirrorRequested flag strictly in per-tab sessionStorage
    const tabSession = new Map();
    const sharedLocal = new Map();
    const makeStore = (map) => ({
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
    });
    vi.stubGlobal('window', {
      localStorage: makeStore(sharedLocal),
      sessionStorage: makeStore(tabSession),
    });
    vi.stubGlobal('document', { cookie: '' });

    const initialSaved = saveTabProspectContext(parsedString);
    expect(initialSaved.mirrorRequested).toBeUndefined();
    const afterMirror = saveTabProspectContext({ ...initialSaved, mirrorRequested: true });
    expect(afterMirror.mirrorRequested).toBe(true);
    expect(readTabProspectContext()).toMatchObject({
      organizationName: 'Texas Card House Austin',
      venueId: 2104,
      venueSlug: 'texas-card-house-austin',
      pokerTables: 25,
      mirrorRequested: true,
    });
    expect(sharedLocal.size).toBe(0);
    expect(formatShortMirrorOrgLabel('Texas Card House Austin', 20)).toBe('Texas Card House...');
  });

  it('requestJaqkCustomRoomMirror validates contact inputs, bridges to /api/growth/capture, and strips upstream PII', async () => {
    expect(normalizeProspectContactEmail('  GM@TexasCardHouse.com ')).toBe('gm@texascardhouse.com');
    expect(normalizeProspectContactEmail('demo@clubjaqk.com')).toBeNull();
    expect(normalizeProspectContactEmail('not-an-email')).toBeNull();

    // Missing both outreachToken and contactEmail fails closed with zero fetch calls
    const neverFetch = vi.fn();
    const missingRes = await requestJaqkCustomRoomMirror({
      organizationName: 'Orphan Room',
      fetchImpl: neverFetch,
    });
    expect(missingRes.ok).toBe(false);
    expect(missingRes.status).toBe(400);
    expect(neverFetch).not.toHaveBeenCalled();

    // 1-click outreachToken mode with PII scrubbing check
    const capturedCalls = [];
    const token = 'ao_abcdef0123456789abcdef012345';
    const outreachRes = await requestJaqkCustomRoomMirror({
      outreachToken: token,
      organizationName: 'Texas Card House Austin',
      city: 'Austin',
      state: 'tx',
      venueId: 2104,
      venueSlug: 'texas-card-house-austin',
      pokerTables: 25,
      hubOrigin: 'https://smarter.poker/',
      fetchImpl: async (url, init) => {
        capturedCalls.push({ url, method: init.method, body: JSON.parse(init.body) });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            mirrorRequested: true,
            mode: 'outreach_token',
            organizationName: 'Texas Card House Austin',
            // Simulated upstream PII that MUST NEVER leak back through Commander
            prospectEmail: 'secret.gm@texascardhouse.com',
            prospectPhone: '+15125550199',
            leadId: 'secret-uuid-9999',
            captureToken: 'secret-hmac-token',
          }),
        };
      },
    });

    expect(capturedCalls).toHaveLength(1);
    expect(capturedCalls[0]).toEqual({
      url: 'https://smarter.poker/api/growth/capture',
      method: 'POST',
      body: {
        action: 'request_custom_jaqk_mirror',
        outreachToken: token,
        organizationName: 'Texas Card House Austin',
        city: 'Austin',
        state: 'TX',
        venueId: 2104,
        venueSlug: 'texas-card-house-austin',
        pokerTables: 25,
        contactEmail: null,
      },
    });
    expect(outreachRes).toEqual({
      ok: true,
      mirrorRequested: true,
      mode: 'outreach_token',
      organizationName: 'Texas Card House Austin',
    });
    const serialized = JSON.stringify(outreachRes);
    expect(serialized).not.toContain('secret.gm@texascardhouse.com');
    expect(serialized).not.toContain('+15125550199');
    expect(serialized).not.toContain('secret-uuid-9999');
    expect(serialized).not.toContain('secret-hmac-token');
  });

  it('jaqk-heartbeat handles requestCustomMirror for 1-click outreachToken and organic contactEmail modes while enforcing auth & validation', async () => {
    const hubBodies = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init = {}) => {
        const parsed = JSON.parse(String(init.body || '{}'));
        hubBodies.push({ url: String(url), body: parsed });
        if (parsed.contactEmail === 'disposable@reject.test') {
          return {
            ok: false,
            status: 400,
            json: async () => ({ ok: false, error: 'Disposable Email Rejected' }),
          };
        }
        if (parsed.organizationName === 'Upstream Down Room') {
          return {
            ok: false,
            status: 503,
            json: async () => ({ ok: false, error: 'Database Unavailable' }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            mirrorRequested: true,
            mode: parsed.outreachToken ? 'outreach_token' : 'organic_email',
            organizationName: parsed.organizationName || 'Verified Poker Club',
            prospectEmail: 'private.director@room.com',
            prospectPhone: '+17025550144',
          }),
        };
      }),
    );

    // 1. Unauthenticated caller rejected with 401
    const unauthRes = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      body: {
        requestCustomMirror: true,
        outreachToken: 'ao_0123456789abcdef0123456789ab',
      },
    });
    expect(unauthRes.statusCode).toBe(401);

    // 2. Real owner token is NOT a demo@clubjaqk.com session -> rejected with 401
    const ownerRes = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      headers: { authorization: 'Bearer owner-token' },
      body: {
        requestCustomMirror: true,
        outreachToken: 'ao_0123456789abcdef0123456789ab',
      },
    });
    expect(ownerRes.statusCode).toBe(401);

    // 3. Authenticated demo session missing both valid outreachToken and contactEmail -> 400
    const missingContactRes = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      headers: { authorization: 'Bearer demo-token' },
      body: {
        requestCustomMirror: true,
        organizationName: 'Texas Card House Austin',
        contactEmail: 'demo@clubjaqk.com',
      },
    });
    expect(missingContactRes.statusCode).toBe(400);
    expect(missingContactRes.body.ok).toBe(false);
    expect(hubBodies).toHaveLength(0);

    // 4. 1-click outreachToken mode succeeds with 200 and strips upstream PII
    const token = 'ao_0123456789abcdef0123456789ab';
    const oneClickRes = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      headers: { authorization: 'Bearer demo-token' },
      body: {
        requestCustomMirror: true,
        outreachToken: token,
        organizationName: 'Lone Star Card House',
        city: 'Houston',
        state: 'TX',
        venueId: 2104,
        venueSlug: 'lone-star-card-house',
        pokerTables: 18,
      },
    });
    expect(oneClickRes.statusCode).toBe(200);
    expect(oneClickRes.body).toEqual({
      ok: true,
      auth: 'demo-session',
      mirrorRequested: true,
      mode: 'outreach_token',
      organizationName: 'Lone Star Card House',
    });
    expect(JSON.stringify(oneClickRes.body)).not.toContain('private.director@room.com');
    expect(JSON.stringify(oneClickRes.body)).not.toContain('+17025550144');

    // 5. Organic /venues/* or /poker-series/* mode with signed x-staff-session + contactEmail succeeds with 200
    const ensured = await ensureClubJaqkDemoAccount(harness.client());
    const demoStaffSession = signStaffSession({
      id: ensured.staff.id,
      user_id: DEMO_USER.id,
      venue_id: JAQK_VENUE_ID,
      role: 'manager',
      email: JAQK_DEMO_EMAIL,
      display_name: JAQK_DEMO_DISPLAY_NAME,
      is_demo: true,
    });
    const organicRes = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      headers: { 'x-staff-session': JSON.stringify(demoStaffSession) },
      body: {
        requestCustomMirror: true,
        organizationName: 'Texas Card House Austin',
        city: 'Austin',
        state: 'TX',
        venueSlug: 'texas-card-house-austin',
        pokerTables: 25,
        contactEmail: 'Director@TexasCardHouse.com',
      },
    });
    expect(organicRes.statusCode).toBe(200);
    expect(organicRes.body).toEqual({
      ok: true,
      auth: 'demo-session',
      mirrorRequested: true,
      mode: 'organic_email',
      organizationName: 'Texas Card House Austin',
    });
    expect(hubBodies[1].body).toMatchObject({
      action: 'request_custom_jaqk_mirror',
      outreachToken: null,
      organizationName: 'Texas Card House Austin',
      contactEmail: 'director@texascardhouse.com',
    });

    // 6. Upstream 400 maps to 400, upstream 5xx maps to 502 with Title Case errors
    const badUpstream400 = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      headers: { authorization: 'Bearer demo-token' },
      body: {
        requestCustomMirror: true,
        organizationName: 'Reject Test Room',
        contactEmail: 'disposable@reject.test',
      },
    });
    expect(badUpstream400.statusCode).toBe(400);

    const badUpstream502 = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      headers: { authorization: 'Bearer demo-token' },
      body: {
        requestCustomMirror: true,
        organizationName: 'Upstream Down Room',
        contactEmail: 'gm@upstreamdown.com',
      },
    });
    expect(badUpstream502.statusCode).toBe(502);
  });

  it('enforces ClubJaqkDemoSandboxBar & pages/commander/demo.js static source contracts for 1-click mirror & query hydration', () => {
    const barSrc = read('src/components/commander/demo/ClubJaqkDemoSandboxBar.jsx');
    expect(barSrc).toContain('data-testid="jaqk-request-mirror-btn"');
    expect(barSrc).toContain('data-testid="jaqk-mirror-requested-pill"');
    expect(barSrc).toContain('data-testid="jaqk-mirror-email-input"');
    expect(barSrc).toContain('Custom Mirror Requested');
    expect(barSrc).toContain('requestCustomMirror: true');
    expect(barSrc).not.toMatch(/role\s*=\s*["']dialog["']/i);
    expect(barSrc).not.toContain('clubJaqkDemo24x7');
    expect(/\p{Extended_Pictographic}/u.test(barSrc)).toBe(false);

    const demoSrc = read('pages/commander/demo.js');
    expect(demoSrc).toContain('extractProspectContextFromQuery');
    expect(demoSrc).not.toContain('clubJaqkDemo24x7');
    // Immediate pre-launch sessionStorage persistence occurs BEFORE /api/commander/demo/jaqk-launch fetch
    expect(demoSrc.indexOf('saveTabProspectContext(')).toBeLessThan(
      demoSrc.indexOf("fetch('/api/commander/demo/jaqk-launch'"),
    );
  });
});

describe('8. Phase 15 60-Second GM Tour, Self-Serve 14-Day Trial Fast-Track & Closed-Loop Conversion Attribution', () => {
  it('tracks 4-step 60-Second GM Tour progress per tab in sessionStorage (jaqk_gm_tour_v1) and builds pre-filled /commander/register trial URLs', () => {
    expect(GM_TOUR_SESSION_KEY).toBe('jaqk_gm_tour_v1');
    expect(JAQK_GM_TOUR_STEPS).toBe(gmTourStepsFromClientModule);
    expect(JAQK_GM_TOUR_STEPS).toEqual([
      { key: 'waitlist', label: 'Waitlist Desk', path: '/commander/waitlist/desk' },
      { key: 'tournaments', label: 'Tournaments', path: '/commander/tournaments' },
      { key: 'displays', label: 'Lobby TV', path: '/commander/displays' },
      { key: 'trial', label: 'Start Free Trial', isCta: true },
    ]);

    const sharedLocal = new Map();
    const tabASession = new Map();
    const tabBSession = new Map();
    const makeStore = (map) => ({
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
    });

    vi.stubGlobal('window', {
      localStorage: makeStore(sharedLocal),
      sessionStorage: makeStore(tabASession),
    });

    expect(readTabGmTourProgress()).toEqual({
      visited: [],
      completedCount: 0,
      totalSteps: 3,
      allExplored: false,
    });

    // Non-tour surface (Cash Floor) does not increment GM Tour progress
    expect(markTabGmTourStepVisited('/commander/tables').completedCount).toBe(0);

    // Step 1: Waitlist Desk
    const afterWaitlist = markTabGmTourStepVisited('/commander/waitlist/desk');
    expect(afterWaitlist).toEqual({
      visited: ['waitlist'],
      completedCount: 1,
      totalSteps: 3,
      allExplored: false,
    });
    // Repeat visit is idempotent
    expect(markTabGmTourStepVisited('/commander/waitlist').completedCount).toBe(1);

    // Step 2: Tournaments
    const afterTourneys = markTabGmTourStepVisited('/commander/tournaments');
    expect(afterTourneys).toEqual({
      visited: ['waitlist', 'tournaments'],
      completedCount: 2,
      totalSteps: 3,
      allExplored: false,
    });

    // Step 3: Lobby TV / Displays (matches both /commander/displays and /commander/displays/waitlist)
    const afterDisplays = markTabGmTourStepVisited('/commander/displays/waitlist');
    expect(afterDisplays).toEqual({
      visited: ['waitlist', 'tournaments', 'displays'],
      completedCount: 3,
      totalSteps: 3,
      allExplored: true,
    });
    expect(sharedLocal.size).toBe(0);
    expect(tabASession.has('jaqk_gm_tour_v1')).toBe(true);

    // Separate tab B starts fresh at 0/3 with zero cross-visitor bleed
    vi.stubGlobal('window', {
      localStorage: makeStore(sharedLocal),
      sessionStorage: makeStore(tabBSession),
    });
    expect(readTabGmTourProgress().completedCount).toBe(0);

    // buildSelfServeTrialRegisterHref pre-fills tier=club + venue_id, org, city, state, tables, outreach
    expect(buildSelfServeTrialRegisterHref(null)).toBe('/commander/register?tier=club');
    // Never pre-fills Club JAQK sample venue_id 1996
    expect(buildSelfServeTrialRegisterHref({ venueId: 1996 })).toBe('/commander/register?tier=club');

    const token = 'ao_0123456789abcdef0123456789ab';
    const fullHref = buildSelfServeTrialRegisterHref({
      venueId: 2104,
      organizationName: 'Lone Star Card House',
      city: 'Houston',
      state: 'tx',
      pokerTables: 18,
      outreachToken: token,
    });
    const parsedUrl = new URL(fullHref, 'https://commander.smarter.poker');
    expect(parsedUrl.pathname).toBe('/commander/register');
    expect(parsedUrl.searchParams.get('tier')).toBe('club');
    expect(parsedUrl.searchParams.get('venue_id')).toBe('2104');
    expect(parsedUrl.searchParams.get('org')).toBe('Lone Star Card House');
    expect(parsedUrl.searchParams.get('city')).toBe('Houston');
    expect(parsedUrl.searchParams.get('state')).toBe('TX');
    expect(parsedUrl.searchParams.get('tables')).toBe('18');
    expect(parsedUrl.searchParams.get('outreach')).toBe(token);

    // Sandbox bar renders GM Tour pill/popover + direct Start Free Trial CTA
    const barSrc = read('src/components/commander/demo/ClubJaqkDemoSandboxBar.jsx');
    expect(barSrc).toContain('data-testid="jaqk-gm-guided-tour"');
    expect(barSrc).toContain('data-testid="jaqk-launch-self-serve-trial-link"');
    expect(barSrc).toContain('buildSelfServeTrialRegisterHref(prospectCtx)');
    expect(barSrc).toContain('markTabGmTourStepVisited(router.pathname)');
    expect(barSrc).not.toMatch(/role\s*=\s*["']dialog["']/i);
  });

  it('hydrates /commander/register query params (?org, ?city, ?state, ?tables, ?website, ?outreach) with sessionStorage fallback while preserving invited & DB venue precedence', () => {
    const token = 'ao_abcdef0123456789abcdef012345';

    // 1. Direct cold-outreach query string hydration
    const direct = resolveRegisterProspectPrefill({
      org: 'Windy City Charity Poker',
      city: 'Chicago',
      state: 'il',
      tables: '14',
      website: 'https://windycitycharity.org',
      outreach: token,
    });
    expect(direct).toEqual({
      name: 'Windy City Charity Poker',
      city: 'Chicago',
      state: 'IL',
      tables: '14',
      website: 'https://windycitycharity.org',
      outreachToken: token,
      hasClubPrefill: true,
    });

    // 2. Rejects out-of-range tables (>300 or <1), invalid state codes, XSS website schemes, and malformed outreach tokens
    const invalid = resolveRegisterProspectPrefill({
      org: 'Bar Poker Tour',
      state: 'ZZ',
      tables: '450',
      website: 'javascript:alert(1)',
      outreach: 'ao_short123',
    });
    expect(invalid).toEqual({
      name: 'Bar Poker Tour',
      city: '',
      state: '',
      tables: '',
      website: '',
      outreachToken: null,
      hasClubPrefill: true,
    });

    // 3. Falls back to readTabProspectContext() when navigating from an active Club JAQK demo tab
    const tabFallback = resolveRegisterProspectPrefill(
      { tier: 'club' },
      {
        outreachToken: token,
        organizationName: 'Austin Social Card Club',
        city: 'Austin',
        state: 'TX',
        pokerTables: 24,
      },
    );
    expect(tabFallback).toEqual({
      name: 'Austin Social Card Club',
      city: 'Austin',
      state: 'TX',
      tables: '24',
      website: '',
      outreachToken: token,
      hasClubPrefill: true,
    });

    // 4. Does not bleed a prior tab's room details onto a different ?outreach= link
    const otherToken = 'ao_fedcba9876543210fedcba987654';
    const switchedProspect = resolveRegisterProspectPrefill(
      { outreach: otherToken, org: 'New Tampa Card Room' },
      {
        outreachToken: token,
        organizationName: 'Austin Social Card Club',
        city: 'Austin',
        state: 'TX',
        pokerTables: 24,
      },
    );
    expect(switchedProspect).toEqual({
      name: 'New Tampa Card Room',
      city: '',
      state: '',
      tables: '',
      website: '',
      outreachToken: otherToken,
      hasClubPrefill: true,
    });

    // 5. Static contracts in pages/commander/register.js
    const registerSrc = read('pages/commander/register.js');
    expect(registerSrc).toContain('resolveRegisterProspectPrefill');
    expect(registerSrc).toContain('readTabProspectContext');
    expect(registerSrc).toContain('resolvedOutreachToken ? { outreachToken: resolvedOutreachToken } : {}');
    expect(registerSrc).toContain('pickDbField');
    expect(registerSrc).not.toContain('clubJaqkDemo24x7');
    expect(read('src/lib/commander/clubJaqkDemoProspect.js')).not.toMatch(/\bnode:/);
  });

  it('closes the conversion loop in notifyWorldHubCommanderTrialProvisioned and POST /api/create-subscription with PII scrubbing & fault isolation', async () => {
    const token = 'ao_0123456789abcdef0123456789ab';

    // 1. Rejects invalid outreach token with zero network calls
    const neverFetch = vi.fn();
    expect(
      await notifyWorldHubCommanderTrialProvisioned({
        outreachToken: 'not-valid',
        venueId: 3001,
        organizationName: 'Test Club',
        tier: 'club',
        fetchImpl: neverFetch,
      }),
    ).toEqual({ ok: false });
    expect(neverFetch).not.toHaveBeenCalled();

    // 2. Strips inline email/phone PII on outbound request and upstream PII on response
    const captured = [];
    const bridgeRes = await notifyWorldHubCommanderTrialProvisioned({
      outreachToken: token,
      venueId: 3105,
      organizationName: 'Emerald City Poker gm@emeraldcity.com (206) 555-0188',
      tier: 'club',
      hubOrigin: 'https://smarter.poker/',
      fetchImpl: async (url, init) => {
        captured.push({ url, method: init.method, body: JSON.parse(init.body) });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            converted: true,
            prospectEmail: 'secret.owner@emeraldcity.com',
            prospectPhone: '+12065550188',
          }),
        };
      },
    });
    expect(captured).toHaveLength(1);
    expect(captured[0]).toEqual({
      url: 'https://smarter.poker/api/growth/capture',
      method: 'POST',
      body: {
        action: 'record_commander_trial_provisioned',
        outreachToken: token,
        venueId: 3105,
        organizationName: 'Emerald City Poker',
        tier: 'club',
      },
    });
    expect(bridgeRes).toEqual({
      ok: true,
      converted: true,
      venueId: 3105,
      organizationName: 'Emerald City Poker',
      tier: 'club',
    });
    expect(JSON.stringify(bridgeRes)).not.toContain('secret.owner@emeraldcity.com');
    expect(JSON.stringify(bridgeRes)).not.toContain('2065550188');

    // 3. Catches network rejections cleanly ({ ok: false })
    expect(
      await notifyWorldHubCommanderTrialProvisioned({
        outreachToken: token,
        venueId: 3105,
        organizationName: 'Timeout Club',
        tier: 'club',
        fetchImpl: async () => {
          throw new Error('AbortError: Timed Out');
        },
      }),
    ).toEqual({ ok: false });

    // 4. End-to-end POST /api/create-subscription fires record_commander_trial_provisioned AFTER venue & subscription creation
    harness.db.rpcHandlers.fn_a_banned_network_cannot_create_an_account = () => ({
      data: {},
      error: null,
    });
    harness.db.tables.commander_venue_reward_rules = [];
    harness.db.tables.commander_membership_plans = [];

    const growthCaptureCalls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init = {}) => {
        const urlStr = String(url);
        if (urlStr.includes('/api/growth/capture')) {
          growthCaptureCalls.push({
            url: urlStr,
            method: init.method,
            body: JSON.parse(String(init.body || '{}')),
          });
          return {
            ok: true,
            status: 200,
            json: async () => ({ ok: true, converted: true }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }),
    );

    const ownerPhone = '5125550142';
    const subRes = await call(routes.createSubscription, {
      method: 'POST',
      headers: { 'x-real-ip': '198.51.100.42' },
      body: {
        selectedTier: 'club',
        existingAccount: false,
        outreachToken: token,
        dpaAccepted: true,
        dpaVersion: '2026-12-25',
        clubInfo: {
          name: ' Bayou City Card Club ',
          address: '410 Main St',
          city: 'Houston',
          state: 'TX',
          zip: '77002',
          tables: '14',
          gamesOffered: ['NLH', 'PLO'],
        },
        ownerInfo: {
          name: 'gm-bayou',
          email: 'gm@bayoucitycardclub.example',
          phone: ownerPhone,
          password: 'StrongPassword123!',
          phone_proof: signPhoneProof(ownerPhone),
        },
      },
    });

    expect(subRes.statusCode).toBe(200);
    expect(subRes.body.success).toBe(true);
    expect(subRes.body.venueId).toBeTruthy();
    expect(growthCaptureCalls).toHaveLength(1);
    expect(growthCaptureCalls[0]).toEqual({
      url: 'https://smarter.poker/api/growth/capture',
      method: 'POST',
      body: {
        action: 'record_commander_trial_provisioned',
        outreachToken: token,
        venueId: subRes.body.venueId,
        organizationName: 'Bayou City Card Club',
        tier: 'club',
      },
    });

    // 5. Fault isolation: upstream growth/capture failure NEVER aborts or rolls back trial provisioning
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        if (String(url).includes('/api/growth/capture')) {
          throw new Error('World Hub Offline');
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }),
    );

    const secondPhone = '5125550143';
    const resilientRes = await call(routes.createSubscription, {
      method: 'POST',
      headers: { 'x-real-ip': '198.51.100.43' },
      body: {
        selectedTier: 'charity',
        existingAccount: false,
        outreachToken: token,
        dpaAccepted: true,
        dpaVersion: '2026-12-25',
        clubInfo: {
          name: 'Resilient Charity Night',
          city: 'Dallas',
          state: 'TX',
          tables: '8',
          gamesOffered: ['NLH'],
        },
        ownerInfo: {
          name: 'Charity Host',
          email: 'host@resilientcharity.example',
          phone: secondPhone,
          password: 'StrongPassword123!',
          phone_proof: signPhoneProof(secondPhone),
        },
      },
    });
    expect(resilientRes.statusCode).toBe(200);
    expect(resilientRes.body.success).toBe(true);
  });
});

describe('9. Phase 16 Cookie Attribution Hydration & 1-Click GM Trial Link Share', () => {
  it('extractOutreachTokenFromLaunchRequest resolves body token first, falls back to sp_jaqk_outreach cookie, rejects invalid tokens, and returns zero PII', async () => {
    const bodyToken = 'ao_1111222233334444555566667777';
    const cookieToken = 'ao_88889999aaaabbbbccccddddeeee';

    // 1. Body token takes precedence when present and valid
    expect(
      routes.extractOutreachTokenFromLaunchRequest({
        body: { outreachToken: `  ${bodyToken}  ` },
        headers: { cookie: `sp_jaqk_outreach=${cookieToken}` },
      }),
    ).toBe(bodyToken);

    // 2. Falls back to sp_jaqk_outreach cookie (plain & URI-encoded) when body token is empty or absent
    expect(
      routes.extractOutreachTokenFromLaunchRequest({
        body: { outreachToken: '' },
        headers: { cookie: `theme=dark; sp_jaqk_outreach=${cookieToken}; foo=bar` },
      }),
    ).toBe(cookieToken);
    expect(
      routes.extractOutreachTokenFromLaunchRequest({
        headers: { cookie: `sp_jaqk_outreach=${encodeURIComponent(cookieToken)}` },
      }),
    ).toBe(cookieToken);

    // 3. Rejects invalid body token, forged cookie token, and malformed URI encoding
    expect(
      routes.extractOutreachTokenFromLaunchRequest({
        body: { outreachToken: 'forged_body_token' },
        headers: { cookie: `sp_jaqk_outreach=${cookieToken}` },
      }),
    ).toBe('');
    expect(
      routes.extractOutreachTokenFromLaunchRequest({
        body: {},
        headers: { cookie: 'sp_jaqk_outreach=not_a_valid_ao_token' },
      }),
    ).toBe('');
    expect(
      routes.extractOutreachTokenFromLaunchRequest({
        body: {},
        headers: { cookie: 'sp_jaqk_outreach=%E0%A4%A' },
      }),
    ).toBe('');
    expect(routes.extractOutreachTokenFromLaunchRequest(null)).toBe('');

    // 4. POST /api/demo/jaqk-launch uses sp_jaqk_outreach cookie fallback, attaches outreachToken to prospectPrefill, and strips all PII
    const hubCalls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init = {}) => {
        const parsedBody = JSON.parse(String(init.body || '{}'));
        hubCalls.push({ url: String(url), body: parsedBody });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            isFirstDemoLaunch: true,
            surfacesExplored: ['tournaments'],
            prefill: {
              organizationName: ' Alamo City Poker Club ',
              city: 'San Antonio',
              state: 'tx',
              venueId: 2455,
              venueSlug: 'alamo-city-poker-club',
              pokerTables: 22,
              vertical: 'poker_clubs',
              prospectEmail: 'owner.secret@alamocitypoker.com',
              prospectPhone: '+12105550199',
              contactEmail: 'gm.secret@alamocitypoker.com',
            },
          }),
        };
      }),
    );

    const cookieLaunchRes = await call(routes.jaqkLaunch, {
      method: 'POST',
      headers: { cookie: `other_cookie=1; sp_jaqk_outreach=${cookieToken}` },
      body: { surface: '/commander/tournaments' },
    });
    expect(cookieLaunchRes.statusCode).toBe(200);
    expect(hubCalls).toHaveLength(1);
    expect(hubCalls[0]).toEqual({
      url: 'https://smarter.poker/api/growth/capture',
      body: {
        action: 'record_demo_engagement',
        outreachToken: cookieToken,
        surface: 'tournaments',
      },
    });
    expect(cookieLaunchRes.body.prospectPrefill).toEqual({
      outreachToken: cookieToken,
      organizationName: 'Alamo City Poker Club',
      city: 'San Antonio',
      state: 'TX',
      venueId: 2455,
      venueSlug: 'alamo-city-poker-club',
      pokerTables: 22,
      vertical: 'poker_clubs',
    });
    const serialized = JSON.stringify(cookieLaunchRes.body);
    expect(serialized).not.toContain('owner.secret@alamocitypoker.com');
    expect(serialized).not.toContain('gm.secret@alamocitypoker.com');
    expect(serialized).not.toContain('2105550199');

    // 5. Even when upstream engagement prefill is unavailable, prospectPrefill still attaches { outreachToken } with zero PII
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 503,
        json: async () => ({ ok: false }),
      })),
    );
    const fallbackTokenOnlyRes = await call(routes.jaqkLaunch, {
      method: 'POST',
      headers: { cookie: `sp_jaqk_outreach=${cookieToken}` },
      body: { surface: '/commander/dashboard' },
    });
    expect(fallbackTokenOnlyRes.statusCode).toBe(200);
    expect(fallbackTokenOnlyRes.body.prospectPrefill).toEqual({
      outreachToken: cookieToken,
    });

    // 6. Invalid cookie yields prospectPrefill: null and zero upstream calls
    const spyNoCall = vi.fn();
    vi.stubGlobal('fetch', spyNoCall);
    const invalidCookieRes = await call(routes.jaqkLaunch, {
      method: 'POST',
      headers: { cookie: 'sp_jaqk_outreach=invalid_cookie_val' },
      body: { surface: '/commander/dashboard' },
    });
    expect(invalidCookieRes.statusCode).toBe(200);
    expect(invalidCookieRes.body.prospectPrefill).toBeNull();
    expect(spyNoCall).not.toHaveBeenCalled();
  });

  it('hydrates sp_jaqk_outreach cookie + server prospectPrefill on /commander/demo when email gateways strip URL query params', () => {
    const token = 'ao_abcdef0123456789abcdef012345';
    const tabSession = new Map();
    const sharedLocal = new Map();
    const makeStore = (map) => ({
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
    });

    vi.stubGlobal('window', {
      location: { search: '' },
      localStorage: makeStore(sharedLocal),
      sessionStorage: makeStore(tabSession),
    });
    vi.stubGlobal('document', {
      cookie: `sp_consent=1; sp_jaqk_outreach=${token}`,
    });

    // 1. resolveBrowserQueryProspect & extractDemoQueryProspect pick up Domain=.smarter.poker sp_jaqk_outreach cookie when router.query is empty
    expect(resolveDemoSurfaceTarget('tables')).toBe('/commander/tables');
    expect(extractDemoQueryProspect({}, document.cookie)).toMatchObject({
      outreachToken: token,
    });
    const queryFromCookieOnly = resolveBrowserQueryProspect({}, document.cookie);
    expect(queryFromCookieOnly).toEqual({
      outreachToken: token,
      organizationName: null,
      city: null,
      state: null,
      venueId: null,
      venueSlug: null,
      pokerTables: null,
      vertical: 'poker_clubs',
    });

    // 2. Pre-launch tab persistence stores cookie token immediately
    const preLaunch = mergeDemoProspectPrefill(queryFromCookieOnly, null, null);
    const savedPreLaunch = saveTabProspectContext(preLaunch);
    expect(savedPreLaunch).toMatchObject({ outreachToken: token });

    // 3. Server prospectPrefill merges all missing fields (including non-default vertical) BEFORE redirect
    const mergedAfterLaunch = mergeDemoProspectPrefill(
      queryFromCookieOnly,
      savedPreLaunch,
      {
        outreachToken: token,
        organizationName: 'Great Lakes Charity Poker',
        city: 'Detroit',
        state: 'MI',
        venueId: 2881,
        venueSlug: 'great-lakes-charity-poker',
        pokerTables: 16,
        vertical: 'charities',
      },
      { initialSurfaceKey: 'waitlist' },
    );
    const savedFinal = saveTabProspectContext(mergedAfterLaunch);
    expect(savedFinal).toEqual({
      outreachToken: token,
      organizationName: 'Great Lakes Charity Poker',
      city: 'Detroit',
      state: 'MI',
      venueId: 2881,
      venueSlug: 'great-lakes-charity-poker',
      pokerTables: 16,
      vertical: 'charities',
      exploredSurfaces: ['waitlist'],
    });
    expect(readTabProspectContext()).toEqual(savedFinal);

    // 4. Static source contract in pages/commander/demo.js guarantees document.cookie is passed and prospectPrefill hydrates BEFORE completeCommanderLogin
    const demoSrc = read('pages/commander/demo.js');
    expect(demoSrc).toContain("typeof document !== 'undefined' ? document.cookie : null");
    expect(demoSrc).toContain('resolveBrowserQueryProspect(router.query, cookieStr)');
    expect(demoSrc).toContain('mergeDemoProspectPrefill(');
    const serverMergeIdx = demoSrc.indexOf('data?.prospectPrefill');
    const loginCompleteIdx = demoSrc.indexOf('await completeCommanderLogin(');
    expect(serverMergeIdx).toBeGreaterThan(-1);
    expect(serverMergeIdx).toBeLessThan(loginCompleteIdx);
    expect(demoSrc).not.toMatch(/[\u2013\u2014]/);
  });

  it('copies pre-filled 14-day self-serve trial URL via jaqk-copy-trial-link-btn inside jaqk-gm-guided-tour', async () => {
    const token = 'ao_0123456789abcdef0123456789ab';
    expect(buildAbsoluteSelfServeTrialUrl(null)).toBe(
      'https://smarter.poker/commander/register?tier=club',
    );

    const prospectCtx = {
      venueId: 2104,
      organizationName: 'Lone Star Card House',
      city: 'Houston',
      state: 'tx',
      pokerTables: 18,
      outreachToken: token,
    };
    const expectedUrl =
      'https://smarter.poker/commander/register?tier=club&venue_id=2104&org=Lone+Star+Card+House&city=Houston&state=TX&tables=18&outreach=ao_0123456789abcdef0123456789ab';
    expect(buildAbsoluteSelfServeTrialUrl(prospectCtx)).toBe(expectedUrl);

    const writeTextSpy = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', {
      clipboard: { writeText: writeTextSpy },
    });

    const copiedUrl = await copySelfServeTrialLinkToClipboard(prospectCtx);
    expect(copiedUrl).toBe(expectedUrl);
    expect(writeTextSpy).toHaveBeenCalledTimes(1);
    expect(writeTextSpy).toHaveBeenCalledWith(expectedUrl);

    // Rejects cleanly when Clipboard API is unavailable
    vi.stubGlobal('navigator', {});
    await expect(copySelfServeTrialLinkToClipboard(prospectCtx)).rejects.toThrow(
      'Clipboard API Unavailable',
    );

    // Verify Guided Tour strip DOM structure, accessibility attributes, 2.5s feedback state, and #SMARTERDESIGN compliance
    const barSrc = read('src/components/commander/demo/ClubJaqkDemoSandboxBar.jsx');
    expect(barSrc).toContain('data-testid="jaqk-copy-trial-link-btn"');
    expect(barSrc).toContain('aria-label="Copy Pre-Filled Trial Link For Room Owner"');
    expect(barSrc).toContain("'Copied Trial Link' : 'Copy Trial Link'");
    expect(barSrc).toContain('2500');
    expect(barSrc).not.toMatch(/\bsky-/);
    expect(barSrc).not.toMatch(/[\u2013\u2014]/);

    // Ensure jaqk-copy-trial-link-btn sits alongside jaqk-launch-self-serve-trial-link inside jaqk-gm-guided-tour
    const tourIdx = barSrc.indexOf('data-testid="jaqk-gm-guided-tour"');
    const trialLinkIdx = barSrc.indexOf('data-testid="jaqk-launch-self-serve-trial-link"');
    const copyBtnIdx = barSrc.indexOf('data-testid="jaqk-copy-trial-link-btn"');
    const useInRoomIdx = barSrc.indexOf('data-testid="jaqk-use-in-my-room-link"');
    expect(tourIdx).toBeGreaterThan(-1);
    expect(trialLinkIdx).toBeGreaterThan(tourIdx);
    expect(copyBtnIdx).toBeGreaterThan(trialLinkIdx);
    expect(useInRoomIdx).toBeGreaterThan(copyBtnIdx);
  });
});

describe('10. Phase 17 1-Click Send Owner Proposal & Custom ROI Email Micro-Conversion', () => {
  it('dispatchJaqkOwnerProposalToHub validates email, falls back to sp_jaqk_outreach cookie, bridges to /api/growth/capture send_commander_owner_proposal, scrubs PII, and fails soft on timeout', async () => {
    const validToken = 'ao_0123456789abcdef0123456789ab';
    const cookieToken = 'ao_88889999aaaabbbbccccddddeeee';

    // 1. Email validation rejects malformed addresses, 1-char TLDs, and demo@clubjaqk.com with zero fetch calls
    const neverFetch = vi.fn();
    for (const badEmail of ['', null, 'not-an-email', 'a@b.c', 'demo@clubjaqk.com', 'bad<tag>@room.com']) {
      const invalidRes = await routes.dispatchJaqkOwnerProposalToHub({
        recipientEmail: badEmail,
        organizationName: 'Lone Star Card House',
        fetchImpl: neverFetch,
      });
      expect(invalidRes.proposalSent).toBe(false);
      expect(invalidRes.error).toBe('Valid Owner Email Required');
    }
    expect(neverFetch).not.toHaveBeenCalled();

    // 2. Sanitizes organizationName (max 120 chars), city, state, pokerTables (1..200), bridges to /api/growth/capture, and scrubs all PII
    const capturedCalls = [];
    const overlongOrgName = `${'Texas Card House Championship Room '.repeat(5)}Extra Tail`;
    expect(overlongOrgName.length).toBeGreaterThan(120);

    const directRes = await routes.dispatchJaqkOwnerProposalToHub({
      outreachToken: `  ${validToken}  `,
      organizationName: overlongOrgName,
      city: '  Austin  ',
      state: 'tx',
      pokerTables: 275,
      recipientEmail: '  Owner.Partner@TexasCardHouse.com ',
      isSyntheticProbe: false,
      hubOrigin: 'https://smarter.poker/',
      fetchImpl: async (url, init) => {
        capturedCalls.push({
          url,
          method: init.method,
          hasAbortSignal: Boolean(init.signal),
          body: JSON.parse(init.body),
        });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            proposalSent: true,
            modeledAnnualSavingsDollars: 28800,
            // Simulated upstream PII that MUST NEVER echo back from Commander
            recipientEmail: 'owner.partner@texascardhouse.com',
            prospectEmail: 'gm.secret@texascardhouse.com',
            prospectPhone: '+15125550199',
            leadId: 'secret-lead-uuid-17',
          }),
        };
      },
    });

    expect(capturedCalls).toHaveLength(1);
    expect(capturedCalls[0].url).toBe('https://smarter.poker/api/growth/capture');
    expect(capturedCalls[0].method).toBe('POST');
    expect(capturedCalls[0].hasAbortSignal).toBe(true);
    expect(capturedCalls[0].body.organizationName.length).toBeLessThanOrEqual(120);
    expect(capturedCalls[0].body).toEqual({
      action: 'send_commander_owner_proposal',
      outreachToken: validToken,
      organizationName: overlongOrgName.trim().replace(/\s+/g, ' ').slice(0, 120),
      city: 'Austin',
      state: 'TX',
      pokerTables: 200,
      recipientEmail: 'owner.partner@texascardhouse.com',
      isSyntheticProbe: false,
    });
    expect(directRes).toEqual({
      proposalSent: true,
      modeledAnnualSavingsDollars: 28800,
    });
    const serializedDirect = JSON.stringify(directRes);
    expect(serializedDirect).not.toContain('owner.partner@texascardhouse.com');
    expect(serializedDirect).not.toContain('gm.secret@texascardhouse.com');
    expect(serializedDirect).not.toContain('5125550199');
    expect(serializedDirect).not.toContain('secret-lead-uuid-17');

    // 3. Falls back to sp_jaqk_outreach cookie on req.headers.cookie when outreachToken is omitted/empty, and rejects forged tokens
    const cookieCalls = [];
    const cookieRes = await routes.dispatchJaqkOwnerProposalToHub({
      outreachToken: '',
      organizationName: 'Alamo City Poker Club',
      city: 'San Antonio',
      state: 'invalid',
      pokerTables: '18',
      recipientEmail: 'partner@alamocitypoker.com',
      isSyntheticProbe: 1,
      req: {
        headers: {
          cookie: `sp_consent=1; sp_jaqk_outreach=${encodeURIComponent(cookieToken)}; theme=dark`,
        },
      },
      fetchImpl: async (_url, init) => {
        cookieCalls.push(JSON.parse(init.body));
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, proposalSent: true, modeledAnnualSavingsDollars: 24000 }),
        };
      },
    });
    expect(cookieCalls).toHaveLength(1);
    expect(cookieCalls[0]).toEqual({
      action: 'send_commander_owner_proposal',
      outreachToken: cookieToken,
      organizationName: 'Alamo City Poker Club',
      city: 'San Antonio',
      state: null,
      pokerTables: 18,
      recipientEmail: 'partner@alamocitypoker.com',
      isSyntheticProbe: true,
    });
    expect(cookieRes).toEqual({
      proposalSent: true,
      modeledAnnualSavingsDollars: 24000,
    });

    // Forged non-empty body outreachToken resolves to null (does not forward forged value)
    expect(
      routes.extractOwnerProposalOutreachToken('forged_token', {
        headers: { cookie: `sp_jaqk_outreach=${cookieToken}` },
      }),
    ).toBeNull();

    // 4. Fail-soft on 3500ms AbortController timeout or upstream 503
    const timeoutRes = await routes.dispatchJaqkOwnerProposalToHub({
      recipientEmail: 'owner@timeoutclub.com',
      organizationName: 'Timeout Poker Club',
      timeoutMs: 25,
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => {
            reject(new Error('AbortError: The operation was aborted'));
          });
        }),
    });
    expect(timeoutRes).toEqual({
      proposalSent: false,
      modeledAnnualSavingsDollars: null,
    });
  });

  it('POST /api/demo/jaqk-heartbeat handles sendOwnerProposal with 401 auth guard, 400 email validation, cookie fallback, zero PII echo, and zero floor reset', async () => {
    const cookieToken = 'ao_abcdef0123456789abcdef012345';
    const upstreamBodies = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init = {}) => {
        const parsed = JSON.parse(String(init.body || '{}'));
        upstreamBodies.push({ url: String(url), body: parsed });
        if (parsed.organizationName === 'Upstream Offline Room') {
          throw new Error('Upstream Timeout');
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            proposalSent: true,
            modeledAnnualSavingsDollars: 26400,
            recipientEmail: parsed.recipientEmail,
            prospectPhone: '+17135550188',
          }),
        };
      }),
    );

    // 1. Unauthenticated caller rejected with 401
    const unauthRes = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      body: {
        sendOwnerProposal: true,
        ownerEmail: 'owner@lonestarcardhouse.com',
      },
    });
    expect(unauthRes.statusCode).toBe(401);
    expect(unauthRes.body).toEqual({ error: 'Authentication Required' });

    // 2. Real venue owner token rejected with 401 (only Club JAQK demo session permitted)
    const realOwnerRes = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      headers: { authorization: 'Bearer owner-token' },
      body: {
        sendOwnerProposal: true,
        ownerEmail: 'owner@lonestarcardhouse.com',
      },
    });
    expect(realOwnerRes.statusCode).toBe(401);

    // 3. Invalid ownerEmail returns HTTP 400 { error: 'Valid Owner Email Required' }
    const badEmailRes = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      headers: { authorization: 'Bearer demo-token' },
      body: {
        sendOwnerProposal: true,
        ownerEmail: 'not-a-valid-email',
        organizationName: 'Lone Star Card House',
      },
    });
    expect(badEmailRes.statusCode).toBe(400);
    expect(badEmailRes.body).toEqual({ error: 'Valid Owner Email Required' });
    expect(upstreamBodies).toHaveLength(0);

    // 4. Valid authenticated demo session dispatches proposal with sp_jaqk_outreach cookie fallback, zero floor reset, and zero PII echoed
    const gamesBefore = harness.db.tables.commander_games.length;
    const validRes = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      headers: {
        authorization: 'Bearer demo-token',
        cookie: `sp_jaqk_outreach=${cookieToken}`,
      },
      body: {
        sendOwnerProposal: true,
        ownerEmail: 'ManagingPartner@LoneStarCardHouse.com',
        organizationName: 'Lone Star Card House',
        city: 'Houston',
        state: 'TX',
        pokerTables: 18,
      },
    });
    expect(validRes.statusCode).toBe(200);
    expect(validRes.body).toEqual({
      ok: true,
      proposalSent: true,
      modeledAnnualSavingsDollars: 26400,
    });
    // Did NOT execute runClubJaqk24x7FloorHeartbeat full floor reset
    expect(harness.db.tables.commander_games.length).toBe(gamesBefore);
    expect(upstreamBodies).toHaveLength(1);
    expect(upstreamBodies[0]).toEqual({
      url: 'https://smarter.poker/api/growth/capture',
      body: {
        action: 'send_commander_owner_proposal',
        outreachToken: cookieToken,
        organizationName: 'Lone Star Card House',
        city: 'Houston',
        state: 'TX',
        pokerTables: 18,
        recipientEmail: 'managingpartner@lonestarcardhouse.com',
        isSyntheticProbe: false,
      },
    });
    const rawBodyStr = JSON.stringify(validRes.body);
    expect(rawBodyStr).not.toContain('managingpartner@lonestarcardhouse.com');
    expect(rawBodyStr).not.toContain('7135550188');

    // 5. Fail-soft upstream rejection returns HTTP 200 with proposalSent: false
    const failSoftRes = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      headers: { authorization: 'Bearer demo-token' },
      body: {
        sendOwnerProposal: true,
        ownerEmail: 'owner@offlineclub.com',
        organizationName: 'Upstream Offline Room',
      },
    });
    expect(failSoftRes.statusCode).toBe(200);
    expect(failSoftRes.body).toEqual({
      ok: true,
      proposalSent: false,
      modeledAnnualSavingsDollars: null,
    });
  });

  it('pre-fills room name & table count from sessionStorage in ClubJaqkDemoSandboxBar and obeys #SMARTERDESIGN & client-bundle laws', () => {
    const token = 'ao_0123456789abcdef0123456789ab';
    const tabSession = new Map();
    const sharedLocal = new Map();
    const makeStore = (map) => ({
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
    });

    vi.stubGlobal('window', {
      localStorage: makeStore(sharedLocal),
      sessionStorage: makeStore(tabSession),
    });
    vi.stubGlobal('document', { cookie: '' });

    saveTabProspectContext({
      outreachToken: token,
      organizationName: 'Bayou City Card House',
      city: 'Houston',
      state: 'tx',
      pokerTables: 22,
    });

    expect(normalizeOwnerProposalEmail('  Partner@BayouCardHouse.com ')).toBe(
      'partner@bayoucardhouse.com',
    );
    expect(normalizeOwnerProposalEmail('demo@clubjaqk.com')).toBeNull();
    expect(normalizeOwnerProposalEmail('invalid')).toBeNull();

    const prefill = resolveOwnerProposalPrefill();
    expect(prefill).toEqual({
      organizationName: 'Bayou City Card House',
      pokerTables: '22',
      city: 'Houston',
      state: 'TX',
      outreachToken: token,
    });

    const invalidBuilt = buildOwnerProposalRequestPayload({
      ownerEmail: 'bad-email',
      organizationName: prefill.organizationName,
      pokerTables: prefill.pokerTables,
    });
    expect(invalidBuilt).toEqual({
      ok: false,
      error: 'Valid Owner Email Required',
    });

    const validBuilt = buildOwnerProposalRequestPayload({
      ownerEmail: 'Owner@BayouCardHouse.com',
      organizationName: '',
      pokerTables: '240',
    });
    expect(validBuilt).toEqual({
      ok: true,
      payload: {
        sendOwnerProposal: true,
        ownerEmail: 'owner@bayoucardhouse.com',
        organizationName: 'Bayou City Card House',
        city: 'Houston',
        state: 'TX',
        pokerTables: 200,
        outreachToken: token,
      },
    });
    expect(sharedLocal.size).toBe(0);

    // UI static source-contract assertions on ClubJaqkDemoSandboxBar.jsx
    const barSrc = read('src/components/commander/demo/ClubJaqkDemoSandboxBar.jsx');
    expect(barSrc).toContain('data-testid="jaqk-open-owner-proposal-btn"');
    expect(barSrc).toContain('data-testid="jaqk-gm-tour-step-proposal"');
    expect(barSrc).toContain('data-testid="jaqk-owner-proposal-popover"');
    expect(barSrc).toContain('data-testid="jaqk-owner-proposal-org-input"');
    expect(barSrc).toContain('data-testid="jaqk-owner-proposal-tables-input"');
    expect(barSrc).toContain('data-testid="jaqk-owner-proposal-email-input"');
    expect(barSrc).toContain('data-testid="jaqk-submit-owner-proposal-btn"');
    expect(barSrc).toContain('data-testid="jaqk-owner-proposal-sent-badge"');
    expect(barSrc).toContain('Send Owner Proposal');
    expect(barSrc).toContain('Send Proposal & ROI');
    expect(barSrc).toContain('Proposal Sent');
    expect(barSrc).toContain('sendOwnerProposal: true');

    // Zero Node built-ins, zero server-only imports, zero dialog roles, zero prohibited palette classes
    expect(barSrc).not.toMatch(/\bnode:/);
    expect(barSrc).not.toContain('clubJaqkDemo24x7');
    expect(barSrc).not.toMatch(/role\s*=\s*["']dialog["']/i);
    expect(barSrc).not.toMatch(/\b(?:sky|cyan|amber|emerald|green|yellow|purple|violet|pink|fuchsia)-/);
    expect(barSrc).not.toMatch(/[\u2013\u2014]/);
    expect(/\p{Extended_Pictographic}/u.test(barSrc)).toBe(false);

    // Confirm jaqk-open-owner-proposal-btn sits inside jaqk-gm-guided-tour alongside Start Free Trial and Copy Trial Link
    const tourIdx = barSrc.indexOf('data-testid="jaqk-gm-guided-tour"');
    const trialIdx = barSrc.indexOf('data-testid="jaqk-launch-self-serve-trial-link"');
    const copyIdx = barSrc.indexOf('data-testid="jaqk-copy-trial-link-btn"');
    const proposalBtnIdx = barSrc.indexOf('data-testid="jaqk-open-owner-proposal-btn"');
    const useInMyRoomIdx = barSrc.indexOf('data-testid="jaqk-use-in-my-room-link"');
    expect(tourIdx).toBeGreaterThan(-1);
    expect(trialIdx).toBeGreaterThan(tourIdx);
    expect(copyIdx).toBeGreaterThan(trialIdx);
    expect(proposalBtnIdx).toBeGreaterThan(copyIdx);
    expect(useInMyRoomIdx).toBeGreaterThan(proposalBtnIdx);
  });
});

describe('11. Phase 18 Zero-Touch Trial Fast-Track, Starter Blueprint Matcher & 1-Click Setup Callback', () => {
  it('forwards venue_name/org, vertical, email, and trackingToken/sp_jaqk_outreach cookie in buildSelfServeTrialRegisterHref while redacting protected emails', () => {
    const cookieToken = 'ao_11223344556677889900aabbccdd';
    vi.stubGlobal('document', {
      cookie: `theme=dark; sp_jaqk_outreach=${cookieToken}`,
    });

    // Cookie fallback when prospect has no explicit outreachToken
    const charityHref = buildSelfServeTrialRegisterHref({
      venue_name: 'Austin Elks Lodge #201',
      city: 'Austin',
      state: 'tx',
      tables: 8,
      venue_id: 3402,
      vertical: 'charities',
      email: '  Director@AustinElks201.org ',
    });
    const parsedCharity = new URL(charityHref, 'https://smarter.poker');
    expect(parsedCharity.pathname).toBe('/commander/register');
    expect(parsedCharity.searchParams.get('tier')).toBe('club');
    expect(parsedCharity.searchParams.get('venue_id')).toBe('3402');
    expect(parsedCharity.searchParams.get('org')).toBe('Austin Elks Lodge #201');
    expect(parsedCharity.searchParams.get('city')).toBe('Austin');
    expect(parsedCharity.searchParams.get('state')).toBe('TX');
    expect(parsedCharity.searchParams.get('tables')).toBe('8');
    expect(parsedCharity.searchParams.get('vertical')).toBe('charity');
    expect(parsedCharity.searchParams.get('email')).toBe('director@austinelks201.org');
    expect(parsedCharity.searchParams.get('outreach')).toBe(cookieToken);

    // trackingToken takes precedence over cookie, poker_clubs normalizes to poker_club, and protected emails never leak
    const explicitToken = 'ao_ffeeddccbbaa9988776655443322';
    for (const protectedEmail of ['demo@clubjaqk.com', 'daniel@bekavactrading.com']) {
      const clubHref = buildSelfServeTrialRegisterHref({
        org: 'Dallas Card House',
        vertical: 'poker_clubs',
        email: protectedEmail,
        trackingToken: explicitToken,
        venue_id: 1996,
      });
      const parsedClub = new URL(clubHref, 'https://smarter.poker');
      expect(parsedClub.searchParams.get('vertical')).toBe('poker_club');
      expect(parsedClub.searchParams.get('outreach')).toBe(explicitToken);
      expect(parsedClub.searchParams.get('email')).toBeNull();
      expect(parsedClub.searchParams.get('venue_id')).toBeNull();
      expect(clubHref).not.toContain('demo@clubjaqk.com');
      expect(clubHref).not.toContain('daniel@bekavactrading.com');
    }
  });

  it('resolveStarterBlueprintKey maps charity/nonprofit orgs and <6-table rooms, 6-15 table clubs, and 16+ table card rooms to valid ROOM_STARTER_BLUEPRINTS keys', () => {
    const validBlueprintKeys = Object.keys(ROOM_STARTER_BLUEPRINTS);

    // Charity vertical & nonprofit fraternal keywords always map to social_club_6
    const charityCases = [
      { vertical: 'charity', tables: 20, orgName: 'Metro Poker Night' },
      { vertical: 'poker_club', tables: 14, orgName: 'Denver Elks Lodge 17' },
      { vertical: 'poker_club', tables: 12, orgName: 'VFW Post 4108 Fundraiser' },
      { vertical: 'poker_club', tables: 10, orgName: 'Downtown Rotary Benefit' },
      { vertical: 'poker_club', tables: 16, orgName: 'Westside Lions Poker Night' },
      { vertical: 'poker_club', tables: 18, orgName: 'Veterans Foundation Classic' },
      { vertical: 'poker_club', tables: 4, orgName: 'Boutique Social Room' },
      { vertical: 'poker_club', tables: '1-5', orgName: 'Neighborhood Poker Club' },
      {},
    ];
    for (const input of charityCases) {
      const key = resolveStarterBlueprintKey(input);
      expect(validBlueprintKeys).toContain(key);
      expect(key).toBe('social_club_6');
    }

    // 6-15 table poker clubs map to texas_club_18
    for (const tables of [6, 10, 15, '6-10']) {
      const key = resolveStarterBlueprintKey({
        vertical: 'poker_club',
        tables,
        orgName: 'Lone Star Social Club',
      });
      expect(validBlueprintKeys).toContain(key);
      expect(key).toBe('texas_club_18');
    }

    // 16+ table card rooms map to casino_room_40
    for (const tables of [16, 24, 45, '21-40', '40+']) {
      const key = resolveStarterBlueprintKey({
        vertical: 'poker_club',
        tables,
        orgName: 'Grand Championship Card Room',
      });
      expect(validBlueprintKeys).toContain(key);
      expect(key).toBe('casino_room_40');
    }

    expect(normalizeProspectVertical('charities', 'Club Poker')).toBe('charity');
    expect(normalizeProspectVertical('poker_clubs', 'Rotary Charity Gala')).toBe('charity');
    expect(normalizeProspectVertical('poker_clubs', 'Texas Card House')).toBe('poker_club');
  });

  it('hydrates register/onboarding prefill with cookie fallback and dispatches fault-isolated trial_started attribution without direct growth_* DB writes', async () => {
    const cookieToken = 'ao_abcdef0123456789abcdef012345';
    vi.stubGlobal('document', {
      cookie: `sp_jaqk_outreach=${cookieToken}`,
    });

    const prefill = resolveTrialFastTrackPrefill({
      venue_name: 'Great Lakes Poker Club',
      city: 'Detroit',
      state: 'mi',
      tables: '14',
      venue_id: '2881',
      email: 'gm@greatlakespoker.com',
      phone: '(313) 555-2671',
      vertical: 'poker_clubs',
    });
    expect(prefill).toMatchObject({
      name: 'Great Lakes Poker Club',
      city: 'Detroit',
      state: 'MI',
      tables: '14',
      tableCountRange: '11-20',
      venueId: 2881,
      vertical: 'poker_club',
      email: 'gm@greatlakespoker.com',
      phone: '+13135552671',
      outreachToken: cookieToken,
      blueprintKey: 'texas_club_18',
      hasClubPrefill: true,
      hasContactPrefill: true,
      hasBlueprintContext: true,
    });

    // Rejects Club JAQK synthetic 555900xxxx phone and protected emails during hydration
    const scrubbedPrefill = resolveTrialFastTrackPrefill({
      org: 'Sample Room',
      email: 'daniel@bekavactrading.com',
      phone: '+1 (555) 900-1004',
    });
    expect(scrubbedPrefill.email).toBe('');
    expect(scrubbedPrefill.phone).toBe('');

    // Fault-isolated 2.5s trial_started telemetry via notifyWorldHubTrialStarted
    const hubBodies = [];
    const sentRes = await notifyWorldHubTrialStarted({
      organizationName: 'Great Lakes Poker Club gm@greatlakespoker.com (313) 555-2671',
      fetchImpl: async (url, init) => {
        hubBodies.push({
          url,
          hasSignal: Boolean(init.signal),
          body: JSON.parse(init.body),
        });
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true }),
        };
      },
    });
    expect(sentRes).toEqual({ ok: true, surface: 'trial_started' });
    expect(hubBodies).toHaveLength(1);
    expect(hubBodies[0]).toEqual({
      url: 'https://smarter.poker/api/growth/capture',
      hasSignal: true,
      body: {
        action: 'record_demo_engagement',
        outreachToken: cookieToken,
        surface: 'trial_started',
        organizationName: 'Great Lakes Poker Club',
      },
    });

    // Non-blocking fail-soft on timeout/network rejection
    const timeoutRes = await notifyWorldHubTrialStarted({
      outreachToken: cookieToken,
      organizationName: 'Offline Room',
      timeoutMs: 15,
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new Error('AbortError')));
        }),
    });
    expect(timeoutRes).toEqual({ ok: false });

    // Static contracts on register.js, onboarding.js, and clubJaqkDemoProspect.js
    const prospectSrc = read('src/lib/commander/clubJaqkDemoProspect.js');
    const registerSrc = read('pages/commander/register.js');
    const onboardingSrc = read('pages/commander/onboarding.js');

    expect(prospectSrc).not.toMatch(/\bnode:/);
    expect(prospectSrc).not.toMatch(/\.from\(\s*['"`]growth_/);
    expect(registerSrc).toContain('resolveTrialFastTrackPrefill');
    expect(registerSrc).toContain('notifyWorldHubTrialStarted');
    expect(registerSrc).not.toMatch(/\.from\(\s*['"`]growth_/);
    expect(onboardingSrc).toContain('resolveTrialFastTrackPrefill');
    expect(onboardingSrc).toContain('notifyWorldHubTrialStarted');
    expect(onboardingSrc).not.toMatch(/\.from\(\s*['"`]growth_/);
    expect(onboardingSrc).not.toMatch(/\bfetch\(/);
    expect(/\p{Extended_Pictographic}/u.test(registerSrc)).toBe(false);
    expect(/\p{Extended_Pictographic}/u.test(onboardingSrc)).toBe(false);
  });

  it('builds request_whisper_callback and book_setup_call payloads in ClubJaqkDemoSandboxBar while quarantining demo 555900xxxx phones', () => {
    const token = 'ao_0123456789abcdef0123456789ab';
    const tabSession = new Map();
    const sharedLocal = new Map();
    const makeStore = (map) => ({
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
    });

    vi.stubGlobal('window', {
      localStorage: makeStore(sharedLocal),
      sessionStorage: makeStore(tabSession),
    });
    vi.stubGlobal('document', { cookie: '' });

    saveTabProspectContext({
      outreachToken: token,
      organizationName: 'Lone Star Card House',
      city: 'Houston',
      state: 'tx',
      pokerTables: 18,
    });

    // Demo & malformed phones rejected
    expect(normalizeProspectCallbackPhone('')).toBeNull();
    expect(normalizeProspectCallbackPhone('12345')).toBeNull();
    expect(normalizeProspectCallbackPhone('+1 (555) 900-1001')).toBeNull();
    expect(normalizeProspectCallbackPhone('555-014-2233')).toBeNull();
    expect(normalizeProspectCallbackPhone('(713) 555-2840')).toBe('+17135552840');

    expect(
      buildSetupCallRequestPayload({
        mode: 'callback',
        phone: '555-900-1009',
      }),
    ).toEqual({
      ok: false,
      error: 'Valid Callback Phone Required',
    });

    // 1. 60-Second Whisper Callback payload
    const whisperBuilt = buildSetupCallRequestPayload({
      mode: 'callback',
      phone: '(713) 555-2840',
    });
    expect(whisperBuilt).toEqual({
      ok: true,
      payload: {
        action: 'request_whisper_callback',
        phone: '+17135552840',
        organizationName: 'Lone Star Card House',
        city: 'Houston',
        state: 'TX',
        pokerTables: 18,
        outreachToken: token,
        source: 'club_jaqk_sandbox_bar',
      },
    });

    // 2. 10-Min Setup Call booking payload
    expect(SETUP_CALL_SLOTS.length).toBeGreaterThanOrEqual(4);
    const bookedBuilt = buildSetupCallRequestPayload({
      mode: 'book',
      phone: '1-512-555-2910',
      preferredSlot: 'tomorrow_morning',
      organizationName: 'Austin Card Club',
      pokerTables: '12',
    });
    expect(bookedBuilt).toEqual({
      ok: true,
      payload: {
        action: 'book_setup_call',
        phone: '+15125552910',
        organizationName: 'Austin Card Club',
        city: 'Houston',
        state: 'TX',
        pokerTables: 12,
        outreachToken: token,
        source: 'club_jaqk_sandbox_bar',
        preferredSlot: 'tomorrow_morning',
        preferredWindow: 'Tomorrow Morning (10:00 AM - 12:00 PM)',
      },
    });

    // Protected owner email rejected in normalizeOwnerProposalEmail & validateOwnerProposalEmail
    expect(normalizeOwnerProposalEmail('daniel@bekavactrading.com')).toBeNull();
    expect(routes.validateOwnerProposalEmail('daniel@bekavactrading.com')).toBeNull();

    const barSrc = read('src/components/commander/demo/ClubJaqkDemoSandboxBar.jsx');
    expect(barSrc).toContain('data-testid="jaqk-proposal-mode-email"');
    expect(barSrc).toContain('data-testid="jaqk-proposal-mode-callback"');
    expect(barSrc).toContain('data-testid="jaqk-proposal-mode-book"');
    expect(barSrc).toContain('data-testid="jaqk-callback-phone-input"');
    expect(barSrc).toContain('data-testid="jaqk-setup-slot-select"');
    expect(barSrc).toContain('data-testid="jaqk-submit-callback-btn"');
    expect(barSrc).toContain("'request_whisper_callback'");
    expect(barSrc).toContain("'book_setup_call'");
    expect(barSrc).not.toMatch(/role\s*=\s*["']dialog["']/i);
  });

  it('forwards surface: trial_started and roi_modeled cleanly in POST /api/demo/jaqk-heartbeat with cookie fallback and zero PII leak', async () => {
    const cookieToken = 'ao_88889999aaaabbbbccccddddeeee';
    const captured = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init = {}) => {
        const parsed = JSON.parse(String(init.body || '{}'));
        captured.push({ url: String(url), body: parsed });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            isFirstDemoLaunch: false,
            surfacesExplored: ['waitlist', parsed.surface],
            prefill: {
              organizationName: 'Secret Club',
              prospectEmail: 'daniel@bekavactrading.com',
              contactEmail: 'demo@clubjaqk.com',
              prospectPhone: '+13125550199',
            },
          }),
        };
      }),
    );

    const trialRes = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      headers: {
        authorization: 'Bearer demo-token',
        cookie: `sp_jaqk_outreach=${cookieToken}`,
      },
      body: {
        surface: 'trial_started',
      },
    });
    expect(trialRes.statusCode).toBe(200);
    expect(trialRes.body).toEqual({
      ok: true,
      auth: 'demo-session',
      trackedSurface: 'trial_started',
      demoSurfacesExplored: ['waitlist', 'trial_started'],
    });

    const roiRes = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      headers: {
        authorization: 'Bearer demo-token',
      },
      body: {
        trackSurface: 'roi_modeled',
        outreachToken: cookieToken,
      },
    });
    expect(roiRes.statusCode).toBe(200);
    expect(roiRes.body).toEqual({
      ok: true,
      auth: 'demo-session',
      trackedSurface: 'roi_modeled',
      demoSurfacesExplored: ['waitlist', 'roi_modeled'],
    });

    expect(captured).toEqual([
      {
        url: 'https://smarter.poker/api/growth/capture',
        body: {
          action: 'record_demo_engagement',
          outreachToken: cookieToken,
          surface: 'trial_started',
        },
      },
      {
        url: 'https://smarter.poker/api/growth/capture',
        body: {
          action: 'record_demo_engagement',
          outreachToken: cookieToken,
          surface: 'roi_modeled',
        },
      },
    ]);

    const combinedJson = JSON.stringify({ trial: trialRes.body, roi: roiRes.body });
    expect(combinedJson).not.toContain('demo@clubjaqk.com');
    expect(combinedJson).not.toContain('daniel@bekavactrading.com');
    expect(combinedJson).not.toContain('3125550199');
  });

  it('bridges request_whisper_callback, book_setup_call, and cross-origin browser trial_started pings same-origin via /api/demo/jaqk-heartbeat with zero CORS preflight or PII leakage', async () => {
    const barSrc = read('src/components/commander/demo/ClubJaqkDemoSandboxBar.jsx');
    expect(barSrc).not.toContain('`${DEFAULT_WORLD_HUB_ORIGIN}/api/growth/capture`');
    expect(barSrc).not.toMatch(/fetch\(\s*['"`]https:\/\/smarter\.poker\/api\//);

    const cookieToken = 'ao_abcdef0123456789abcdef012345';

    // 1. Cross-origin browser on commander.smarter.poker routes notifyWorldHubTrialStarted same-origin
    vi.stubGlobal('window', {
      location: { origin: 'https://commander.smarter.poker' },
    });
    const browserTrialCalls = [];
    const browserTrialRes = await notifyWorldHubTrialStarted({
      outreachToken: cookieToken,
      organizationName: 'Alamo Card Club',
      fetchImpl: async (url, init) => {
        browserTrialCalls.push({ url: String(url), body: JSON.parse(init.body) });
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, surface: 'trial_started' }),
        };
      },
    });
    expect(browserTrialRes).toEqual({ ok: true, surface: 'trial_started' });
    expect(browserTrialCalls).toEqual([
      {
        url: '/api/commander/demo/jaqk-heartbeat',
        body: {
          action: 'record_demo_engagement',
          outreachToken: cookieToken,
          surface: 'trial_started',
          organizationName: 'Alamo Card Club',
        },
      },
    ]);

    const hubCaptured = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init = {}) => {
        const parsed = JSON.parse(String(init.body || '{}'));
        hubCaptured.push({ url: String(url), body: parsed });
        if (parsed.action === 'book_setup_call') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              bookingConfirmed: true,
              preferredSlot: parsed.preferredSlot,
              phoneE164: '+15125552910',
              email: 'daniel@bekavactrading.com',
            }),
          };
        }
        if (parsed.action === 'request_whisper_callback') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              callbackQueued: true,
              bridgeInitiated: true,
              phoneE164: '+17135552840',
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            surfacesExplored: ['trial_started'],
          }),
        };
      }),
    );

    // 2. Public trial_started ping from /commander/register works without demo@clubjaqk.com bearer when ao_ token is valid
    const publicTrialPing = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      body: {
        action: 'record_demo_engagement',
        outreachToken: cookieToken,
        surface: 'trial_started',
      },
    });
    expect(publicTrialPing.statusCode).toBe(200);
    expect(publicTrialPing.body).toEqual({ ok: true, surface: 'trial_started' });

    // Invalid token without demo auth still fails closed with 401
    const badPublicPing = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      body: {
        action: 'record_demo_engagement',
        outreachToken: 'not_an_ao_token',
        surface: 'trial_started',
      },
    });
    expect(badPublicPing.statusCode).toBe(401);

    // 3. Setup call booking & whisper callback require demo session auth
    const unauthBook = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      body: {
        action: 'book_setup_call',
        phone: '+15125552910',
        preferredSlot: 'tomorrow_morning',
      },
    });
    expect(unauthBook.statusCode).toBe(401);

    // Quarantined 555-900-xxxx demo phone rejected with 400
    const demoPhoneRes = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      headers: { authorization: 'Bearer demo-token' },
      body: {
        action: 'request_whisper_callback',
        phone: '+15559001005',
      },
    });
    expect(demoPhoneRes.statusCode).toBe(400);

    // Authenticated book_setup_call via cookie fallback
    const bookRes = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      headers: {
        authorization: 'Bearer demo-token',
        cookie: `sp_jaqk_outreach=${cookieToken}`,
      },
      body: {
        action: 'book_setup_call',
        phone: '(512) 555-2910',
        organizationName: 'Alamo Card Club',
        city: 'San Antonio',
        state: 'TX',
        pokerTables: 16,
        preferredSlot: 'tomorrow_morning',
        preferredWindow: 'Tomorrow Morning (10:00 AM - 12:00 PM)',
      },
    });
    expect(bookRes.statusCode).toBe(200);
    expect(bookRes.body).toEqual({
      ok: true,
      auth: 'demo-session',
      bookingConfirmed: true,
      preferredSlot: 'tomorrow_morning',
    });

    // Authenticated request_whisper_callback
    const cbRes = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      headers: {
        authorization: 'Bearer demo-token',
        cookie: `sp_jaqk_outreach=${cookieToken}`,
      },
      body: {
        requestWhisperCallback: true,
        prospectPhone: '(713) 555-2840',
        organizationName: 'Lone Star Card House',
        city: 'Houston',
        state: 'TX',
        pokerTables: 18,
      },
    });
    expect(cbRes.statusCode).toBe(200);
    expect(cbRes.body).toEqual({
      ok: true,
      auth: 'demo-session',
      callbackQueued: true,
      bridgeInitiated: true,
    });

    const scrubbedOut = JSON.stringify({ book: bookRes.body, cb: cbRes.body });
    expect(scrubbedOut).not.toContain('5125552910');
    expect(scrubbedOut).not.toContain('7135552840');
    expect(scrubbedOut).not.toContain('daniel@bekavactrading.com');
    expect(hubCaptured.map((c) => c.body.action)).toEqual([
      'record_demo_engagement',
      'book_setup_call',
      'request_whisper_callback',
    ]);
  });

  it('guarantees Players In Room, Running Tournaments, Seated Cash & Tournament Players, Sessions, Cage & Public Venue-1996 Visibility are NEVER empty 24/7', async () => {
    // Start with a degraded/stale room: room_open=false, owner PII in settings, duplicate cash games, zero seats/sessions/entries
    harness.db.tables.commander_venue_settings = [
      {
        venue_id: JAQK_VENUE_ID,
        room_open: false,
        show_player_names_on_display: false,
        desk_customization: {
          tickerMessage: 'Live Waitlist - Test Message',
          dismissed_floor_alerts_updated_by: 'DAN BEKAVAC',
          tc_config: {
            room_status: 'closed',
            last_open_day: {
              business_date: '2026-12-22',
              opened_at: '2026-12-22T16:33:39.038Z',
              opened_by_name: 'DAN BEKAVAC',
              opening_bank: 1000,
            },
            fleet_power_mode: { mode: 'dim', updated_by: 'DAN BEKAVAC' },
          },
        },
      },
    ];
    // Duplicate running games on Table 1 that must be deduplicated
    harness.db.tables.commander_games.push(
      { id: 'dup-g1', venue_id: JAQK_VENUE_ID, table_id: 'tbl-1', game_type: 'nlh', stakes: '1/2', status: 'running', current_players: 8 },
      { id: 'dup-g2', venue_id: JAQK_VENUE_ID, table_id: 'tbl-1', game_type: 'nlh', stakes: '1/2', status: 'running', current_players: 9 },
    );

    const now = new Date('2027-01-01T22:30:00.000Z');
    const ensured = await ensureClubJaqkDemoAccount(harness.client());
    const hb = await runClubJaqk24x7FloorHeartbeat(harness.client(), { now });

    // 1. Exact stack conservation math
    const distributed = distributeExactTournamentStacks(900000, 24, 0);
    expect(distributed).toHaveLength(24);
    expect(distributed.reduce((s, v) => s + v, 0)).toBe(900000);

    // 2. Room Open & zero real owner PII / "Test Message" in venue settings
    const settingsRow = harness.db.tables.commander_venue_settings[0];
    expect(settingsRow.room_open).toBe(true);
    expect(settingsRow.show_player_names_on_display).toBe(true);
    expect(settingsRow.desk_customization.tc_config.room_status).toBe('open');
    expect(JSON.stringify(settingsRow)).not.toContain('BEKAVAC');
    expect(settingsRow.desk_customization.tickerMessage).not.toMatch(/\btest\b/i);

    // 3. Deduplicated 6 running cash games + non-empty physical seats, active sessions, game seats, player sessions & rotations
    const runningGames = harness.db.tables.commander_games.filter((g) => g.status === 'running');
    expect(runningGames).toHaveLength(6);

    const occupiedCashSeats = (harness.db.tables.commander_table_seats || []).filter((s) => s.status === 'occupied');
    expect(occupiedCashSeats.length).toBeGreaterThanOrEqual(42);
    expect(occupiedCashSeats.every((s) => !isSyntheticCommanderPersonName(s.player_name) && s.current_chips >= 100)).toBe(true);

    const activeTableSessions = (harness.db.tables.commander_table_sessions || []).filter((s) => s.status === 'active');
    expect(activeTableSessions.length).toBe(occupiedCashSeats.length);
    const uniqueSeatKeys = new Set(activeTableSessions.map((s) => `${s.table_number}:${s.seat_number}`));
    const uniqueMemberIds = new Set(activeTableSessions.map((s) => s.member_id));
    expect(uniqueSeatKeys.size).toBe(activeTableSessions.length);
    expect(uniqueMemberIds.size).toBe(activeTableSessions.length);

    const activePlayerSessions = (harness.db.tables.commander_player_sessions || []).filter((s) => s.status === 'active');
    expect(activePlayerSessions.length).toBeGreaterThanOrEqual(36);

    const openRotations = (harness.db.tables.commander_dealer_rotations || []).filter((r) => r.ended_at == null);
    expect(openRotations.length).toBe(11); // 6 cash + 5 tournament tables

    // 4. Dual running tournaments + registration + completed today, ALL with real commander_tournament_entries
    const allEntries = harness.db.tables.commander_tournament_entries || [];
    const primaryEntries = allEntries.filter((e) => e.tournament_id === hb.liveTournament.id);
    const primaryActive = primaryEntries.filter((e) => e.status === 'active');
    expect(primaryEntries).toHaveLength(36);
    expect(primaryActive).toHaveLength(24);
    expect(primaryActive.reduce((s, e) => s + e.current_chips, 0)).toBe(36 * 25000);
    const primaryTourneyRow = harness.db.tables.commander_tournaments.find((t) => t.id === hb.liveTournament.id);
    expect(primaryTourneyRow.settings?.clock_state?.isRunning).toBe(true);
    expect(primaryActive.every((e) => isTableSeatPaid(e, primaryTourneyRow) && !isSyntheticCommanderPersonName(e.player_name))).toBe(true);

    const secondaryEntries = allEntries.filter((e) => e.tournament_id === hb.secondaryLiveTournament.id);
    const secondaryActive = secondaryEntries.filter((e) => e.status === 'active');
    expect(secondaryEntries).toHaveLength(24);
    expect(secondaryActive).toHaveLength(14);
    expect(secondaryActive.reduce((s, e) => s + e.current_chips, 0)).toBe(24 * 20000);

    const regEntries = allEntries.filter((e) => e.tournament_id === hb.registeringTournament.id && e.status === 'registered');
    expect(regEntries).toHaveLength(22);

    const compEntries = allEntries.filter((e) => e.tournament_id === hb.completedTournament.id);
    expect(compEntries.filter((e) => e.status === 'winner')).toHaveLength(1);
    expect(compEntries.filter((e) => e.payout_status === 'paid')).toHaveLength(5);

    // 5. Daily cage transactions populated with zero synthetic names
    const cageTx = harness.db.tables.commander_cash_transactions || [];
    expect(cageTx.length).toBe(12);
    expect(cageTx.every((tx) => !isSyntheticCommanderPersonName(tx.player_name))).toBe(true);

    // 6. GET /api/tables?venue_id=1996 returns BOTH cash & tournament seated players (> 75 Players In Room!)
    const demoSession = signStaffSession({
      id: ensured.staff.id,
      user_id: DEMO_USER.id,
      venue_id: JAQK_VENUE_ID,
      role: 'manager',
      email: JAQK_DEMO_EMAIL,
      display_name: JAQK_DEMO_DISPLAY_NAME,
      is_demo: true,
    });
    const staffHeaders = { 'x-staff-session': JSON.stringify(demoSession) };
    const tablesRes = await call(routes.tablesIndex, {
      method: 'GET',
      query: { venue_id: String(JAQK_VENUE_ID) },
      headers: staffHeaders,
    });
    expect(tablesRes.statusCode).toBe(200);
    const apiTables = tablesRes.body.data.tables;
    const totalPlayersInRoom = apiTables.reduce((sum, t) => sum + (t.seated_count || (t.seats || []).length), 0);
    expect(totalPlayersInRoom).toBe(occupiedCashSeats.length + 24 + 14);
    const tourneyTable15 = apiTables.find((t) => Number(t.table_number) === 15);
    expect(tourneyTable15.seats.length).toBe(8);
    expect(tourneyTable15.seats[0].is_tournament).toBe(true);

    // 7. Venue-scoped unauthenticated Kiosk / Lobby / Wall TV reads return venue 1996 tournaments,
    //    while cross-venue Smarter.Poker player directory STILL excludes broadcast_to_smarter=false!
    expect(isClubJaqkSampleVenueId(1996)).toBe(true);
    expect(isClubJaqkSampleVenueId(1828)).toBe(false);
    expect(isPublicTournamentRow(primaryTourneyRow)).toBe(false);
    expect(isPublicTournamentRow(primaryTourneyRow, { allowClubJaqkSampleVenue: true })).toBe(true);

    // Attach PostgREST joined marker for memoryDb (which does not execute FK !inner joins)
    for (const t of harness.db.tables.commander_tournaments) {
      t['poker_venues.is_active'] = true;
      t.poker_venues = { id: t.venue_id, name: 'Club JAQK', is_active: true, is_suppressed: false, canonical_venue_id: null };
    }
    harness.db.tables.commander_tournaments.push({
      id: 'real-venue-1828-open',
      venue_id: 1828,
      name: 'Austin Card House Daily $3K GTD',
      tournament_type: 'freezeout',
      status: 'registration',
      buyin_amount: 120,
      starting_chips: 20000,
      scheduled_start: new Date(Date.now() + 2 * 3600 * 1000).toISOString(),
      broadcast_to_smarter: true,
      settings: {},
      'poker_venues.is_active': true,
      poker_venues: { id: 1828, name: 'Austin Card House', is_active: true, is_suppressed: false, canonical_venue_id: null },
    });

    const publicVenueTourneys = await call(routes.tournamentsIndex, {
      method: 'GET',
      query: { venue_id: String(JAQK_VENUE_ID) },
    });
    expect(publicVenueTourneys.statusCode).toBe(200);
    const activePublicVenueTourneys = publicVenueTourneys.body.data.tournaments.filter((t) =>
      ['running', 'registration'].includes(t.status),
    );
    expect(activePublicVenueTourneys.length).toBe(3);

    const crossVenueTourneys = await call(routes.tournamentsIndex, {
      method: 'GET',
      query: {},
    });
    expect(crossVenueTourneys.statusCode).toBe(200);
    expect(crossVenueTourneys.body.data.tournaments.filter((t) => Number(t.venue_id) === JAQK_VENUE_ID)).toHaveLength(0);
    expect(crossVenueTourneys.body.data.tournaments.some((t) => t.id === 'real-venue-1828-open')).toBe(true);

    const liveClockRes = await call(routes.liveClock, {
      method: 'GET',
      query: { venue_id: String(JAQK_VENUE_ID) },
    });
    expect(liveClockRes.statusCode).toBe(200);
    expect(liveClockRes.body.data.active_tournament).toBeTruthy();
    expect(liveClockRes.body.data.active_tournament.status).toBe('running');

    // 8. 15-minute Vercel cron (/api/cron/tournament-lifecycle) runs Club JAQK 24/7 heartbeat
    const prevCronSecret = process.env.CRON_SECRET;
    process.env.CRON_SECRET = 'test-jaqk-cron-token';
    try {
      const cronRes = await call(routes.tournamentLifecycleCron, {
        method: 'GET',
        headers: { authorization: 'Bearer test-jaqk-cron-token' },
      });
      expect(cronRes.statusCode).toBe(200);
      expect(cronRes.body.data.jaqk_demo_heartbeat).toMatchObject({
        ok: true,
        running_cash_games: 6,
        running_tournaments: 2,
      });
      expect(cronRes.body.data.jaqk_demo_heartbeat.players_in_room).toBeGreaterThanOrEqual(72);
    } finally {
      if (prevCronSecret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = prevCronSecret;
    }

    // 9. Manual /commander/login hydration contract for demo@clubjaqk.com
    const loginSrc = read('pages/commander/login.js');
    expect(loginSrc).toContain("localStorage.setItem('commander_demo_mode', 'jaqk')");
    expect(loginSrc).toContain("localStorage.setItem('commander_active_venue_id', '1996')");
    expect(loginSrc).toContain("fetch('/api/commander/demo/jaqk-launch'");
    expect(loginSrc).toContain('pulseOnly: true');
  });

  it('keeps Club JAQK demo users logged in across Kiosk, Table Tablets, Cashier, Settings, concurrent Sign Outs, and leftover kiosk locks while preserving real owner/club security', async () => {
    const {
      isClubJaqkDemoBrowserSession,
      releaseKioskConfinementOnSignIn,
      releaseDemoKioskAndDeviceLocks,
    } = await import('../../src/lib/commander/clubJaqkDemoProspect');
    const { isStaffSessionHealthy } = await import('../../src/lib/commander/staffSession');

    const makeStorage = (entries = []) => {
      const map = new Map(entries);
      return {
        map,
        get length() {
          return map.size;
        },
        key: (idx) => Array.from(map.keys())[idx] ?? null,
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => map.set(k, String(v)),
        removeItem: (k) => map.delete(k),
      };
    };

    // 1. isClubJaqkDemoBrowserSession strictly isolates venue 1996 demo vs real owner & real clubs
    const demoStore = makeStorage([
      ['commander_staff', JSON.stringify({ venue_id: 1996, role: 'manager', email: 'demo@clubjaqk.com', is_demo: true })],
      ['commander_kiosk_locked', '1'],
      ['commander_kiosk_device_token', 'kiosk-1996-tok'],
      ['commander_device_credentials', JSON.stringify({ '1996:room': { token: 't1' }, '42:room': { token: 't2' } })],
      ['commander_device_credential:1996:17', 'legacy-revoked'],
    ]);
    const demoSessionStore = makeStorage([['commander_kiosk_pin_handoff', '1']]);
    expect(isClubJaqkDemoBrowserSession(demoStore)).toBe(true);

    const realOwnerStore = makeStorage([
      ['commander_staff', JSON.stringify({ venue_id: 1996, role: 'owner', email: 'daniel@bekavactrading.com' })],
      ['commander_demo_mode', 'jaqk'],
    ]);
    expect(isClubJaqkDemoBrowserSession(realOwnerStore)).toBe(false);

    const otherVenueStore = makeStorage([
      ['commander_staff', JSON.stringify({ venue_id: 1828, role: 'manager', email: 'demo@clubjaqk.com', is_demo: true })],
    ]);
    expect(isClubJaqkDemoBrowserSession(otherVenueStore)).toBe(false);

    // 2. releaseDemoKioskAndDeviceLocks clears 1996 kiosk/device locks while preserving other venues
    releaseDemoKioskAndDeviceLocks(demoStore, demoSessionStore);
    expect(demoStore.getItem('commander_kiosk_locked')).toBeNull();
    expect(demoStore.getItem('commander_kiosk_device_token')).toBeNull();
    expect(demoStore.getItem('commander_device_credential:1996:17')).toBeNull();
    expect(demoSessionStore.getItem('commander_kiosk_pin_handoff')).toBeNull();
    expect(JSON.parse(demoStore.getItem('commander_device_credentials'))).toEqual({
      '42:room': { token: 't2' },
    });

    const poisonedSignInStore = makeStorage([
      ['commander_kiosk_locked', '1'],
      ['commander_kiosk_device_token', 'stale-kiosk-tok'],
    ]);
    releaseKioskConfinementOnSignIn(poisonedSignInStore, demoSessionStore);
    expect(poisonedSignInStore.getItem('commander_kiosk_locked')).toBeNull();
    expect(poisonedSignInStore.getItem('commander_kiosk_device_token')).toBeNull();

    // 3. check-subscription returns security_gate_enabled: false and sid/id-free 24h staff_session for demo@clubjaqk.com ONLY
    const subRes = await call(routes.checkSubscription, {
      method: 'POST',
      headers: { authorization: 'Bearer demo-token' },
      body: { preferred_venue_id: 1996 },
    });
    expect(subRes.statusCode).toBe(200);
    expect(subRes.body.security_gate_enabled).toBe(false);
    expect(subRes.body.staff_session.sid).toBeUndefined();
    expect(subRes.body.staff_session.id).toBeUndefined();
    expect(subRes.body.staff_session.user_id).toBe(DEMO_USER.id);
    expect(subRes.body.staff_session.is_demo).toBe(true);
    expect(isStaffSessionHealthy(subRes.body.staff_session)).toBe(true);
    // Expired >24h demo session is accurately detected as unhealthy (was previously masked by PIN `id`)
    expect(
      isStaffSessionHealthy({
        ...subRes.body.staff_session,
        session_ts: Date.now() - 25 * 3600 * 1000,
      }),
    ).toBe(false);

    // 4. jaqk-launch pulseOnly: true pulses floor + mints PIN cookie WITHOUT calling signInWithPassword
    let signInCalls = 0;
    mockSignInResult = () => {
      signInCalls += 1;
      return {
        data: { session: { access_token: 'a', refresh_token: 'r', user: DEMO_USER }, user: DEMO_USER },
        error: null,
      };
    };
    const pulseRes = await call(routes.jaqkLaunch, {
      method: 'POST',
      body: { surface: '/commander/dashboard', pulseOnly: true },
    });
    expect(pulseRes.statusCode).toBe(200);
    expect(pulseRes.body).toMatchObject({ ok: true, pulseOnly: true });
    expect(signInCalls).toBe(0);
    expect(String(pulseRes.getHeader('set-cookie') || '')).toContain('commander_admin_session=');

    // 5. ensureClubJaqkOpenBusinessDay clears stale revoked_device_ids on venue 1996
    harness.db.tables.commander_venue_settings = [
      {
        venue_id: JAQK_VENUE_ID,
        room_open: true,
        show_player_names_on_display: true,
        desk_customization: {
          tickerMessage: 'Club JAQK 24/7 Live Poker Room',
          tc_config: {
            room_status: 'open',
            revoked_device_ids: { 'tablet-1996-table-17': '2026-12-22T20:20:26.860Z' },
          },
        },
      },
    ];
    await runClubJaqk24x7FloorHeartbeat(harness.client());
    const cleanedSettings = harness.db.tables.commander_venue_settings.find((s) => Number(s.venue_id) === JAQK_VENUE_ID);
    expect(cleanedSettings.desk_customization.tc_config.revoked_device_ids).toEqual({});

    // 6. Source contracts across Kiosk, Table Tablets, Demo, Login, SSO, Dashboard & SandboxBar
    const kioskSrc = read('pages/commander/kiosk.js');
    expect(kioskSrc).toContain('isClubJaqkDemoBrowserSession(window.localStorage)');
    expect(kioskSrc).toContain('releaseDemoKioskAndDeviceLocks(window.localStorage, window.sessionStorage)');

    for (const relPath of [
      'pages/commander/dealer/[tableNumber].js',
      'pages/commander/tablet/[tableNumber].js',
      'pages/commander/player/[tableNumber].js',
    ]) {
      const deviceSrc = read(relPath);
      expect(deviceSrc).toContain('keepDemoStaff');
    }

    expect(read('pages/commander/demo.js')).toContain('releaseDemoKioskAndDeviceLocks');
    expect(read('pages/commander/login.js')).toContain("removeItem('commander_kiosk_locked')");
    expect(read('pages/auth/sso.js')).toContain("removeItem('commander_kiosk_locked')");
    expect(read('pages/commander/dashboard.js')).toContain('isHealthyJaqkDemoStaff');
    expect(read('src/components/commander/demo/ClubJaqkDemoSandboxBar.jsx')).toContain('releaseDemoKioskAndDeviceLocks');
  });

  it('hardens all 18 zero-friction 24/7 Club JAQK sample room items against regressions', async () => {
    // Seed 80 realistic human members so all disjoint cash, tournament, league, freeroll, and churn cohorts populate
    const humanFirsts = ['Marcus', 'Sarah', 'David', 'Elena', 'Brandon', 'Rachel', 'Carlos', 'Natalie', 'Victor', 'Hannah'];
    const humanLasts = ['Chen', 'Rodriguez', 'Thompson', 'Rostova', 'Carter', 'Kim', 'Mendoza', 'Brooks', 'Nguyen', 'Patel'];
    harness.db.tables.commander_members = Array.from({ length: 80 }, (_, idx) => {
      const num = String(idx + 1).padStart(5, '0');
      return {
        id: `jaqk-m-${num}`,
        venue_id: JAQK_VENUE_ID,
        member_number: `JAQK-${num}`,
        qr_code: `CMD-1996-JAQK${num}`,
        first_name: humanFirsts[idx % humanFirsts.length],
        last_name: `${humanLasts[Math.floor(idx / humanFirsts.length) % humanLasts.length]}`,
        phone: `555900${String(1100 + idx)}`,
        membership_tier: idx < 12 ? 'vip' : idx < 30 ? 'monthly' : 'standard',
        membership_status: 'active',
        comp_balance: 0,
      };
    });
    harness.db.tables.commander_staff.push(
      staffRow('floor-1996', JAQK_VENUE_ID, 'floor', { display_name: 'Lisa Chen', qr_code: 'CMD-1996-legacyqr' }),
      staffRow('cashier-1996', JAQK_VENUE_ID, 'cashier', { display_name: 'Patrick Callahan', qr_code: 'STAFF-1996-a8fca6c0' }),
    );
    // Insert a stale 26-hour open shift to prove auto-heal closes shifts >10h before FORGOTTEN_SHIFT_MS (20h)
    harness.db.tables.commander_time_clock = [
      {
        id: 'stale-shift-26h',
        venue_id: JAQK_VENUE_ID,
        staff_id: 'dealer-1',
        clock_in: new Date(Date.now() - 26 * 3600 * 1000).toISOString(),
        clock_out: null,
      },
    ];

    const ensured = await ensureClubJaqkDemoAccount(harness.client());
    expect(ensured.staff.qr_code).toBe('STAFF-1996-JAQKDEMO');
    const demoProfile = (harness.db.tables.profiles || []).find((p) => p.email === JAQK_DEMO_EMAIL);
    expect(demoProfile?.avatar_url).toBe(JAQK_SAFE_AVATAR_URL);
    expect(demoProfile?.use_avatar_as_profile_pic).toBe(false);

    // Run full 24/7 floor + secondary modules heartbeat (Items #4, #5, #6, #14, #16)
    const floor = await runClubJaqk24x7FloorHeartbeat(harness.client(), { forceReset: true });
    expect(floor.ok).toBe(true);
    expect(floor.runningCashGamesCount).toBe(6);
    expect(floor.runningTournamentsCount).toBe(2);

    expect((harness.db.tables.commander_promotions || []).filter((p) => p.status === 'active').length).toBeGreaterThanOrEqual(4);
    expect((harness.db.tables.commander_high_hands || []).some((h) => h.status === 'verified' && h.verified === true)).toBe(true);
    expect((harness.db.tables.commander_progressive_jackpots || []).length).toBeGreaterThanOrEqual(2);
    expect((harness.db.tables.commander_promotion_awards || []).length).toBeGreaterThanOrEqual(3);

    expect((harness.db.tables.commander_leagues || []).some((l) => l.status === 'active')).toBe(true);
    expect((harness.db.tables.commander_league_standings || []).length).toBeGreaterThanOrEqual(16);
    expect((harness.db.tables.commander_league_adjustments || []).length).toBeGreaterThanOrEqual(16);
    expect((harness.db.tables.commander_league_memberships || []).length).toBeGreaterThanOrEqual(16);
    expect((harness.db.tables.commander_freerolls || []).some((f) => f.status === 'qualifying')).toBe(true);
    expect((harness.db.tables.commander_freeroll_qualifications || []).length).toBeGreaterThanOrEqual(16);

    // Stale 26h shift closed + fresh (<10h) open shifts created + legacy CMD- staff QR normalized to STAFF-1996-*
    const staleShiftAfter = (harness.db.tables.commander_time_clock || []).find((c) => c.id === 'stale-shift-26h');
    expect(staleShiftAfter?.clock_out).toBeTruthy();
    const openShiftsAfter = (harness.db.tables.commander_time_clock || []).filter((c) => c.clock_out == null);
    expect(openShiftsAfter.length).toBeGreaterThanOrEqual(4);
    const floorStaffAfter = harness.db.tables.commander_staff.find((s) => s.id === 'floor-1996');
    expect(floorStaffAfter?.qr_code).toMatch(/^STAFF-1996-/);
    expect((harness.db.tables.commander_staff_shifts || []).length).toBeGreaterThanOrEqual(20);
    // The demo never calls the floor by itself: its floor calls are resolved history only.
    const demoCalls = harness.db.tables.commander_floor_calls || [];
    expect(demoCalls.length).toBeGreaterThanOrEqual(4);
    expect(demoCalls.every((c) => c.status === 'resolved')).toBe(true);
    expect((harness.db.tables.commander_shift_handoffs || []).length).toBeGreaterThanOrEqual(2);
    expect((harness.db.tables.commander_cashier_drawers || []).some((d) => d.status === 'open')).toBe(true);

    // AI Churn historical ended sessions, comp rates/logs, activity feed, incidents, live stream, 14d analytics
    expect((harness.db.tables.commander_comp_rates || []).length).toBeGreaterThanOrEqual(3);
    expect((harness.db.tables.commander_member_comp_log || []).length).toBeGreaterThanOrEqual(6);
    expect((harness.db.tables.commander_table_sessions || []).filter((s) => s.status === 'ended').length).toBeGreaterThanOrEqual(30);
    expect((harness.db.tables.commander_notifications || []).some((n) => n.metadata?.campaign_kind === 'churn_winback')).toBe(true);
    expect((harness.db.tables.commander_activity_log || []).length).toBeGreaterThanOrEqual(6);
    expect((harness.db.tables.commander_incidents || []).length).toBeGreaterThanOrEqual(2);
    expect((harness.db.tables.commander_streams || []).some((s) => s.status === 'live')).toBe(true);
    expect((harness.db.tables.commander_analytics_daily || []).length).toBeGreaterThanOrEqual(14);
    // Real TVs register themselves; the sample floor must never invent one.
    expect(harness.db.tables.commander_table_displays || []).toHaveLength(0);
    expect((harness.db.tables.commander_club_announcements || []).length).toBeGreaterThanOrEqual(1);
    expect((harness.db.tables.commander_tax_events || []).length).toBeGreaterThanOrEqual(1);

    // Item #18: Sub-500ms Cold-Lambda Fast-Path returns fresh: true when floor is pulsed, and fresh: false if broken
    const fastOk = await checkClubJaqk24x7FloorFreshness(harness.client());
    expect(fastOk.fresh).toBe(true);
    expect(fastOk.floor.fastPath).toBe(true);
    expect(fastOk.ensured.user.email).toBe(JAQK_DEMO_EMAIL);

    // Corrupt avatar_url back to relative 404 path -> fast check flags stale so launch self-heals
    demoProfile.avatar_url = '/avatars/table/free_ninja@2x.webp';
    const fastStaleAvatar = await checkClubJaqk24x7FloorFreshness(harness.client());
    expect(fastStaleAvatar.fresh).toBe(false);
    expect(fastStaleAvatar.reason).toBe('demo_profile_avatar_needs_heal');
    demoProfile.avatar_url = JAQK_SAFE_AVATAR_URL;

    // Item #3: Credential, Badge QR, Device Kill-Switch, Passkey, Claim-Code & Room-Shutdown Tamper Locks
    const demoStaffToken = signStaffSession({
      id: ensured.staff.id,
      user_id: DEMO_USER.id,
      venue_id: JAQK_VENUE_ID,
      role: 'manager',
      email: JAQK_DEMO_EMAIL,
      display_name: JAQK_DEMO_DISPLAY_NAME,
      is_demo: true,
    });
    const demoHeaders = {
      'x-staff-session': JSON.stringify(demoStaffToken),
      authorization: 'Bearer demo-token',
    };

    const shutRoomRes = await call(routes.settings, {
      method: 'PUT',
      headers: demoHeaders,
      body: { venue_id: JAQK_VENUE_ID, room_open: false },
    });
    expect(shutRoomRes.statusCode).toBe(403);
    expect(shutRoomRes.body.demo_protected).toBe(true);

    const exitPinRes = await call(routes.settings, {
      method: 'PUT',
      headers: demoHeaders,
      body: { venue_id: JAQK_VENUE_ID, kiosk_exit_pin: '9999' },
    });
    expect(exitPinRes.statusCode).toBe(403);

    const rotateQrRes = await call(routes.staffIndex, {
      method: 'PATCH',
      headers: demoHeaders,
      body: { venue_id: JAQK_VENUE_ID, staff_id: ensured.staff.id, action: 'rotate_qr' },
    });
    expect(rotateQrRes.statusCode).toBe(403);

    const delDealerRes = await call(routes.staffById, {
      method: 'DELETE',
      query: { id: 'dealer-1' },
      headers: demoHeaders,
    });
    expect(delDealerRes.statusCode).toBe(403);

    const claimRes = await call(routes.staffGenerateClaim, {
      method: 'POST',
      headers: demoHeaders,
      body: { venue_id: JAQK_VENUE_ID, staff_id: 'dealer-1' },
    });
    expect(claimRes.statusCode).toBe(403);

    const revokeDevRes = await call(routes.devicesRevoke, {
      method: 'POST',
      headers: demoHeaders,
      body: { venue_id: JAQK_VENUE_ID, action: 'revoke', table_number: 1 },
    });
    expect(revokeDevRes.statusCode).toBe(403);

    const passkeyRes = await call(routes.staffWebauthn, {
      method: 'POST',
      headers: demoHeaders,
      body: { venue_id: JAQK_VENUE_ID, action: 'register' },
    });
    expect(passkeyRes.statusCode).toBe(403);

    // Item #9: Safe Simulated Close-Day Dry-Run (zero DB closes, room_open stays true, 6 cash games stay running)
    const forceDryRes = await call(routes.closeDay, {
      method: 'POST',
      headers: demoHeaders,
      body: { venue_id: JAQK_VENUE_ID, action: 'force_close' },
    });
    expect(forceDryRes.statusCode).toBe(200);
    expect(forceDryRes.body.data.dry_run).toBe(true);
    expect(forceDryRes.body.data.room_open).toBe(true);

    const closeDryRes = await call(routes.closeDay, {
      method: 'POST',
      headers: demoHeaders,
      body: {
        venue_id: JAQK_VENUE_ID,
        starting_bank: 25000,
        counted_cash: 25000,
        shift_notes: 'Sample Close Test',
      },
    });
    expect(closeDryRes.statusCode).toBe(200);
    expect(closeDryRes.body.data.dry_run).toBe(true);
    expect(closeDryRes.body.data.room_open).toBe(true);
    expect(closeDryRes.body.data.period_locked).toBe(false);
    expect((harness.db.tables.commander_day_closes || []).length).toBe(0);
    expect(harness.db.tables.commander_venue_settings.find((s) => s.venue_id === JAQK_VENUE_ID)?.room_open).toBe(true);
    expect(harness.db.tables.commander_games.filter((g) => g.status === 'running').length).toBe(6);

    // Item #7, #8, #11, #12, #13, #15, #17: Client session locks, print bridge silence, CORS, SVG, pickers & z-[180] dock
    const fakeLocal = (() => {
      const m = new Map([
        ['commander_staff', JSON.stringify({ venue_id: 1996, email: 'demo@clubjaqk.com', role: 'manager', is_demo: true })],
        ['commander_demo_mode', 'jaqk'],
        ['commander_kiosk_locked', '1'],
        ['commander_device_credentials_v1', JSON.stringify({ '1996:1': { token: 'stale-revoked' }, '2050:1': { token: 'keep-real' } })],
      ]);
      return {
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => m.set(k, String(v)),
        removeItem: (k) => m.delete(k),
        get length() { return m.size; },
        key: (i) => Array.from(m.keys())[i] || null,
      };
    })();
    clubJaqkDemoProspectMod.releaseDemoKioskAndDeviceLocks(fakeLocal);
    expect(fakeLocal.getItem('commander_kiosk_locked')).toBeNull();
    expect(fakeLocal.getItem('club_page_popup_dismissed')).toBeTruthy();
    expect(JSON.parse(fakeLocal.getItem('commander_device_credentials_v1'))).toEqual({ '2050:1': { token: 'keep-real' } });

    const loginSrc = read('pages/commander/login.js');
    expect(loginSrc).toContain('M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8Z');
    expect(loginSrc).not.toContain('M1 12s4-8 11-8 11 8-4 8-11 8-11-8-11-8Z');
    expect(loginSrc).toContain('Explore Live Sample Room (Club JAQK 24/7)');
    expect(read('pages/auth/sso.js')).toContain('Explore Live Sample Room (Club JAQK 24/7)');
    expect(read('pages/commander/index.js')).toContain('Explore Live Sample Room (Club JAQK 24/7)');

    const dockSrc = read('src/components/commander/demo/ClubJaqkDemoSandboxBar.jsx');
    expect(dockSrc).toContain('z-[180]');
    expect(dockSrc).not.toContain('z-[9990]');
    expect(dockSrc).toContain('jaqk-demo-td-console-link');
    expect(dockSrc).toContain('jaqk-demo-clock-tv-link');
    expect(dockSrc).toContain('.cmd-menu-overlay');
    expect(sandboxBarMod.readSavedCollapsedState('/commander/tournaments/abc/clock-display')).toBe(true);
    expect(sandboxBarMod.readSavedCollapsedState('/commander/td/abc')).toBe(true);

    expect(read('pages/commander/kiosk.js')).toContain('jaqk-sample-card-picker-kiosk-checkin');
    expect(read('pages/commander/kiosk.js')).toContain('jaqk-sample-card-picker-kiosk-pick');
    const tournamentsIndexSrc = read('pages/commander/tournaments/index.js');
    expect(tournamentsIndexSrc).toContain('data-testid="live-tournament-quick-launch"');
    expect(tournamentsIndexSrc).toContain('lists.active?.length > 0');
    expect(tournamentsIndexSrc).not.toContain('lists.in_progress');
    expect(read('src/components/commander/cashier/CashierSecondaryModals.jsx')).toContain('jaqk-sample-card-picker-cashier-search');
    expect(read('src/components/commander/cashier/CashierPlayerLookup.jsx')).toContain('jaqk-sample-card-picker-cashier-lookup');
    expect(read('pages/commander/members.js')).toContain('ClubJaqkAwareScanMemberModal');
    expect(read('pages/commander/members.js')).not.toContain('jaqk-sample-card-picker-members');
    expect(read('pages/commander/time-clock.js')).toContain('jaqk-sample-badge-picker-pin');
    expect(read('src/lib/commander/escposPrinter.js')).toContain('demoSandboxOn');
    expect(read('src/lib/commander/lanPrintClient.js')).toContain('isClubJaqkDemoBrowserSession');
    expect(read('src/components/commander/system/OfflineOutboxAndPrintBridgePanel.jsx')).toContain('isClubJaqkDemoBrowserSession');
  });
});
