// @vitest-environment jsdom
/**
 * Phase 25 Lane 1 - Club JAQK (`venue_id = 1996`) Forensic Hardening Regression Suite
 *
 * Covers all 16 verified forensic defects across 7 authoritative remediation groups:
 *   1. Shared `cleanupClubJaqkMemberDependencies`, full non-canonical waitlist wipe, & `forceReset` completed tournament finalizer
 *   2. Strict topological FK delete ordering across `resetClubJaqkToFactoryDefault` & `tidyStaleExcessClubJaqkRecords`
 *   3. Zero `42501`/`P0403` on `commander_ctr_filings` & `commander_cashier_drawers`, `23503` fallback on `commander_cash_transactions`, & 4K Waitlist TV `commander_game_types` deduplication
 *   4. Missing `last_daily_factory_reset_ct_date` trigger, `/api/settings` metadata preservation, & `_warmLaunchSnapshot` stale-epoch invalidation
 *   5. Visible `jaqk-daily-reset-pill` (`md:inline-flex`), nested split-preview iframe suppression, & `/commander/tablet/` auto-collapse
 *   6. AAMVA address keys, `AddMemberModal` Step-1 1-click TX Driver License scan (`step1Ready` unlocked), remaining scanner triggers, & duplicate members picker removal
 *   7. `/commander/register` Step-1 Handoff Banner + `tier=club` default + `validateStep(2)` guard, non-fabricated `jaqk-onboarding-lead`, custom `stakesSummary` + 2 baseline `commander_tournament_templates` in `create-subscription`, & `/commander/onboarding` handoff preservation
 */
import React from 'react';
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, installPinLimiter } from './helpers/w2cHarness';
import { clearCommanderStaffCacheForTests, signStaffSession } from '../../src/lib/commander/auth';
import {
  JAQK_VENUE_ID,
  CLUB_JAQK_VENUE_ID,
  JAQK_DEMO_EMAIL,
  JAQK_DEMO_DISPLAY_NAME,
  JAQK_SAFE_AVATAR_URL,
  JAQK_CANONICAL_GAME_TYPES,
  JAQK_CANONICAL_DESK_GAME_TYPES,
  assertClubJaqkOnlyVenueId,
  cleanupClubJaqkMemberDependencies,
  syncClubJaqkCanonicalGameTypes,
  readClubJaqkResetMetadata,
  resetClubJaqkToFactoryDefault,
  tidyStaleExcessClubJaqkRecords,
  purgeSyntheticClubJaqkRecords,
  ensureClubJaqkEnterpriseModules,
  ensureClubJaqkDemoAccount,
  ensureClubJaqk24x7Floor,
  checkClubJaqk24x7FloorFreshness,
} from '../../src/lib/commander/clubJaqkDemo24x7';
import { boardGameColumns } from '../../src/lib/commander/roomGameNames';
import {
  JAQK_SIMULATED_TX_DRIVER_LICENSE,
  JAQK_SIMULATED_PRIMARY_CARD,
  JAQK_SIMULATED_ID_FRONT_SVG_URI,
  JAQK_SIMULATED_ID_BACK_SVG_URI,
  canShowClubJaqkScanSimulator,
  buildSimulatedIdImagesPayload,
  buildSimulatedAamvaBarcodeString,
  dispatchSimulatedHardwareCardScan,
} from '../../src/lib/commander/clubJaqkDemoScanSimulator';
import ClubJaqkDemoSandboxBar, {
  evaluateDemoBarVisibility,
  readSavedCollapsedState,
} from '../../src/components/commander/demo/ClubJaqkDemoSandboxBar';
import AddMemberModal from '../../src/components/commander/members/AddMemberModal';
import BbjTableShareScanner from '../../src/components/commander/promotions/BbjTableShareScanner';
import FreerollPodiumScanner from '../../src/components/commander/FreerollPodiumScanner';
import WaitlistQrActionBar from '../../src/components/commander/waitlist/WaitlistQrActionBar';
import { KioskIdQuickFillDrawer } from '../../src/components/commander/kiosk/KioskSecondaryOverlays';
import {
  parseTestedStakesSummaryToGameTypes,
  buildBaselineTestedTournamentTemplates,
} from '../../pages/api/create-subscription';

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
  default: {
    events: {
      on: vi.fn(),
      off: vi.fn(),
      emit: vi.fn(),
    },
  },
  useRouter: () => mockRouterState,
}));

vi.mock('next/dynamic', () => ({
  default: () => function DynamicStub() {
    return null;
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
      id: '19960000-0000-4000-9000-000000000001',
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

function seedPhase25Harness() {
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
        name: 'Real Venue 777',
        city: 'Dallas',
        state: 'TX',
        country: 'US',
        poker_tables: 10,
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
          gameTypes: ['NLH 1/3'],
          last_daily_factory_reset_ct_date: '2027-01-01',
          jaqk_reset_epoch: 3,
        },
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
    ],
    commander_dealers: [
      { id: '19960000-0000-4000-9100-000000000001', venue_id: JAQK_VENUE_ID, name: 'Carlos Mendoza', is_active: true },
      { id: '19960000-0000-4000-9100-000000000002', venue_id: JAQK_VENUE_ID, name: 'Elena Vance', is_active: true },
      { id: '19960000-0000-4000-9100-000000000003', venue_id: JAQK_VENUE_ID, name: 'Devin Brooks', is_active: true },
    ],
    commander_tables: Array.from({ length: 20 }, (_, i) => ({
      id: `19960000-0000-4000-9200-${String(i + 1).padStart(12, '0')}`,
      venue_id: JAQK_VENUE_ID,
      table_number: i + 1,
      table_name: `Table ${i + 1}`,
      max_seats: 9,
      status: 'available',
      mode: 'cash',
    })),
    commander_members: [],
    commander_games: [],
    commander_seats: [],
    commander_table_seats: [],
    commander_table_sessions: [],
    commander_time_purchases: [],
    commander_player_sessions: [],
    commander_checkins: [],
    commander_member_comp_log: [],
    commander_player_reputation: [],
    commander_freerolls: [{ id: 'fr-1996', venue_id: JAQK_VENUE_ID, name: 'Club JAQK $10,000 GTD Grinder Appreciation Freeroll' }],
    commander_freeroll_qualifications: [],
    commander_freeroll_attendance: [],
    commander_leagues: [{ id: 'lg-1996', venue_id: JAQK_VENUE_ID, name: 'Club JAQK Championship Points Series' }],
    commander_league_standings: [],
    commander_waitlist: [],
    commander_tournaments: [],
    commander_tournament_entries: [],
    commander_dealer_rotations: [],
    commander_time_clock: [],
    commander_cash_transactions: [],
    commander_cashier_drawers: [],
    commander_ctr_filings: [],
    commander_promotions: [],
    commander_promotion_awards: [],
    commander_high_hands: [],
    commander_service_requests: [],
    commander_incidents: [],
    commander_floor_calls: [],
    commander_hand_history: [],
    commander_comp_transactions: [],
    commander_comp_redemptions: [],
    commander_comp_balances: [],
    commander_game_types: [],
    commander_table_displays: [],
  });

  installPinLimiter(harness.db);
  harness.db.rpcHandlers.fn_commander_desk_patch = (args) => {
    const row = harness.db.tables.commander_venue_settings.find(
      (r) => Number(r.venue_id) === Number(args.p_venue_id),
    );
    if (!row) return { data: null, error: { message: 'missing venue settings' } };
    const desk = row.desk_customization ? { ...row.desk_customization } : {};
    const path = Array.isArray(args.p_path) ? args.p_path : [];
    if (path.length === 1) {
      desk[path[0]] = args.p_value;
    } else if (path.length === 2) {
      desk[path[0]] = { ...(desk[path[0]] || {}), [path[1]]: args.p_value };
    }
    row.desk_customization = desk;
    row.updated_at = new Date().toISOString();
    return {
      data: { ok: true, updated_at: row.updated_at },
      error: null,
    };
  };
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
  process.env.CRON_SECRET = 'phase25-cron-secret-1996';

  routes.settings = (await import('../../pages/api/settings')).default;
  routes.jaqkLaunchMod = await import('../../pages/api/demo/jaqk-launch');
  routes.jaqkLaunch = routes.jaqkLaunchMod.default;
  routes.jaqkHeartbeat = (await import('../../pages/api/demo/jaqk-heartbeat')).default;
  routes.jaqkOnboardingLead = (await import('../../pages/api/demo/jaqk-onboarding-lead')).default;
  routes.onboardingRequest = (await import('../../pages/api/onboarding/request')).default;
  routes.createSubscription = (await import('../../pages/api/create-subscription')).default;
});

