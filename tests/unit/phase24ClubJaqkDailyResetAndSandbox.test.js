// @vitest-environment jsdom
/**
 * Phase 24 Lane 1 - Club JAQK (`venue_id = 1996`) Daily `00:00 America/Chicago`
 * Factory-Default Auto-Reset & Interactive Sandbox Regression Suite
 */
import React from 'react';
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, installPinLimiter } from './helpers/w2cHarness';
import { clearCommanderStaffCacheForTests } from '../../src/lib/commander/auth';
import {
  JAQK_VENUE_ID,
  CLUB_JAQK_VENUE_ID,
  JAQK_DEMO_EMAIL,
  JAQK_DEMO_DISPLAY_NAME,
  JAQK_SAFE_AVATAR_URL,
  assertClubJaqkVenueOnly,
  getClubJaqkCentralDateKey,
  computeCanonicalMemberTimeBalanceMinutes,
  readClubJaqkResetMetadata,
  resetClubJaqkToFactoryDefault,
  tidyStaleExcessClubJaqkRecords,
  ensureClubJaqkDemoAccount,
  ensureClubJaqk24x7Floor,
  runClubJaqk24x7FloorHeartbeat,
  checkClubJaqk24x7FloorFreshness,
} from '../../src/lib/commander/clubJaqkDemo24x7';
import {
  JAQK_RESET_EPOCH_STORAGE_KEY,
  JAQK_LIVE_TOURNAMENT_ID_KEY,
  syncClubJaqkBrowserResetEpoch,
} from '../../src/lib/commander/clubJaqkDemoSession';
import {
  TESTED_SETUP_HANDOFF_SESSION_KEY,
  DEFAULT_JAQK_TESTED_STAKES_SUMMARY,
  readTabTestedSetupHandoff,
  saveTabTestedSetupHandoff,
  buildSelfServeTrialRegisterHref,
  resolveTrialFastTrackPrefill,
} from '../../src/lib/commander/clubJaqkDemoProspect';
import {
  JAQK_SIMULATED_TX_DRIVER_LICENSE,
  JAQK_SIMULATED_PRIMARY_CARD,
  canShowClubJaqkScanSimulator,
  buildSimulatedIdScanPayload,
  buildSimulatedMemberQrPayload,
  dispatchSimulatedMemberCardHardwareScan,
} from '../../src/lib/commander/clubJaqkDemoScanSimulator';
import ClubJaqkLiveTvSplitDrawer, {
  resolveLiveTvSplitTabs,
} from '../../src/components/commander/demo/ClubJaqkLiveTvSplitDrawer';

const ROOT = join(__dirname, '..', '..');

const routerPushMock = vi.fn(() => Promise.resolve(true));
const routerReplaceMock = vi.fn(() => Promise.resolve(true));
let mockRouterState = {
  pathname: '/commander/tables',
  asPath: '/commander/tables',
  query: {},
  isReady: true,
  push: routerPushMock,
  replace: routerReplaceMock,
};

vi.mock('next/router', () => ({
  useRouter: () => mockRouterState,
}));

vi.mock('next/dynamic', () => ({
  default: (loader) => {
    let LoadedComponent = null;
    return function DynamicMock(props) {
      const [, forceUpdate] = React.useState(0);
      React.useEffect(() => {
        let active = true;
        if (!LoadedComponent) {
          Promise.resolve(loader()).then((mod) => {
            LoadedComponent = mod?.default || mod;
            if (active) forceUpdate((n) => n + 1);
          });
        }
        return () => {
          active = false;
        };
      }, []);
      return LoadedComponent ? React.createElement(LoadedComponent, props) : null;
    };
  },
}));

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => harness.client(),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => harness.client(),
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
  withApiErrorHandler: (fn) => fn,
  default: (fn) => fn,
}));

vi.mock('../../src/lib/apiRateLimit', async (importOriginal) => ({
  ...(await importOriginal()),
  applyRateLimit: () => true,
  applyDistributedRateLimit: async () => true,
}));

import ClubJaqkDemoSandboxBar, {
  buildCloneRoomLeadPayload,
} from '../../src/components/commander/demo/ClubJaqkDemoSandboxBar';
import MemberIdScannerModal from '../../src/components/commander/members/MemberIdScannerModal';
import ScanMemberModal from '../../src/components/commander/members/ClubJaqkAwareScanMemberModal';

const REAL_OWNER_USER = {
  id: '47965354-0e56-43ef-931c-ddaab82af765',
  email: 'daniel@bekavactrading.com',
  user_metadata: { full_name: 'Dan Bekavac' },
};

const DEMO_USER = {
  id: '6c2b071a-1512-4ee7-b328-23b5b4ba08ff',
  email: JAQK_DEMO_EMAIL,
  user_metadata: { full_name: JAQK_DEMO_DISPLAY_NAME, is_demo_sandbox: true },
};

function seedDemoBrowserStorage() {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.localStorage.setItem('commander_demo_mode', 'jaqk');
  window.localStorage.setItem(
    'commander_staff',
    JSON.stringify({
      id: 'demo-staff-1996',
      user_id: DEMO_USER.id,
      venue_id: 1996,
      role: 'manager',
      email: 'demo@clubjaqk.com',
      display_name: 'Marcus Sterling',
      is_demo: true,
      sig: 'unit-sig',
      session_ts: Date.now(),
    }),
  );
}