let ipSeq = 1;
function nextIpHeaders(extra = {}) {
  ipSeq = (ipSeq % 220) + 1;
  return { 'x-real-ip': `198.51.100.${ipSeq}`, ...extra };
}

beforeEach(() => {
  clearCommanderStaffCacheForTests();
  seedPhase25Harness();
  routes.jaqkLaunchMod?.invalidateJaqkLaunchWarmCache?.();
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

describe('1. Shared cleanupClubJaqkMemberDependencies, Full Waitlist Wipe & forceReset Completed Tournament Entries', () => {
  it('cleans all FK dependencies and vacates chair slots without deleting chairs across reset, tidy, and synthetic purge while enforcing assertClubJaqkOnlyVenueId(1996)', async () => {
    expect(() => assertClubJaqkOnlyVenueId(777)).toThrow(/CRITICAL_VENUE_GUARD/);
    expect(assertClubJaqkOnlyVenueId(1996)).toBe(CLUB_JAQK_VENUE_ID);

    harness.db.tables.commander_games.push({
      id: 'canon-game-t1',
      venue_id: JAQK_VENUE_ID,
      table_id: '19960000-0000-4000-9200-000000000001',
      game_type: 'nlh',
      stakes: '1/2',
      status: 'running',
    });
    harness.db.tables.commander_members.push(
      {
        id: 'visitor-mem-fk',
        venue_id: JAQK_VENUE_ID,
        user_id: 'visitor-user-fk',
        member_number: 'WALKIN-777',
        first_name: 'Visitor',
        last_name: 'Patron',
        membership_status: 'active',
      },
      {
        id: 'synthetic-mem-fk',
        venue_id: JAQK_VENUE_ID,
        user_id: 'synthetic-user-fk',
        member_number: 'WALKIN-778',
        first_name: 'Test',
        last_name: 'Player',
        membership_status: 'active',
      },
      {
        id: 'real-777-mem',
        venue_id: 777,
        user_id: 'visitor-user-fk',
        member_number: 'VIP-777',
        first_name: 'Real',
        last_name: 'Patron',
        membership_status: 'active',
      },
    );
    harness.db.tables.commander_time_purchases.push(
      { id: 'tp-1996', venue_id: JAQK_VENUE_ID, member_id: 'visitor-mem-fk', minutes_purchased: 60 },
      { id: 'tp-synth', venue_id: JAQK_VENUE_ID, member_id: 'synthetic-mem-fk', minutes_purchased: 60 },
      { id: 'tp-777', venue_id: 777, member_id: 'real-777-mem', minutes_purchased: 120 },
    );
    harness.db.tables.commander_table_sessions.push({
      id: 'ts-1996',
      venue_id: JAQK_VENUE_ID,
      member_id: 'visitor-mem-fk',
      table_number: 1,
      seat_number: 4,
      status: 'active',
    });
    harness.db.tables.commander_table_seats.push({
      venue_id: JAQK_VENUE_ID,
      table_number: 1,
      seat_number: 4,
      status: 'occupied',
      member_id: 'visitor-mem-fk',
      player_name: 'Visitor Patron',
      seated_at: '2027-01-01T18:00:00.000Z',
      current_chips: 300,
      away_status: 'paused',
      away_since: '2027-01-01T18:10:00.000Z',
      missed_blinds: 2,
    });
    harness.db.tables.commander_seats.push({
      id: 'gs-t1-s4',
      game_id: 'canon-game-t1',
      seat_number: 4,
      status: 'occupied',
      player_id: 'visitor-user-fk',
      player_name: 'Visitor Patron',
      buyin_amount: 300,
      seated_at: '2027-01-01T18:00:00.000Z',
    });
    harness.db.tables.commander_checkins.push({ id: 'chk-1', venue_id: JAQK_VENUE_ID, member_id: 'visitor-mem-fk' });
    harness.db.tables.commander_waitlist.push({
      id: 'wl-fk-1',
      venue_id: JAQK_VENUE_ID,
      player_id: 'visitor-user-fk',
      player_name: 'Visitor Patron',
      game_type: 'nlh',
      stakes: '1/2',
      position: 1,
      status: 'waiting',
    });
    harness.db.tables.commander_player_sessions.push({
      id: 'ps-fk-1',
      venue_id: JAQK_VENUE_ID,
      player_id: 'visitor-user-fk',
      player_name: 'Visitor Patron',
      status: 'active',
    });
    harness.db.tables.commander_member_comp_log.push({
      id: 'cl-fk-1',
      venue_id: JAQK_VENUE_ID,
      member_id: 'visitor-mem-fk',
      amount: 10,
      type: 'earn',
    });
    harness.db.tables.commander_player_reputation.push({
      id: 'rep-fk-1',
      venue_id: JAQK_VENUE_ID,
      member_id: 'visitor-mem-fk',
      player_id: 'visitor-mem-fk',
      reviewer_id: DEMO_USER.id,
      reviewer_type: 'staff',
    });
    harness.db.tables.commander_freeroll_qualifications.push({
      id: 'fq-fk-1',
      freeroll_id: 'fr-1996',
      player_id: 'visitor-user-fk',
      player_name: 'Visitor Patron',
    });
    harness.db.tables.commander_league_standings.push({
      id: 'ls-fk-1',
      league_id: 'lg-1996',
      member_id: 'visitor-mem-fk',
      player_id: 'visitor-user-fk',
      points: 25,
    });

    await cleanupClubJaqkMemberDependencies(harness.client(), ['visitor-mem-fk']);

    expect(harness.db.tables.commander_time_purchases.some((r) => r.id === 'tp-1996')).toBe(false);
    expect(harness.db.tables.commander_time_purchases.some((r) => r.id === 'tp-777')).toBe(true);
    expect(harness.db.tables.commander_table_sessions.some((r) => r.id === 'ts-1996')).toBe(false);

    // Physical chairs are vacated to 'empty', NEVER deleted!
    const vacatedTableChair = harness.db.tables.commander_table_seats.find(
      (s) => s.venue_id === JAQK_VENUE_ID && s.table_number === 1 && s.seat_number === 4,
    );
    expect(vacatedTableChair).toMatchObject({
      status: 'empty',
      player_name: null,
      member_id: null,
      seated_at: null,
      current_chips: null,
      away_status: null,
      away_since: null,
      missed_blinds: 0,
    });
    const vacatedGameChair = harness.db.tables.commander_seats.find((s) => s.id === 'gs-t1-s4');
    expect(vacatedGameChair).toMatchObject({
      status: 'empty',
      player_id: null,
      player_name: null,
    });

    expect(harness.db.tables.commander_checkins).toHaveLength(0);
    expect(harness.db.tables.commander_waitlist.some((w) => w.id === 'wl-fk-1')).toBe(false);
    expect(harness.db.tables.commander_player_sessions).toHaveLength(0);
    expect(harness.db.tables.commander_member_comp_log).toHaveLength(0);
    expect(harness.db.tables.commander_player_reputation).toHaveLength(0);
    expect(harness.db.tables.commander_freeroll_qualifications).toHaveLength(0);
    expect(harness.db.tables.commander_league_standings).toHaveLength(0);

    // purgeSyntheticClubJaqkRecords also runs cleanupClubJaqkMemberDependencies before deleting synthetic members
    await purgeSyntheticClubJaqkRecords(harness.client(), JAQK_VENUE_ID);
    expect(harness.db.tables.commander_time_purchases.some((r) => r.id === 'tp-synth')).toBe(false);
    expect(harness.db.tables.commander_members.some((m) => m.id === 'synthetic-mem-fk')).toBe(false);
  });

  it('wipes ALL non-canonical waitlist rows (including < index 12) and re-finalizes completed tournament entries on forceReset', async () => {
    await ensureClubJaqkDemoAccount(harness.client());
    const resetNow = new Date('2027-01-02T06:05:00.000Z');

    // Seed 25 non-canonical waitlist rows at positions 1..25 + 1 completed tournament with 12 stale visitor entries
    for (let i = 0; i < 25; i += 1) {
      harness.db.tables.commander_waitlist.push({
        id: `visitor-wl-${i}`,
        venue_id: JAQK_VENUE_ID,
        player_name: `Walkin Visitor ${i}`,
        player_phone: `+15559007${String(100 + i)}`,
        game_type: 'nlh',
        stakes: '1/2',
        position: i + 1,
        status: 'waiting',
      });
    }
    harness.db.tables.commander_tournaments.push({
      id: 'comp-trn-today',
      venue_id: JAQK_VENUE_ID,
      name: 'Club JAQK Morning High-Hand Deepstack',
      tournament_type: 'freezeout',
      variant: 'nlh',
      status: 'completed',
      starting_chips: 20000,
      current_entries: 24,
      scheduled_start: '2027-01-02T01:00:00.000Z',
      actual_start: '2027-01-02T01:00:00.000Z',
      ended_at: '2027-01-02T05:00:00.000Z',
    });
    for (let i = 0; i < 12; i += 1) {
      harness.db.tables.commander_tournament_entries.push({
        id: `stale-comp-ent-${i}`,
        tournament_id: 'comp-trn-today',
        player_name: `Visitor Tampered Finisher ${i}`,
        status: i === 0 ? 'winner' : 'eliminated',
        finish_position: i + 1,
      });
    }

    const res = await resetClubJaqkToFactoryDefault(harness.client(), { now: resetNow });
    expect(res.ok).toBe(true);
    expect(
      harness.db.tables.commander_waitlist.some((w) => String(w.id).startsWith('visitor-wl-')),
    ).toBe(false);

    const activeWl = harness.db.tables.commander_waitlist.filter(
      (w) => w.venue_id === JAQK_VENUE_ID && ['waiting', 'called'].includes(w.status),
    );
    expect(activeWl).toHaveLength(16);
    expect(activeWl.filter((w) => w.status === 'waiting')).toHaveLength(14);
    expect(activeWl.filter((w) => w.status === 'called')).toHaveLength(2);

    // Completed tournament entries were wiped and re-hydrated despite having >= 10 finalized entries
    const compEntries = harness.db.tables.commander_tournament_entries.filter(
      (e) => e.tournament_id === 'comp-trn-today',
    );
    expect(compEntries).toHaveLength(24);
    expect(compEntries.some((e) => String(e.player_name).includes('Visitor Tampered'))).toBe(false);
  });
});

describe('2. Strict Topological FK Delete Ordering & Extra Staff Nulling', () => {
  it('deletes volatile child tables FIRST, unlinks extraGameIds & extraTableIds dependencies, and deletes extraStaffIds LAST after nulling staff audit FKs', async () => {
    await ensureClubJaqkDemoAccount(harness.client());

    harness.db.tables.commander_staff.push({
      id: 'extra-staff-99',
      venue_id: JAQK_VENUE_ID,
      email: 'temp-hire@club.org',
      display_name: 'Temp Hired Staff',
      role: 'floor',
      is_active: true,
    });
    harness.db.tables.commander_tables.push({
      id: 'extra-tbl-25',
      venue_id: JAQK_VENUE_ID,
      table_number: 25,
      table_name: 'Table 25',
      max_seats: 9,
      status: 'in_use',
      current_game_id: 'extra-game-25',
    });
    harness.db.tables.commander_games.push(
      {
        id: 'canon-parent-game',
        venue_id: JAQK_VENUE_ID,
        table_id: '19960000-0000-4000-9200-000000000001',
        game_type: 'nlh',
        stakes: '1/2',
        status: 'running',
        parent_game_id: 'extra-game-25',
        must_move_to: 'extra-game-25',
      },
      {
        id: 'extra-game-25',
        venue_id: JAQK_VENUE_ID,
        table_id: 'extra-tbl-25',
        game_type: 'nlh',
        stakes: '1/2',
        status: 'running',
      },
    );
    harness.db.tables.commander_seats.push({
      id: 'extra-seat-25-1',
      game_id: 'extra-game-25',
      seat_number: 1,
      status: 'occupied',
    });
    harness.db.tables.commander_service_requests.push({
      id: 'sr-extra-seat',
      venue_id: JAQK_VENUE_ID,
      game_id: 'extra-game-25',
      seat_id: 'extra-seat-25-1',
      request_type: 'drink',
      status: 'pending',
    });
    harness.db.tables.commander_promotions.push(
      {
        id: 'canon-promo-hh',
        venue_id: JAQK_VENUE_ID,
        name: 'Club JAQK $500 Half-Hour High Hand',
        promotion_type: 'high_hand',
        status: 'active',
        created_by: 'extra-staff-99',
      },
      {
        id: 'extra-promo-99',
        venue_id: JAQK_VENUE_ID,
        name: 'Visitor Extra Splash',
        promotion_type: 'splash_pot',
        status: 'active',
      },
    );
    harness.db.tables.commander_promotion_awards.push({
      id: 'pa-extra',
      venue_id: JAQK_VENUE_ID,
      promotion_id: 'extra-promo-99',
      table_id: 'extra-tbl-25',
      award_type: 'cash',
      prize_value: 200,
      approved_by: 'extra-staff-99',
    });
    harness.db.tables.commander_tournaments.push({
      id: 'canon-trn-keep',
      venue_id: JAQK_VENUE_ID,
      name: 'Club JAQK 24/7 Live Deepstack Championship',
      status: 'running',
      created_by: 'extra-staff-99',
      actual_start: '2027-01-02T05:30:00.000Z',
      scheduled_start: '2027-01-02T05:30:00.000Z',
    });
    harness.db.tables.commander_comp_transactions.push({
      id: 'ctx-1',
      venue_id: JAQK_VENUE_ID,
      amount: 15,
      transaction_type: 'adjust',
      approved_by: 'extra-staff-99',
    });
    harness.db.tables.commander_comp_redemptions.push({
      id: 'cred-1',
      venue_id: JAQK_VENUE_ID,
      comp_amount: 10,
      redemption_type: 'food',
      processed_by: 'extra-staff-99',
    });
    harness.db.tables.commander_comp_balances.push({
      id: 'cbal-1',
      venue_id: JAQK_VENUE_ID,
      current_balance: 50,
      frozen_by: 'extra-staff-99',
    });

    const deleteOrder = [];
    const baseClient = harness.client();
    const proxiedClient = {
      ...baseClient,
      from(table) {
        const qb = baseClient.from(table);
        const origDelete = qb.delete.bind(qb);
        qb.delete = (...args) => {
          deleteOrder.push(table);
          return origDelete(...args);
        };
        return qb;
      },
    };

    await resetClubJaqkToFactoryDefault(proxiedClient, {
      now: new Date('2027-01-02T06:05:00.000Z'),
    });

    // Volatile child tables deleted BEFORE commander_promotions, commander_tables, commander_games, commander_staff
    const firstChildMax = Math.max(
      deleteOrder.indexOf('commander_high_hands'),
      deleteOrder.indexOf('commander_service_requests'),
      deleteOrder.indexOf('commander_incidents'),
      deleteOrder.indexOf('commander_floor_calls'),
      deleteOrder.indexOf('commander_hand_history'),
      deleteOrder.indexOf('commander_promotion_awards'),
    );
    expect(firstChildMax).toBeGreaterThanOrEqual(0);
    expect(firstChildMax).toBeLessThan(deleteOrder.indexOf('commander_promotions'));
    expect(firstChildMax).toBeLessThan(deleteOrder.indexOf('commander_tables'));
    expect(deleteOrder.lastIndexOf('commander_staff')).toBeGreaterThan(
      deleteOrder.indexOf('commander_promotions'),
    );
    expect(deleteOrder.lastIndexOf('commander_staff')).toBeGreaterThan(
      deleteOrder.indexOf('commander_tables'),
    );

    // Self-referential game FKs and retained staff FKs nulled cleanly before deletion
    const retainedParentGame = harness.db.tables.commander_games.find((g) => g.id === 'canon-parent-game');
    expect(retainedParentGame.parent_game_id).toBeNull();
    expect(retainedParentGame.must_move_to).toBeNull();

    expect(harness.db.tables.commander_tournaments.find((t) => t.id === 'canon-trn-keep')?.created_by).toBeNull();
    expect(harness.db.tables.commander_promotions.find((p) => p.id === 'canon-promo-hh')?.created_by).toBeNull();
    expect(harness.db.tables.commander_comp_transactions.find((c) => c.id === 'ctx-1')?.approved_by).toBeNull();
    expect(harness.db.tables.commander_comp_redemptions.find((c) => c.id === 'cred-1')?.processed_by).toBeNull();
    expect(harness.db.tables.commander_comp_balances.find((c) => c.id === 'cbal-1')?.frozen_by).toBeNull();
    expect(harness.db.tables.commander_staff.some((s) => s.id === 'extra-staff-99')).toBe(false);
  });
});

describe('3. Zero-42501/P0403 CTR & Drawers, 23503 Cash Tx Fallback & 4K Waitlist TV Game-Types Deduplication', () => {
  it('never calls .delete() on commander_ctr_filings or commander_cashier_drawers, falls back on 23503 cash_transactions, and deduplicates 12 commander_game_types + removes NLH 1/3 card', async () => {
    await ensureClubJaqkDemoAccount(harness.client());

    // Seed 2 existing CTR filings (seeder must NOT insert a 3rd!)
    harness.db.tables.commander_ctr_filings.push(
      { id: 'ctr-1', venue_id: JAQK_VENUE_ID, business_date: '2027-01-01', player_key: 'visitor:1', total_cash_in: 12000 },
      { id: 'ctr-2', venue_id: JAQK_VENUE_ID, business_date: '2027-01-01', player_key: 'visitor:2', total_cash_in: 15000 },
    );

    // Seed stale + extra cashier drawers
    harness.db.tables.commander_cashier_drawers.push(
      {
        id: 'dr-old',
        venue_id: JAQK_VENUE_ID,
        business_date: '2027-01-01',
        staff_id: '19960000-0000-4000-9000-000000000002',
        opened_by: '19960000-0000-4000-9000-000000000002',
        opening_cash: 25000,
        expected_cash: 27400,
        status: 'open',
      },
      {
        id: 'dr-today-canon',
        venue_id: JAQK_VENUE_ID,
        business_date: '2027-01-02',
        staff_id: '19960000-0000-4000-9000-000000000002',
        opened_by: '19960000-0000-4000-9000-000000000002',
        opening_cash: 25000,
        expected_cash: 25000,
        status: 'closed',
        counted_cash: 25000,
        variance: 0,
        closed_by: '19960000-0000-4000-9000-000000000002',
        closed_at: '2027-01-02T05:00:00.000Z',
      },
      {
        id: 'dr-today-extra',
        venue_id: JAQK_VENUE_ID,
        business_date: '2027-01-02',
        staff_id: '19960000-0000-4000-9000-000000000003',
        opened_by: '19960000-0000-4000-9000-000000000003',
        opening_cash: 10000,
        expected_cash: 10000,
        status: 'open',
      },
    );

    // Seed 3 extra cash transactions where 'tx-fk-bound' throws 23503
    harness.db.tables.commander_cash_transactions.push(
      { id: 'tx-fk-bound', venue_id: JAQK_VENUE_ID, amount: 45, type: 'membership', idempotency_key: 'visitor-mem-tx' },
      { id: 'tx-free-1', venue_id: JAQK_VENUE_ID, amount: 500, type: 'buy_in', idempotency_key: 'visitor-buyin-1' },
      { id: 'tx-free-2', venue_id: JAQK_VENUE_ID, amount: 300, type: 'buy_in', idempotency_key: 'visitor-buyin-2' },
    );

    // Seed 12 duplicate game_types including corrupted PLO stakes ('1/2' & '2/5')
    const pollutedCodes = [
      ['NLH12', 'NLH 1/2', '1/2'],
      ['NLH25', 'NLH 2/5', '2/5'],
      ['NLH510', 'NLH 5/10', '5/10'],
      ['PLO125', 'PLO 1/2/5', '1/2'],
      ['PLO2510', 'PLO 2/5/10', '2/5'],
      ['MIX510', 'Mixed 5/10', '5/10'],
    ];
    pollutedCodes.forEach(([code, name, stakes], idx) => {
      harness.db.tables.commander_game_types.push(
        { id: `gt-a-${idx}`, venue_id: JAQK_VENUE_ID, short_code: code, name, stakes, min_buyin: 100, is_active: true },
        { id: `gt-b-${idx}`, venue_id: JAQK_VENUE_ID, short_code: code, name, stakes, min_buyin: 100, is_active: true },
      );
    });

    const baseClient = harness.client();
    const strictPgClient = {
      ...baseClient,
      from(table) {
        const qb = baseClient.from(table);
        if (table === 'commander_ctr_filings' || table === 'commander_cashier_drawers') {
          qb.delete = () => {
            throw new Error(`FORBIDDEN_DELETE_42501_P0403:${table}`);
          };
        }
        if (table === 'commander_cash_transactions') {
          const origDelete = qb.delete.bind(qb);
          qb.delete = () => {
            const delBuilder = origDelete();
            const origIn = delBuilder.in.bind(delBuilder);
            delBuilder.in = (col, vals) => {
              if (col === 'id' && Array.isArray(vals) && vals.includes('tx-fk-bound')) {
                return {
                  eq: async () => ({
                    data: null,
                    error: {
                      code: '23503',
                      message: 'update or delete on table "commander_cash_transactions" violates foreign key constraint "commander_cashier_memberships_cash_transaction_id_fkey"',
                    },
                  }),
                };
              }
              return origIn(col, vals);
            };
            const origEq = delBuilder.eq.bind(delBuilder);
            delBuilder.eq = (col, val) => {
              if (col === 'id' && val === 'tx-fk-bound') {
                return {
                  eq: async () => ({
                    data: null,
                    error: { code: '23503', message: 'FK bound to commander_cashier_memberships' },
                  }),
                };
              }
              return origEq(col, val);
            };
            return delBuilder;
          };
        }
        return qb;
      },
    };

    const res = await resetClubJaqkToFactoryDefault(strictPgClient, {
      now: new Date('2027-01-02T06:05:00.000Z'),
    });
    expect(res.ok).toBe(true);

    // CTR filings untouched and NOT seeded above 2 rows
    await ensureClubJaqkEnterpriseModules(strictPgClient, {
      todayChicago: '2027-01-02',
    });
    expect(harness.db.tables.commander_ctr_filings).toHaveLength(2);

    // Cashier drawers: dr-old & dr-today-extra closed cleanly; dr-today-canon reopened
    const drOld = harness.db.tables.commander_cashier_drawers.find((d) => d.id === 'dr-old');
    const drExtra = harness.db.tables.commander_cashier_drawers.find((d) => d.id === 'dr-today-extra');
    const drCanon = harness.db.tables.commander_cashier_drawers.find((d) => d.id === 'dr-today-canon');
    expect(drOld).toMatchObject({ status: 'closed', expected_cash: 27400, counted_cash: 27400, variance: 0 });
    expect(drExtra).toMatchObject({ status: 'closed', expected_cash: 10000, counted_cash: 10000, variance: 0 });
    expect(drCanon.status).toBe('open');

    // Cash transactions: unreferenced extra rows deleted despite tx-fk-bound throwing 23503!
    expect(harness.db.tables.commander_cash_transactions.some((t) => t.id === 'tx-free-1')).toBe(false);
    expect(harness.db.tables.commander_cash_transactions.some((t) => t.id === 'tx-free-2')).toBe(false);
    expect(harness.db.tables.commander_cash_transactions.some((t) => t.id === 'tx-fk-bound')).toBe(true);

    // 6 deduplicated canonical game types with corrected PLO stakes & zero NLH 1/3 card!
    const jaqkGameTypes = harness.db.tables.commander_game_types
      .filter((g) => g.venue_id === JAQK_VENUE_ID)
      .sort((a, b) => a.sort_order - b.sort_order);
    expect(jaqkGameTypes).toHaveLength(6);
    expect(jaqkGameTypes.map((g) => [g.short_code, g.stakes])).toEqual(
      JAQK_CANONICAL_GAME_TYPES.map((g) => [g.short_code, g.stakes]),
    );

    const savedDesk = harness.db.tables.commander_venue_settings.find((s) => s.venue_id === JAQK_VENUE_ID)?.desk_customization;
    expect(savedDesk.gameTypes).toEqual([...JAQK_CANONICAL_DESK_GAME_TYPES]);
    expect(savedDesk.gameTypes).not.toContain('NLH 1/3');

    const tvColumns = boardGameColumns({
      gameTypes: savedDesk.gameTypes,
      tables: harness.db.tables.commander_tables.filter((t) => t.venue_id === JAQK_VENUE_ID && t.mode === 'cash' && t.status === 'in_use'),
      waitlist: harness.db.tables.commander_waitlist.filter((w) => w.venue_id === JAQK_VENUE_ID),
      catalog: jaqkGameTypes,
    });
    expect(tvColumns.some((col) => /1\/3/.test(col.title) || /1\/3/.test(col.label))).toBe(false);
  });
});

describe('4. Missing last_daily_factory_reset_ct_date, /api/settings Preservation & _warmLaunchSnapshot Epoch Guard', () => {
  it('treats missing lastDailyResetCtDate as needsDailyReset=true, preserves reset keys on PUT /api/settings, and invalidates stale _warmLaunchSnapshot epoch', async () => {
    harness.db.tables.commander_venue_settings = [
      {
        venue_id: JAQK_VENUE_ID,
        room_open: true,
        show_player_names_on_display: true,
        desk_customization: {},
      },
    ];

    const unstampedMeta = await readClubJaqkResetMetadata(harness.client(), {
      now: new Date('2027-01-02T15:00:00.000Z'),
    });
    expect(unstampedMeta.lastDailyResetCtDate).toBeNull();
    expect(unstampedMeta.needsDailyReset).toBe(true);

    const freshRes = await checkClubJaqk24x7FloorFreshness(harness.client(), {
      nowMs: Date.parse('2027-01-02T15:00:00.000Z'),
    });
    expect(freshRes).toEqual({ fresh: false, reason: 'daily_factory_reset_due' });

    // Run reset to stamp date + epoch, then PUT /api/settings with clobbering desk_customization keys
    const ensured = await ensureClubJaqkDemoAccount(harness.client());
    const resetRes = await resetClubJaqkToFactoryDefault(harness.client(), {
      now: new Date('2027-01-02T15:00:00.000Z'),
    });
    expect(resetRes.lastDailyResetCtDate).toBe('2027-01-02');
    expect(resetRes.resetEpoch).toBe(2);

    const ownerSessionHeader = JSON.stringify(
      signStaffSession({
        id: '3e4aad30-66a3-485e-a8b0-674e825084df',
        user_id: REAL_OWNER_USER.id,
        venue_id: JAQK_VENUE_ID,
        role: 'owner',
        email: REAL_OWNER_USER.email,
        display_name: 'Dan Bekavac',
      }),
    );

    const putRes = await call(routes.settings, {
      method: 'PUT',
      headers: nextIpHeaders({
        authorization: 'Bearer owner-token',
        'x-staff-session': ownerSessionHeader,
      }),
      body: {
        desk_customization: {
          tickerMessage: 'Updated Club JAQK Live Ticker',
          last_daily_factory_reset_ct_date: null,
          jaqk_reset_epoch: 0,
        },
      },
    });
    expect(putRes.statusCode).toBe(200);

    const afterSettingsMeta = await readClubJaqkResetMetadata(harness.client(), {
      now: new Date('2027-01-02T15:05:00.000Z'),
    });
    expect(afterSettingsMeta.lastDailyResetCtDate).toBe('2027-01-02');
    expect(afterSettingsMeta.resetEpoch).toBe(2);
    expect(afterSettingsMeta.needsDailyReset).toBe(false);
    expect(ensured.staff.venue_id).toBe(1996);

    // Warm cache invalidation & stale-epoch guard on jaqk-launch
    const prevNodeEnv = process.env.NODE_ENV;
    const prevVitest = process.env.VITEST;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.VITEST;
      routes.jaqkLaunchMod.invalidateJaqkLaunchWarmCache();

      const launch1 = await call(routes.jaqkLaunch, {
        method: 'POST',
        headers: nextIpHeaders(),
        body: { pulseOnly: true },
      });
      expect(launch1.statusCode).toBe(200);
      const epoch1 = launch1.body.floor.resetEpoch;

      // Simulate another lambda incrementing jaqk_reset_epoch in Postgres without calling local invalidator
      const vsRow = harness.db.tables.commander_venue_settings.find((r) => r.venue_id === JAQK_VENUE_ID);
      vsRow.desk_customization = {
        ...vsRow.desk_customization,
        jaqk_reset_epoch: epoch1 + 4,
      };

      const launch2 = await call(routes.jaqkLaunch, {
        method: 'POST',
        headers: nextIpHeaders(),
        body: { pulseOnly: true },
      });
      expect(launch2.statusCode).toBe(200);
      expect(launch2.body.floor.resetEpoch).toBeGreaterThanOrEqual(epoch1 + 4);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevVitest !== undefined) process.env.VITEST = prevVitest;
      routes.jaqkLaunchMod.invalidateJaqkLaunchWarmCache();
    }
  });
});