function seedPhase24Harness() {
  harness.reset({
    poker_venues: [
      {
        id: JAQK_VENUE_ID,
        name: 'Club JAQK',
        city: 'Chicago',
        state: 'IL',
        country: 'US',
        poker_tables: 20,
        commander_enabled: true,
        commander_tier: 'club',
        is_active: true,
        timezone: 'America/Chicago',
      },
      {
        id: 777,
        name: 'Untouched Real Venue',
        city: 'Austin',
        state: 'TX',
        country: 'US',
        poker_tables: 12,
        commander_enabled: true,
        commander_tier: 'club',
        is_active: true,
        timezone: 'America/Chicago',
      },
    ],
    profiles: [
      { id: REAL_OWNER_USER.id, email: REAL_OWNER_USER.email, full_name: 'Dan Bekavac', role: 'admin' },
      {
        id: DEMO_USER.id,
        email: JAQK_DEMO_EMAIL,
        full_name: JAQK_DEMO_DISPLAY_NAME,
        avatar_url: JAQK_SAFE_AVATAR_URL,
        use_avatar_as_profile_pic: false,
      },
    ],
    commander_venue_settings: [
      {
        venue_id: JAQK_VENUE_ID,
        room_open: true,
        show_player_names_on_display: true,
        desk_customization: {
          last_daily_factory_reset_ct_date: '2027-01-01',
          jaqk_reset_epoch: 4,
        },
      },
      {
        venue_id: 777,
        room_open: true,
        show_player_names_on_display: true,
        desk_customization: { custom_key: 'keep-777' },
      },
    ],
    commander_staff: [
      {
        id: '3e4aad30-66a3-485e-a8b0-674e825084df',
        venue_id: JAQK_VENUE_ID,
        user_id: REAL_OWNER_USER.id,
        email: REAL_OWNER_USER.email,
        display_name: 'Dan Bekavac',
        role: 'owner',
        is_active: true,
      },
      {
        id: '19960000-0000-4000-9000-000000000002',
        venue_id: JAQK_VENUE_ID,
        email: 'cashier@clubjaqk.local',
        display_name: 'Patrick Callahan',
        role: 'cashier',
        is_active: true,
      },
      {
        id: '19960000-0000-4000-9000-000000000003',
        venue_id: JAQK_VENUE_ID,
        email: 'floor@clubjaqk.local',
        display_name: 'Lisa Chen',
        role: 'floor',
        is_active: true,
      },
      {
        id: '19960000-0000-4000-9000-000000000004',
        venue_id: JAQK_VENUE_ID,
        email: 'dealer1@clubjaqk.local',
        display_name: 'Carlos Mendoza',
        role: 'dealer',
        is_active: true,
      },
      {
        id: '19960000-0000-4000-9000-000000000005',
        venue_id: JAQK_VENUE_ID,
        email: 'dealer2@clubjaqk.local',
        display_name: 'Elena Vance',
        role: 'dealer',
        is_active: true,
      },
      {
        id: '19960000-0000-4000-9000-000000000006',
        venue_id: JAQK_VENUE_ID,
        email: 'dealer3@clubjaqk.local',
        display_name: 'Devin Brooks',
        role: 'dealer',
        is_active: true,
      },
      {
        id: 'staff-real-777',
        venue_id: 777,
        email: 'boss@real777.com',
        display_name: 'Real Venue Boss',
        role: 'manager',
        is_active: true,
      },
    ],
    commander_dealers: [
      { id: '19960000-0000-4000-9100-000000000001', venue_id: JAQK_VENUE_ID, name: 'Carlos Mendoza', is_active: true },
      { id: '19960000-0000-4000-9100-000000000002', venue_id: JAQK_VENUE_ID, name: 'Elena Vance', is_active: true },
      { id: '19960000-0000-4000-9100-000000000003', venue_id: JAQK_VENUE_ID, name: 'Devin Brooks', is_active: true },
      { id: 'dealer-real-777', venue_id: 777, name: 'Austin Real Dealer', is_active: true },
    ],
    commander_tables: [
      ...Array.from({ length: 20 }, (_, i) => ({
        id: `19960000-0000-4000-9200-${String(i + 1).padStart(12, '0')}`,
        venue_id: JAQK_VENUE_ID,
        table_number: i + 1,
        table_name: `Table ${i + 1}`,
        max_seats: 9,
        status: 'available',
        mode: 'cash',
      })),
      {
        id: 'tbl-real-777-25',
        venue_id: 777,
        table_number: 25,
        table_name: 'Table 25',
        max_seats: 9,
        status: 'in_use',
        mode: 'cash',
      },
    ],
    commander_members: [
      {
        id: 'mem-real-777',
        venue_id: 777,
        member_number: 'VIP-99999',
        first_name: 'Real',
        last_name: 'Patron',
        membership_status: 'active',
        time_balance_minutes: 15,
      },
    ],
    commander_games: [],
    commander_seats: [],
    commander_table_seats: [],
    commander_table_sessions: [],
    commander_player_sessions: [],
    commander_checkins: [],
    commander_waitlist: [
      {
        id: 'wl-real-777',
        venue_id: 777,
        player_name: 'Real Waitlist Patron',
        player_phone: '+15125551234',
        game_type: 'nlh',
        stakes: '2/5',
        position: 1,
        status: 'waiting',
      },
    ],
    commander_tournaments: [
      {
        id: 'tourney-real-777',
        venue_id: 777,
        name: 'Austin Friday $20K GTD',
        status: 'registration',
        scheduled_start: '2027-01-02T23:00:00.000Z',
      },
    ],
    commander_tournament_entries: [],
    commander_dealer_rotations: [],
    commander_time_clock: [],
    commander_cash_transactions: [],
    commander_promotions: [],
    commander_high_hands: [],
  });

  installPinLimiter(harness.db);
  harness.db.users['demo-token'] = DEMO_USER;
  harness.db.users['owner-token'] = REAL_OWNER_USER;
  harness.db.authAdmin.getUserById = async (uid) => {
    if (uid === DEMO_USER.id) return { data: { user: { ...DEMO_USER } }, error: null };
    if (uid === REAL_OWNER_USER.id) return { data: { user: { ...REAL_OWNER_USER } }, error: null };
    return { data: { user: null }, error: { message: 'Not found' } };
  };
  harness.client().auth.admin.getUserById = harness.db.authAdmin.getUserById;
}