describe('5. Sandbox Dock Pill Visibility, Split-Preview Iframe Suppression & Tablet Auto-Collapse', () => {
  it('suppresses sandbox bar inside nested iframes or ?_split_preview=1, auto-collapses /commander/tablet/*, and renders jaqk-daily-reset-pill at md+', async () => {
    seedDemoBrowserStorage();
    expect(evaluateDemoBarVisibility('/commander/tables')).toBe(true);

    // ?_split_preview=1 query suppression
    const origUrl = window.location.href;
    window.history.replaceState({}, '', '/commander/displays/waitlist?_split_preview=1');
    expect(evaluateDemoBarVisibility('/commander/displays/waitlist')).toBe(false);
    window.history.replaceState({}, '', origUrl);

    // window.self !== window.top iframe suppression
    const topSpy = vi.spyOn(window, 'top', 'get').mockReturnValue({});
    expect(evaluateDemoBarVisibility('/commander/tables')).toBe(false);
    topSpy.mockRestore();

    // /commander/tablet/* auto-collapse default
    window.localStorage.removeItem('jaqk_demo_bar_collapsed');
    window.sessionStorage.removeItem('jaqk_demo_bar_collapsed');
    expect(readSavedCollapsedState('/commander/tablet/3')).toBe(true);
    expect(readSavedCollapsedState('/commander/tables')).toBe(false);

    render(React.createElement(ClubJaqkDemoSandboxBar));
    const pill = await screen.findByTestId('jaqk-daily-reset-pill');
    expect(pill.textContent).toBe('Resets Daily 12 AM CT');
    expect(pill.className).toContain('md:inline-flex');
    expect(pill.className).not.toContain('2xl:inline-flex');
  });
});

describe('6. AAMVA Address Keys, AddMemberModal 1-Click ID Scan & Remaining Demo Scanner Triggers', () => {
  it('exposes AAMVA address_* keys and unlocks AddMemberModal Step 1 Next button in 1 click via Simulate Sample TX Driver License', async () => {
    expect(JAQK_SIMULATED_TX_DRIVER_LICENSE).toMatchObject({
      address_street: '401 Congress Ave',
      address_city: 'Austin',
      address_state: 'TX',
      address_zip: '78701',
    });
    const simImgs = buildSimulatedIdImagesPayload();
    expect(simImgs.front.data).toBe(JAQK_SIMULATED_ID_FRONT_SVG_URI);
    expect(simImgs.back.data).toBe(JAQK_SIMULATED_ID_BACK_SVG_URI);
    expect(simImgs.front.data.startsWith('data:image/svg+xml')).toBe(true);

    seedDemoBrowserStorage();
    expect(canShowClubJaqkScanSimulator()).toBe(true);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/commander/members/pre-check')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: { excluded: false, duplicate_member: null },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ success: true, data: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    render(
      React.createElement(AddMemberModal, {
        isOpen: true,
        onClose: () => {},
        venueId: 1996,
        venueName: 'Club JAQK',
      }),
    );

    const simBtn = await screen.findByTestId('jaqk-add-member-simulate-id-btn');
    expect(simBtn.textContent).toContain('Simulate Sample TX Driver License');

    fireEvent.click(simBtn);

    await waitFor(() => {
      const nextBtn = screen.getByRole('button', { name: /^Next$/i });
      expect(nextBtn.disabled).toBe(false);
    });
  });

  it('wires 1-click sample scan triggers across BbjTableShareScanner, FreerollPodiumScanner, KioskIdQuickFillDrawer, waitlist/desk, time-billing, and removes duplicate members picker', async () => {
    seedDemoBrowserStorage();

    const receivedScans = [];
    const onHw = (e) => receivedScans.push(e.detail?.code);
    window.addEventListener('commander-hardware-scan', onHw);

    // 1. BbjTableShareScanner
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ success: true, data: { players: [] } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const { unmount: unmountBbj } = render(
      React.createElement(BbjTableShareScanner, { tableNumber: '3', onApplyRoster: () => {} }),
    );
    const bbjBtn = await screen.findByTestId('jaqk-bbj-simulate-scan-btn');
    fireEvent.click(bbjBtn);
    expect(receivedScans[0]).toBe(JAQK_SIMULATED_PRIMARY_CARD.code);
    unmountBbj();

    // 2. FreerollPodiumScanner
    const { unmount: unmountFr } = render(
      React.createElement(FreerollPodiumScanner, {
        freeroll: { id: 'fr-1996', starting_chips: 15000 },
        qualifications: [
          { id: 'q-1', player_id: 'p-1', player_name: 'Marcus Chen', is_qualified: true },
        ],
      }),
    );
    const frBtn = await screen.findByTestId('jaqk-freeroll-simulate-scan-btn');
    fireEvent.click(frBtn);
    expect(receivedScans.length).toBeGreaterThanOrEqual(2);
    unmountFr();

    // 3. KioskIdQuickFillDrawer
    let appliedRaw = '';
    const { unmount: unmountKiosk } = render(
      React.createElement(KioskIdQuickFillDrawer, {
        titleText: 'ID Barcode Quick-Fill',
        hintText: 'Scan Back Of ID',
        applyLabel: 'Apply ID',
        cancelLabel: 'Cancel',
        idRawInput: '',
        setIdRawInput: (v) => {
          appliedRaw = v;
        },
        onApply: (v) => {
          appliedRaw = v;
        },
        onClose: () => {},
      }),
    );
    const kioskBtn = await screen.findByTestId('jaqk-kiosk-simulate-id-btn');
    fireEvent.click(kioskBtn);
    expect(appliedRaw).toBe(buildSimulatedAamvaBarcodeString());
    expect(appliedRaw).toContain('DCSCALLAHAN');
    expect(appliedRaw).toContain('DAG401 CONGRESS AVE');
    unmountKiosk();

    // 4. WaitlistQrActionBar (dynamically mounted on /commander/waitlist/desk)
    const { unmount: unmountWlQr } = render(
      React.createElement(WaitlistQrActionBar, { venueId: 1996, waitlists: [] }),
    );
    const wlBtn = await screen.findByTestId('jaqk-waitlist-desk-simulate-scan-btn');
    fireEvent.click(wlBtn);
    expect(receivedScans[receivedScans.length - 1]).toBe(JAQK_SIMULATED_PRIMARY_CARD.code);
    unmountWlQr();

    window.removeEventListener('commander-hardware-scan', onHw);

    // 5. Verify waitlist/desk lazy mount, time-billing, and members.js source contracts
    const deskSrc = readFileSync(join(ROOT, 'pages/commander/waitlist/desk.js'), 'utf8');
    const wlQrSrc = readFileSync(join(ROOT, 'src/components/commander/waitlist/WaitlistQrActionBar.jsx'), 'utf8');
    const tbSrc = readFileSync(join(ROOT, 'pages/commander/time-billing.js'), 'utf8');
    const membersSrc = readFileSync(join(ROOT, 'pages/commander/members.js'), 'utf8');
    expect(deskSrc).toContain('WaitlistQrActionBar');
    expect(wlQrSrc).toContain('jaqk-waitlist-desk-simulate-scan-btn');
    expect(wlQrSrc).toContain('dispatchSimulatedHardwareCardScan');
    expect(tbSrc).toContain('jaqk-time-billing-simulate-scan-btn');
    expect(tbSrc).toContain('dispatchSimulatedHardwareCardScan');
    expect(membersSrc).not.toContain('jaqk-sample-card-picker-members');
    expect(dispatchSimulatedHardwareCardScan).toBeTypeOf('function');
  });
});