const routes = {};

beforeAll(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://unit.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'unit-anon-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'unit-service-role-key';
  process.env.SUPABASE_JWT_SECRET = 'unit-jwt-secret-32-chars-minimum-1996';
  process.env.COMMANDER_PIN_SECRET = 'unit-pin-secret-32-chars-minimum-1996';
  process.env.CRON_SECRET = 'phase24-cron-secret-1996';

  routes.jaqkStatus = (await import('../../pages/api/demo/jaqk-status')).default;
  routes.jaqkHeartbeat = (await import('../../pages/api/demo/jaqk-heartbeat')).default;
  routes.jaqkLaunch = (await import('../../pages/api/demo/jaqk-launch')).default;
  routes.jaqkOnboardingLead = (await import('../../pages/api/demo/jaqk-onboarding-lead')).default;
  routes.cronLifecycle = (await import('../../pages/api/cron/tournament-lifecycle')).default;
});

let ipSeq = 1;
function nextIpHeaders(extra = {}) {
  ipSeq = (ipSeq % 220) + 1;
  return { 'x-real-ip': `203.0.113.${ipSeq}`, ...extra };
}

beforeEach(() => {
  clearCommanderStaffCacheForTests();
  seedPhase24Harness();
  routerPushMock.mockClear();
  routerReplaceMock.mockClear();
  mockRouterState = {
    pathname: '/commander/tables',
    asPath: '/commander/tables',
    query: {},
    isReady: true,
    push: routerPushMock,
    replace: routerReplaceMock,
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('1. Atomic 00:00 America/Chicago Daily Factory-Default Auto-Reset (venue_id = 1996 ONLY)', () => {
  it('enforces hard venue_id === 1996 invariant and computes Central Time calendar rollover accurately across UTC midnight vs CT midnight', async () => {
    expect(CLUB_JAQK_VENUE_ID).toBe(1996);
    expect(() => assertClubJaqkVenueOnly(777)).toThrow(/CRITICAL_VENUE_GUARD/);
    expect(() => assertClubJaqkVenueOnly(null)).toThrow(/CRITICAL_VENUE_GUARD/);
    await expect(resetClubJaqkToFactoryDefault(harness.client(), { venueId: 777 })).rejects.toThrow(
      /CRITICAL_VENUE_GUARD/,
    );

    // 2027-01-02T05:59:30Z is 2027-01-01 23:59:30 CST (still Jan 1 in Chicago!)
    expect(getClubJaqkCentralDateKey(new Date('2027-01-02T05:59:30.000Z'))).toBe('2027-01-01');
    // 2027-01-02T06:00:05Z is 2027-01-02 00:00:05 CST (rolled over to Jan 2 in Chicago!)
    expect(getClubJaqkCentralDateKey(new Date('2027-01-02T06:00:05.000Z'))).toBe('2027-01-02');
  });

  it('automatically wipes visitor-created extras on 00:00 America/Chicago rollover, resets all 96 canonical members/timers/dealers/tournaments, increments resetEpoch, and leaves real owner & venue 777 100% untouched', async () => {
    await ensureClubJaqkDemoAccount(harness.client());

    // Pollute venue 1996 with visitor-created members, tables, games, waitlist, tournaments, dealers, staff, promotions, and poisoned canonical member JAQK-00001
    harness.db.tables.commander_members.push(
      {
        id: 'jaqk-canon-1',
        venue_id: JAQK_VENUE_ID,
        member_number: 'JAQK-00001',
        first_name: 'EditedName',
        last_name: 'EditedLast',
        membership_status: 'suspended',
        membership_active: false,
        payment_hold: true,
        payment_hold_reason: 'Visitor Hold',
        time_balance_minutes: 0,
        comp_balance: 0,
        qr_code: 'CMD-1996-CORRUPTED',
        notes: 'VIP Notes [REVOKED_QR:CMD-1996-JAQK00001]',
      },
      {
        id: 'visitor-extra-mem-1',
        venue_id: JAQK_VENUE_ID,
        member_number: 'VISITOR-88888',
        first_name: 'Walkin',
        last_name: 'Prospect',
        membership_status: 'active',
      },
    );
    harness.db.tables.commander_staff.push({
      id: 'visitor-extra-staff-1',
      venue_id: JAQK_VENUE_ID,
      email: 'visitor-hire@somewhere.org',
      display_name: 'Visitor Hired Floorman',
      role: 'floor',
      is_active: true,
    });
    harness.db.tables.commander_dealers.push({
      id: 'visitor-extra-dealer-1',
      venue_id: JAQK_VENUE_ID,
      name: 'Visitor Extra Dealer',
      is_active: true,
    });
    harness.db.tables.commander_tables.push({
      id: 'visitor-extra-tbl-28',
      venue_id: JAQK_VENUE_ID,
      table_number: 28,
      table_name: 'Visitor Table 28',
      max_seats: 9,
      status: 'available',
      mode: 'cash',
    });
    harness.db.tables.commander_waitlist.push({
      id: 'visitor-extra-wl-1',
      venue_id: JAQK_VENUE_ID,
      player_name: 'Visitor Waitlist Walkin',
      player_phone: '+15559009876',
      game_type: 'nlh',
      stakes: '1/2',
      position: 20,
      status: 'waiting',
    });
    harness.db.tables.commander_tournaments.push({
      id: 'visitor-extra-tourney-1',
      venue_id: JAQK_VENUE_ID,
      name: 'Visitor Custom Midnight Turbo',
      status: 'registration',
      scheduled_start: '2027-01-02T08:00:00.000Z',
    });
    harness.db.tables.commander_promotions.push({
      id: 'visitor-extra-promo-1',
      venue_id: JAQK_VENUE_ID,
      name: 'Visitor Custom Splash Promo',
      promotion_type: 'splash_pot',
      status: 'active',
      is_active: true,
    });

    // At 00:01 AM America/Chicago on 2027-01-02 (`2027-01-02T06:01:00.000Z`), freshness gate flags daily_factory_reset_due
    const midnightCtPlus1m = new Date('2027-01-02T06:01:00.000Z');
    const preFresh = await checkClubJaqk24x7FloorFreshness(harness.client(), {
      nowMs: midnightCtPlus1m.getTime(),
    });
    expect(preFresh).toEqual({ fresh: false, reason: 'daily_factory_reset_due' });

    // First heartbeat after 00:00 CT triggers full atomic factory reset!
    const hb = await ensureClubJaqk24x7Floor(harness.client(), { now: midnightCtPlus1m });
    expect(hb.ok).toBe(true);
    expect(hb.dailyFactoryResetPerformed).toBe(true);
    expect(hb.lastDailyResetCtDate).toBe('2027-01-02');
    expect(hb.resetEpoch).toBe(5);
    expect(hb.resetEpochToken).toBe('2027-01-02:5');
    expect(hb.runningCashGamesCount).toBe(6);
    expect(hb.seatedCashPlayersCount).toBe(48);
    expect(hb.runningTournamentsCount).toBe(2);
    expect(hb.seatedTournamentPlayersCount).toBe(38);

    // Table 1 keeps Seat 9 open (8 of 9 seats) for Must-Move Ready Move
    const t1Seats = harness.db.tables.commander_table_seats.filter(
      (s) => s.venue_id === JAQK_VENUE_ID && s.table_number === 1 && s.status === 'occupied',
    );
    expect(t1Seats).toHaveLength(8);

    // Visitor extras on venue 1996 are completely wiped, and all 96 canonical members restored
    const jaqkMembers = harness.db.tables.commander_members.filter((m) => m.venue_id === JAQK_VENUE_ID);
    expect(jaqkMembers).toHaveLength(96);
    expect(jaqkMembers.some((m) => m.member_number === 'VISITOR-88888')).toBe(false);

    const canon1 = jaqkMembers.find((m) => m.member_number === 'JAQK-00001');
    expect(canon1).toMatchObject({
      first_name: 'Marcus',
      last_name: 'Chen',
      membership_status: 'active',
      membership_active: true,
      payment_hold: false,
      payment_hold_reason: null,
      qr_code: 'CMD-1996-JAQK00001',
      notes: 'VIP Notes',
      time_balance_minutes: computeCanonicalMemberTimeBalanceMinutes(0),
    });
    expect(canon1.time_balance_minutes).toBeGreaterThanOrEqual(90);
    expect(canon1.time_balance_minutes).toBeLessThanOrEqual(420);
    expect(canon1.comp_balance).toBeGreaterThan(0);

    expect(harness.db.tables.commander_tables.some((t) => t.id === 'visitor-extra-tbl-28')).toBe(false);
    expect(harness.db.tables.commander_waitlist.some((w) => w.id === 'visitor-extra-wl-1')).toBe(false);
    expect(harness.db.tables.commander_tournaments.some((t) => t.id === 'visitor-extra-tourney-1')).toBe(false);
    expect(harness.db.tables.commander_dealers.some((d) => d.id === 'visitor-extra-dealer-1')).toBe(false);
    expect(harness.db.tables.commander_promotions.some((p) => p.id === 'visitor-extra-promo-1')).toBe(false);
    expect(harness.db.tables.commander_staff.some((s) => s.id === 'visitor-extra-staff-1')).toBe(false);

    // Real owner Dan (`3e4aad30-...` / `daniel@bekavactrading.com`) & demo manager (`6c2b071a-...`) preserved!
    expect(
      harness.db.tables.commander_staff.some(
        (s) => s.venue_id === JAQK_VENUE_ID && s.email === 'daniel@bekavactrading.com',
      ),
    ).toBe(true);
    expect(
      harness.db.tables.commander_staff.some(
        (s) => s.venue_id === JAQK_VENUE_ID && s.email === 'demo@clubjaqk.com',
      ),
    ).toBe(true);

    // Active dealer rotations & fresh time clock shifts running for todayCt
    const openRotations = harness.db.tables.commander_dealer_rotations.filter(
      (r) => r.venue_id === JAQK_VENUE_ID && r.ended_at === null,
    );
    expect(openRotations.length).toBeGreaterThanOrEqual(10);
    expect(openRotations.every((r) => r.rotation_date === '2027-01-02')).toBe(true);

    const openShifts = harness.db.tables.commander_time_clock.filter(
      (c) => c.venue_id === JAQK_VENUE_ID && c.clock_out == null,
    );
    expect(openShifts.length).toBeGreaterThanOrEqual(4);

    // Non-1996 real venue 777 is 100% untouched!
    expect(harness.db.tables.commander_members.some((m) => m.id === 'mem-real-777')).toBe(true);
    expect(harness.db.tables.commander_tables.some((t) => t.id === 'tbl-real-777-25')).toBe(true);
    expect(harness.db.tables.commander_waitlist.some((w) => w.id === 'wl-real-777')).toBe(true);
    expect(harness.db.tables.commander_tournaments.some((t) => t.id === 'tourney-real-777')).toBe(true);
    expect(harness.db.tables.commander_dealers.some((d) => d.id === 'dealer-real-777')).toBe(true);
    expect(harness.db.tables.commander_staff.some((s) => s.id === 'staff-real-777')).toBe(true);

    // Subsequent same-day heartbeat does NOT re-trigger factory reset or bump resetEpoch
    const sameDayLater = new Date('2027-01-02T06:20:00.000Z');
    const hbSameDay = await runClubJaqk24x7FloorHeartbeat(harness.client(), { now: sameDayLater });
    expect(hbSameDay.dailyFactoryResetPerformed).toBe(false);
    expect(hbSameDay.resetEpoch).toBe(5);
  });
});

describe('2. Daytime Sandbox Playability & 4-Hour Mid-Day Stale-Excess Auto-Tidy', () => {
  it('preserves < 4h daytime visitor creations while pruning > 4h non-canonical rows ONLY when high-water thresholds are exceeded', async () => {
    const dayNow = new Date('2027-01-02T18:00:00.000Z');
    const nowMs = dayNow.getTime();
    await ensureClubJaqkDemoAccount(harness.client());
    await resetClubJaqkToFactoryDefault(harness.client(), { now: dayNow });

    // Add 30 extra members (total 96 + 30 = 126 > 120): 20 stale (5h old) + 10 fresh (45m old)
    const fiveHoursAgoIso = new Date(nowMs - 5 * 3600 * 1000).toISOString();
    const fortyFiveMinsAgoIso = new Date(nowMs - 45 * 60 * 1000).toISOString();
    for (let i = 0; i < 30; i += 1) {
      harness.db.tables.commander_members.push({
        id: `midday-extra-mem-${i}`,
        venue_id: JAQK_VENUE_ID,
        member_number: `WALKIN-${1000 + i}`,
        first_name: 'Jordan',
        last_name: `Visitor${i}`,
        membership_status: 'active',
        created_at: i < 20 ? fiveHoursAgoIso : fortyFiveMinsAgoIso,
      });
    }

    // Add 20 extra waitlist rows (16 + 20 = 36 > 30): 12 stale (5h old) + 8 fresh (30m old)
    for (let i = 0; i < 20; i += 1) {
      harness.db.tables.commander_waitlist.push({
        id: `midday-extra-wl-${i}`,
        venue_id: JAQK_VENUE_ID,
        player_name: `Daytime Guest ${i}`,
        player_phone: `+15559008${String(100 + i)}`,
        game_type: 'nlh',
        stakes: '1/2',
        position: 20 + i,
        status: 'waiting',
        created_at: i < 12 ? fiveHoursAgoIso : fortyFiveMinsAgoIso,
      });
    }

    // Add 6 extra tournaments (4 + 6 = 10 > 8): 4 stale (5h old) + 2 fresh (20m old)
    for (let i = 0; i < 6; i += 1) {
      harness.db.tables.commander_tournaments.push({
        id: `midday-extra-trn-${i}`,
        venue_id: JAQK_VENUE_ID,
        name: `Afternoon Custom Bounty ${i}`,
        status: 'scheduled',
        scheduled_start: new Date(nowMs + 2 * 3600 * 1000).toISOString(),
        created_at: i < 4 ? fiveHoursAgoIso : fortyFiveMinsAgoIso,
      });
    }

    const tidyHb = await ensureClubJaqk24x7Floor(harness.client(), {
      now: new Date(nowMs + 5 * 60 * 1000),
    });
    expect(tidyHb.dailyFactoryResetPerformed).toBe(false);
    expect(tidyHb.midDayTidy).toEqual({
      tidiedMembers: 20,
      tidiedWaitlist: 12,
      tidiedTournaments: 4,
    });

    // All 10 fresh (< 4h) visitor members, 8 fresh waitlist entries, and 2 fresh tournaments remain alive!
    const survivingMembers = harness.db.tables.commander_members.filter((m) => m.venue_id === JAQK_VENUE_ID);
    expect(survivingMembers).toHaveLength(96 + 10);
    expect(survivingMembers.some((m) => m.id === 'midday-extra-mem-25')).toBe(true);
    expect(survivingMembers.some((m) => m.id === 'midday-extra-mem-0')).toBe(false);
    expect(
      harness.db.tables.commander_tournaments.some((t) => t.id === 'midday-extra-trn-5'),
    ).toBe(true);
    expect(
      harness.db.tables.commander_tournaments.some((t) => t.id === 'midday-extra-trn-0'),
    ).toBe(false);
  });
});

describe('3. Overnight Open-Tab resetEpoch Browser Cache Sync & API Telemetry Exposure', () => {
  it('exposes resetEpoch & lastDailyResetCtDate on /api/demo/jaqk-status and /api/demo/jaqk-heartbeat and syncs stale browser tournament caches on rollover', async () => {
    await ensureClubJaqkDemoAccount(harness.client());
    await resetClubJaqkToFactoryDefault(harness.client(), {
      now: new Date('2027-01-02T12:00:00.000Z'),
    });

    const statusRes = await call(routes.jaqkStatus, {
      method: 'GET',
      headers: nextIpHeaders(),
    });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.body.resetEpoch).toBe('2027-01-02:5');
    expect(statusRes.body.lastDailyResetCtDate).toBe('2027-01-02');
    expect(statusRes.body.floor.resetEpoch).toBe(5);

    // Seed yesterday's stale open-tab state in browser storage
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.localStorage.setItem(JAQK_RESET_EPOCH_STORAGE_KEY, '2027-01-01:4');
    window.sessionStorage.setItem(JAQK_RESET_EPOCH_STORAGE_KEY, '2027-01-01:4');
    window.sessionStorage.setItem(JAQK_LIVE_TOURNAMENT_ID_KEY, 'yesterday-tourney-old');
    window.sessionStorage.setItem('jaqk_draft_tournament_id', 'draft-old-99');
    window.localStorage.setItem('commander_td_draft:old', '{"stale":true}');

    const syncOutcome = syncClubJaqkBrowserResetEpoch({
      resetEpoch: statusRes.body.resetEpoch,
      lastDailyResetCtDate: statusRes.body.lastDailyResetCtDate,
      liveTournamentId: statusRes.body.floor.liveTournament.id,
    });
    expect(syncOutcome).toMatchObject({
      changed: true,
      previousEpoch: '2027-01-01:4',
      resetEpoch: '2027-01-02:5',
      liveTournamentId: String(statusRes.body.floor.liveTournament.id),
    });
    expect(window.sessionStorage.getItem(JAQK_LIVE_TOURNAMENT_ID_KEY)).toBe(
      String(statusRes.body.floor.liveTournament.id),
    );
    expect(window.localStorage.getItem(JAQK_RESET_EPOCH_STORAGE_KEY)).toBe('2027-01-02:5');
    expect(window.sessionStorage.getItem('jaqk_draft_tournament_id')).toBeNull();
    expect(window.localStorage.getItem('commander_td_draft:old')).toBeNull();

    // Clicking "Reset Sample Floor" (`resetFloor: true`) increments resetEpoch to 6!
    const hbRes = await call(routes.jaqkHeartbeat, {
      method: 'POST',
      headers: nextIpHeaders({ authorization: `Bearer ${process.env.CRON_SECRET}` }),
      body: { resetFloor: true },
    });
    expect(hbRes.statusCode).toBe(200);
    expect(hbRes.body.fullFactoryReset).toBe(true);
    expect(hbRes.body.floor.resetEpoch).toBe(6);

    const metaAfter = await readClubJaqkResetMetadata(harness.client(), {
      now: new Date('2027-01-02T12:05:00.000Z'),
    });
    expect(metaAfter.resetEpoch).toBe(6);
  });
});

describe('4. 1-Click Simulate ID / QR Scan in Demo Scanner Modals (demo@clubjaqk.com ONLY)', () => {
  it('returns realistic verified TX driver license & JAQK-00001 QR payloads and strictly hides simulator on real venues and real owner sessions', async () => {
    // 1. Real venue -> strictly false
    window.localStorage.clear();
    window.localStorage.setItem(
      'commander_staff',
      JSON.stringify({ id: 'real-1', venue_id: 777, role: 'manager', email: 'gm@realclub.com' }),
    );
    expect(canShowClubJaqkScanSimulator()).toBe(false);

    // 2. Real Club JAQK owner Dan -> strictly false even if commander_demo_mode is set!
    window.localStorage.setItem('commander_demo_mode', 'jaqk');
    window.localStorage.setItem(
      'commander_staff',
      JSON.stringify({
        id: 'owner-dan',
        venue_id: 1996,
        role: 'owner',
        email: 'daniel@bekavactrading.com',
      }),
    );
    expect(canShowClubJaqkScanSimulator()).toBe(false);

    const realModalRender = render(
      React.createElement(MemberIdScannerModal, {
        isOpen: true,
        onClose: () => {},
        onSave: async () => ({ ok: true }),
      }),
    );
    expect(screen.queryByTestId('jaqk-simulate-id-scan-btn')).toBeNull();
    realModalRender.unmount();

    // 3. Active demo@clubjaqk.com session -> renders 1-click button & populates exact TX DL fields
    seedDemoBrowserStorage();
    expect(canShowClubJaqkScanSimulator()).toBe(true);
    expect(buildSimulatedIdScanPayload()).toEqual(JAQK_SIMULATED_TX_DRIVER_LICENSE);
    expect(JAQK_SIMULATED_TX_DRIVER_LICENSE).toMatchObject({
      first_name: 'Jordan',
      last_name: 'Callahan',
      dob: '1989-06-14',
      date_of_birth: '1989-06-14',
      state: 'TX',
      id_state: 'TX',
      id_type: 'drivers_license',
      id_number: 'TX48291037',
      expiration_date: '2030-06-14',
      id_expiry: '2030-06-14',
      address: '412 Congress Ave, Austin, TX 78701',
    });
    expect(buildSimulatedMemberQrPayload()).toMatchObject({
      code: 'CMD-1996-JAQK00001',
      member_number: 'JAQK-00001',
    });

    const savedPatches = [];
    const demoIdModal = render(
      React.createElement(MemberIdScannerModal, {
        isOpen: true,
        onClose: () => {},
        onSave: async (patch) => {
          savedPatches.push(patch);
          return { ok: true };
        },
      }),
    );
    const simIdBtn = screen.getByTestId('jaqk-simulate-id-scan-btn');
    fireEvent.click(simIdBtn);
    expect(screen.getByTestId('member-id-number').value).toBe('TX48291037');
    expect(screen.getByTestId('member-id-state').value).toBe('TX');
    expect(screen.getByTestId('member-id-dob').value).toBe('1989-06-14');
    expect(screen.getByTestId('member-id-expiry').value).toBe('2030-06-14');
    fireEvent.click(screen.getByTestId('member-id-scanner-save'));
    await waitFor(() => {
      expect(savedPatches).toHaveLength(1);
    });
    expect(savedPatches[0]).toMatchObject({
      id_type: 'drivers_license',
      id_number: 'TX48291037',
      id_state: 'TX',
      id_expiry: '2030-06-14',
      date_of_birth: '1989-06-14',
    });
    demoIdModal.unmount();

    // 4. ScanMemberModal wrapper renders 1-click JAQK-00001 button ONLY in demo session & dispatches hardware scan
    const hardwareEvents = [];
    const onHw = (ev) => hardwareEvents.push(ev.detail);
    window.addEventListener('commander-hardware-scan', onHw);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            member: {
              id: 'jaqk-m-01',
              member_number: JAQK_SIMULATED_PRIMARY_CARD.member_number,
              first_name: 'Marcus',
              last_name: 'Chen',
              membership_tier: 'vip',
              membership_status: 'active',
            },
          },
        }),
      })),
    );
    const foundMembers = [];
    render(
      React.createElement(ScanMemberModal, {
        isOpen: true,
        venueId: 1996,
        onClose: () => {},
        onMemberFound: (m) => foundMembers.push(m),
      }),
    );
    const qrBtn = screen.getByTestId('jaqk-simulate-member-qr-btn');
    fireEvent.click(qrBtn);
    expect(hardwareEvents[0]).toEqual({
      kind: 'member_card',
      code: 'CMD-1996-JAQK00001',
      raw: 'CMD-1996-JAQK00001',
    });
    await waitFor(() => {
      expect(foundMembers).toHaveLength(1);
    });
    expect(foundMembers[0].member_number).toBe('JAQK-00001');
    window.removeEventListener('commander-hardware-scan', onHw);
    expect(dispatchSimulatedMemberCardHardwareScan(null)).toBe(false);
  });
});

describe('5. Dynamically Lazy-Loaded Split-Screen Live Lobby TV Drawer & Popover Mutual Exclusion', () => {
  it('lazy-loads ClubJaqkLiveTvSplitDrawer via next/dynamic({ ssr: false }), renders all 3 live tabs + Refresh Preview, and enforces popover mutual exclusion', async () => {
    const barSrc = readFileSync(
      join(ROOT, 'src/components/commander/demo/ClubJaqkDemoSandboxBar.jsx'),
      'utf8',
    );
    expect(barSrc).toContain("dynamic(\n  () => import('./ClubJaqkLiveTvSplitDrawer'),\n  { ssr: false },");

    const tabsWithId = resolveLiveTvSplitTabs('live-tourney-99');
    expect(tabsWithId.map((t) => ({ id: t.id, label: t.label, href: t.href }))).toEqual([
      { id: 'waitlist', label: '4K Waitlist TV', href: '/commander/displays/waitlist?venue_id=1996' },
      { id: 'clock', label: '4K Tournament Clock', href: '/commander/tournaments/live-tourney-99/clock-display' },
      { id: 'tablet', label: 'Table 1 iPad', href: '/commander/tablet/1' },
    ]);
    expect(resolveLiveTvSplitTabs('')[1].href).toBe('/commander/displays/live-clock?venue_id=1996');

    seedDemoBrowserStorage();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          resetEpoch: '2027-01-02:5',
          lastDailyResetCtDate: '2027-01-02',
          floor: { liveTournament: { id: 'tourney-split-1996' } },
        }),
      })),
    );

    render(React.createElement(ClubJaqkDemoSandboxBar));

    // Verify "Resets Daily 12 AM CT" indicator is present in sandbox bar
    expect(await screen.findByTestId('jaqk-daily-reset-indicator')).toBeTruthy();
    expect(screen.getByTestId('jaqk-daily-reset-indicator').textContent).toBe('Resets Daily 12 AM CT');

    // Open GM Tour first, then click Live TV Split -> GM Tour closes automatically
    fireEvent.click(screen.getByTestId('jaqk-gm-tour-toggle'));
    expect(screen.getByTestId('jaqk-gm-tour-popover')).toBeTruthy();

    fireEvent.click(screen.getByTestId('jaqk-live-tv-split-toggle'));
    expect(screen.queryByTestId('jaqk-gm-tour-popover')).toBeNull();

    const drawer = await screen.findByTestId('jaqk-live-tv-split-drawer');
    expect(drawer.getAttribute('role')).toBeNull();
    expect(drawer.getAttribute('aria-modal')).toBeNull();

    const iframe0 = screen.getByTestId('jaqk-live-tv-split-iframe');
    expect(iframe0.getAttribute('src')).toContain('/commander/displays/waitlist?venue_id=1996&_split_preview=0');

    // Switch to 4K Tournament Clock tab & click Refresh Preview
    fireEvent.click(screen.getByTestId('jaqk-live-tv-tab-clock'));
    await waitFor(() => {
      expect(screen.getByTestId('jaqk-live-tv-split-iframe').getAttribute('src')).toContain(
        '/commander/tournaments/tourney-split-1996/clock-display?_split_preview=0',
      );
    });
    fireEvent.click(screen.getByTestId('jaqk-live-tv-split-refresh'));
    expect(screen.getByTestId('jaqk-live-tv-split-iframe').getAttribute('src')).toContain('_split_preview=1');

    // Switch to Table 1 iPad tab
    fireEvent.click(screen.getByTestId('jaqk-live-tv-tab-tablet'));
    expect(screen.getByTestId('jaqk-live-tv-split-iframe').getAttribute('src')).toContain('/commander/tablet/1?_split_preview=1');

    // Opening Owner Proposal closes Live TV Split drawer (mutual exclusion)
    fireEvent.click(screen.getByTestId('jaqk-open-owner-proposal-btn'));
    expect(screen.queryByTestId('jaqk-live-tv-split-drawer')).toBeNull();
    expect(screen.getByTestId('jaqk-owner-proposal-popover')).toBeTruthy();
  });
});