describe('7. Step-1 Handoff Banner, tier=club Default, Non-Fabricated Lead URL, Custom stakesSummary + Tournament Templates, & Onboarding Handoff Preservation', () => {
  it('renders Step-1 Handoff Banner on /commander/register, defaults tier=club, and enforces validateStep(2) before validateStep(3)', async () => {
    const regSrc = readFileSync(join(ROOT, 'pages/commander/register.js'), 'utf8');
    // Step 1 handoff banner rendered inside step === 1 block before step === 2
    const step1Idx = regSrc.indexOf('{step === 1 && (');
    const step2Idx = regSrc.indexOf('{step === 2 && (');
    const step1Block = regSrc.slice(step1Idx, step2Idx);
    expect(step1Block).toContain('data-testid="register-step1-handoff-banner"');
    expect(step1Block).toContain(
      'Pre-Load My Room With Tested Cash Stakes &amp; Tournament Blind Templates',
    );
    expect(step1Block).toContain('data-testid="register-carry-setup-checkbox"');

    // Tier defaults to 'club' when !lockedTier && (carrySetupDetected || Number(clubInfo.tables) > 2)
    expect(regSrc).toContain('!lockedTier && (prefill.carrySetup || Number(prefill.tables) > 2)');
    expect(regSrc).toContain(
      '!lockedTier && !userSelectedTierRef.current && (carrySetupDetected || Number(clubInfo.tables) > 2)',
    );
    expect(regSrc).toContain("setSelectedTier((prev) => (prev === 'home_game' ? 'club' : prev))");

    // handleSubmit validates validateStep(2) BEFORE validateStep(3)
    expect(regSrc).toContain('if (!validateStep(2)) return;\n      if (!validateStep(3)) return;');
  });

  it('sets tier=club (or charity) in jaqk-onboarding-lead without fabricating Austin/TX/12 when omitted', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const clubLeadRes = await call(routes.jaqkOnboardingLead, {
      method: 'POST',
      headers: nextIpHeaders(),
      body: {
        venue_name: 'Emerald River Poker Club',
        email: 'gm@emeraldriverpoker.com',
        carry_setup: true,
        stakes: '1/3 NLH + 2/5 PLO',
      },
    });
    expect(clubLeadRes.statusCode).toBe(200);
    const clubHref = clubLeadRes.body.register_href;
    expect(clubHref).toContain('tier=club');
    expect(clubHref).toContain('org=Emerald+River+Poker+Club');
    expect(clubHref).toContain('carry_setup=1');
    expect(clubHref).not.toContain('city=');
    expect(clubHref).not.toContain('state=');
    expect(clubHref).not.toContain('tables=');
    expect(clubHref).not.toContain('Austin');

    const charityLeadRes = await call(routes.jaqkOnboardingLead, {
      method: 'POST',
      headers: nextIpHeaders(),
      body: {
        venue_name: 'Midwest Charity Poker Night',
        email: 'director@midwestcharity.org',
        vertical: 'charity',
      },
    });
    expect(charityLeadRes.statusCode).toBe(200);
    expect(charityLeadRes.body.register_href).toContain('tier=charity');
  });

  it('parses custom stakesSummary tokens (with fallback) and builds 2 baseline tournament templates in create-subscription', () => {
    const customParsed = parseTestedStakesSummaryToGameTypes(
      '$1/$3 NLH + $2/$5 NLH + 1/2/5 PLO + 5/10 Mixed + Daily Deepstack',
      505,
    );
    expect(customParsed.map((g) => ({ code: g.short_code, stakes: g.stakes }))).toEqual([
      { code: 'NLH', stakes: '1/3' },
      { code: 'NLH', stakes: '2/5' },
      { code: 'PLO', stakes: '1/2/5' },
      { code: 'MIX', stakes: '5/10' },
    ]);

    const fallbackParsed = parseTestedStakesSummaryToGameTypes('Daily Deepstack Only', 505);
    expect(fallbackParsed.map((g) => ({ code: g.short_code, stakes: g.stakes }))).toEqual([
      { code: 'NLH', stakes: '1/2' },
      { code: 'NLH', stakes: '2/5' },
      { code: 'PLO', stakes: '2/2' },
    ]);

    const templates = buildBaselineTestedTournamentTemplates(505);
    expect(templates).toHaveLength(2);
    expect(templates.map((t) => t.name)).toEqual([
      'Daily Deepstack NLH',
      'Nightly Bounty Turbo',
    ]);
    expect(templates.every((t) => t.venue_id === 505 && Array.isArray(t.blind_structure) && t.blind_structure.length >= 10)).toBe(true);
  });

  it('preserves carrySetup and stakes across /commander/onboarding selfServeRegisterHref and POST /api/onboarding/request notes', async () => {
    const {
      resolveTrialFastTrackPrefill,
      buildSelfServeTrialRegisterHref,
    } = await import('../../src/lib/commander/clubJaqkDemoProspect');
    const prefill = resolveTrialFastTrackPrefill({
      org: 'Bayou Card House',
      city: 'Houston',
      state: 'TX',
      carry_setup: '1',
      stakes: '1/2 NLH + 1/2/5 PLO',
    });
    expect(prefill.carrySetup).toBe(true);
    expect(prefill.stakes).toBe('1/2 NLH + 1/2/5 PLO');

    const registerHref = buildSelfServeTrialRegisterHref({
      organizationName: prefill.name,
      city: prefill.city,
      state: prefill.state,
      carrySetup: prefill.carrySetup,
      stakes: prefill.stakes,
    });
    expect(registerHref).toContain('carry_setup=1');
    expect(registerHref).toContain('1%2F2+NLH+%2B+1%2F2%2F5+PLO');

    const onboardingSrc = readFileSync(join(ROOT, 'pages/commander/onboarding.js'), 'utf8');
    expect(onboardingSrc).toContain('carrySetup: formData.carrySetup || Boolean(formData.stakes) || undefined');
    expect(onboardingSrc).toContain('stakes: formData.stakes || undefined');

    const reqRes = await call(routes.onboardingRequest, {
      method: 'POST',
      headers: nextIpHeaders(),
      body: {
        venueName: 'Bayou Card House',
        contactName: 'Devon Mercer',
        email: 'devon@bayoucardhouse.com',
        phone: '(713) 555-0144',
        city: 'Houston',
        state: 'TX',
        tableCount: '11-25',
        carrySetup: true,
        stakes: '1/2 NLH + 1/2/5 PLO',
      },
    });
    expect([200, 201]).toContain(reqRes.statusCode);
    const savedLead = harness.db.tables.commander_onboarding_leads.find(
      (l) => l.email === 'devon@bayoucardhouse.com',
    );
    expect(savedLead).toBeTruthy();
    expect(savedLead.notes).toContain('[CARRY_SETUP:1]');
    expect(savedLead.notes).toContain('[STAKES:1/2 NLH + 1/2/5 PLO]');
  });
});