describe('6. Carry Over Tested Setup Trial Handoff + /commander/register Prefill & Demo Isolation', () => {
  it('captures tested stakes in sessionStorage, forwards carry_setup=1 & stakes through trial URLs and onboarding leads, and keeps demo@clubjaqk.com strictly isolated on /commander/register', async () => {
    window.sessionStorage.clear();
    expect(readTabTestedSetupHandoff()).toBeNull();

    saveTabTestedSetupHandoff({
      stakes: '$1/$3 NLH + $5/$10 PLO + Nightly $10K Deepstack',
      tables: 16,
    });
    expect(window.sessionStorage.getItem(TESTED_SETUP_HANDOFF_SESSION_KEY)).toBeTruthy();
    expect(readTabTestedSetupHandoff()).toEqual({
      stakes: '$1/$3 NLH + $5/$10 PLO + Nightly $10K Deepstack',
      tables: 16,
    });

    const carryHref = buildSelfServeTrialRegisterHref({
      organizationName: 'Texas Card House Dallas',
      city: 'Dallas',
      state: 'TX',
      pokerTables: 16,
      vertical: 'poker_clubs',
      carrySetup: true,
    });
    expect(carryHref).toContain('/commander/register?tier=club');
    expect(carryHref).toContain('org=Texas+Card+House+Dallas');
    expect(carryHref).toContain('city=Dallas');
    expect(carryHref).toContain('state=TX');
    expect(carryHref).toContain('tables=16');
    expect(carryHref).toContain('carry_setup=1');
    expect(carryHref).toContain('Nightly+%2410K+Deepstack');

    const cloneBuilt = buildCloneRoomLeadPayload({
      venueName: 'Texas Card House Dallas',
      contact: 'gm@tchdallas.com',
      rolePersona: 'gm',
      carrySetup: true,
      prospectCtx: { city: 'Dallas', state: 'TX', pokerTables: 16 },
    });
    expect(cloneBuilt.ok).toBe(true);
    expect(cloneBuilt.payload).toMatchObject({
      venue_name: 'Texas Card House Dallas',
      city: 'Dallas',
      state: 'TX',
      table_count: '16',
      carry_setup: true,
      stakes: '$1/$3 NLH + $5/$10 PLO + Nightly $10K Deepstack',
    });

    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ ok: true }) }));
    const leadRes = await call(routes.jaqkOnboardingLead, {
      method: 'POST',
      headers: nextIpHeaders(),
      body: cloneBuilt.payload,
    });
    expect(leadRes.statusCode).toBe(200);
    expect(leadRes.body.register_href).toContain('carry_setup=1');
    expect(leadRes.body.register_href).toContain('org=Texas+Card+House+Dallas');
    expect(leadRes.body.register_href).toContain('stakes=');

    const parsedPrefill = resolveTrialFastTrackPrefill(leadRes.body.register_href);
    expect(parsedPrefill).toMatchObject({
      name: 'Texas Card House Dallas',
      city: 'Dallas',
      state: 'TX',
      tables: '16',
      carrySetup: true,
      stakes: '$1/$3 NLH + $5/$10 PLO + Nightly $10K Deepstack',
    });

    // Fallback default stakes when carry_setup=1 has no custom sessionStorage override
    window.sessionStorage.clear();
    const defaultCarryPrefill = resolveTrialFastTrackPrefill('?carry_setup=1&org=Metro+Poker&city=Austin&state=TX&tables=10');
    expect(defaultCarryPrefill.carrySetup).toBe(true);
    expect(defaultCarryPrefill.stakes).toBe(DEFAULT_JAQK_TESTED_STAKES_SUMMARY);

    // Source contracts on pages/commander/register.js: pre-load checkbox + Phase 23 demo@clubjaqk.com hijack isolation
    const registerSrc = readFileSync(join(ROOT, 'pages/commander/register.js'), 'utf8');
    expect(registerSrc).toContain('Pre-Load My Room With Tested Cash Stakes &amp; Tournament Blind Templates');
    expect(registerSrc).toContain('data-testid="register-carry-setup-checkbox"');
    expect(registerSrc).toContain('testedSetupHandoff');
    expect(registerSrc).toContain("String(user?.email || '').trim().toLowerCase() === 'demo@clubjaqk.com'");
    expect(registerSrc).toContain('if (!user || !accessToken || isDemoSandboxUser)');
  });
});
