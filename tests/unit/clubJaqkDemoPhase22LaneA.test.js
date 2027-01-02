/**
 * Club JAQK 24/7 Live Sample Account - Phase 22 Lane A Regression Suite
 *
 * Verifies:
 *   1. All 19 enterprise modules seeded & refreshed on `venue_id = 1996`
 *      (`clubJaqkDemoEnterpriseModules.js`, `syncClubJaqkSecondaryModules`,
 *      `runClubJaqk24x7FloorHeartbeat`, `checkClubJaqk24x7FloorFreshness`)
 *      with zero synthetic "Test"/"Sample" names and zero emojis.
 *   2. Multi-Visitor Destructive Floor Teardown Shield (`isClubJaqkProtectedDemoMutation`)
 *      across `tables/[id]`, `tables/maintenance`, `games/[id]`, `games/[id]/break`,
 *      `tournaments/[id]`, `tournaments/[id]/clock`, `members/[id]`, and `waitlist/[id]`
 *      with full real-owner (`daniel@bekavactrading.com`) & non-1996 venue immunity,
 *      plus allowance for closing/removing extra 7th+ cash games & 21st+ tables.
 *   3. `POST /api/demo/jaqk-onboarding-lead` lead validation, `commander_onboarding_leads`
 *      persistence, fault-isolated 2.5s `capture_jaqk_demo_handraiser` World Hub bridge
 *      with zero PII logging, and `/commander/register` trial URL generation.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, installPinLimiter } from './helpers/w2cHarness';
import { signStaffSession, clearCommanderStaffCacheForTests } from '../../src/lib/commander/auth';
import {
  JAQK_VENUE_ID,
  JAQK_DEMO_EMAIL,
  JAQK_DEMO_DISPLAY_NAME,
  JAQK_SAFE_AVATAR_URL,
  JAQK_SANDBOX_DRY_RUN_MESSAGE,
  buildClubJaqkTop6PayoutStructure,
  isClubJaqkProtectedDemoMutation,
  ensureClubJaqkDemoAccount,
  purgeSyntheticClubJaqkRecords,
  runClubJaqk24x7FloorHeartbeat,
  checkClubJaqk24x7FloorFreshness,
} from '../../src/lib/commander/clubJaqkDemo24x7';

const ROOT = join(__dirname, '..', '..');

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
  id: '19961996-0000-4000-8000-000000001996',
  email: JAQK_DEMO_EMAIL,
  user_metadata: { full_name: JAQK_DEMO_DISPLAY_NAME, is_demo_sandbox: true },
};

function seedBaseJaqkVenue() {
  const memberIds = Array.from({ length: 64 }, (_, idx) => {
    const hex = String(idx + 1).padStart(12, '0');
    return `19960000-0000-4000-8000-${hex}`;
  });
  const firstNames = [
    'Marcus', 'Sarah', 'James', 'Emily', 'David', 'Olivia', 'Michael', 'Jessica',
    'Christopher', 'Amanda', 'Robert', 'Stephanie', 'Kevin', 'Megan', 'Anthony', 'Lauren',
    'Brian', 'Nicole', 'Jason', 'Rachel', 'Ryan', 'Samantha', 'Matthew', 'Hannah',
    'Nicholas', 'Victoria', 'Andrew', 'Sophia', 'Joshua', 'Grace', 'Brandon', 'Natalie',
    'Justin', 'Chloe', 'Tyler', 'Maya', 'Alexander', 'Claire', 'Zachary', 'Elena',
    'Benjamin', 'Camila', 'Samuel', 'Audrey', 'Gregory', 'Lucia', 'Patrick', 'Valeria',
    'Kenneth', 'Eva', 'Stephen', 'Naomi', 'Edward', 'Lydia', 'Ronald', 'Clara',
    'Timothy', 'Serena', 'Jeffrey', 'Ruby', 'Julian', 'Tessa', 'Dominic', 'Bianca',
  ];
  const lastNames = [
    'Chen', 'Rodriguez', 'Williams', 'Nakamura', 'Okonkwo', 'Martin', 'Patel', 'Thompson',
    'Garcia', 'Lee', 'Johnson', 'Nguyen', 'Davis', 'Wilson', 'Moore', 'Taylor',
    'Anderson', 'White', 'Harris', 'Sanchez', 'Clark', 'Ramirez', 'Lewis', 'Robinson',
    'Walker', 'Young', 'Allen', 'King', 'Wright', 'Scott', 'Torres', 'Hill',
    'Flores', 'Green', 'Adams', 'Nelson', 'Baker', 'Hall', 'Rivera', 'Campbell',
    'Mitchell', 'Carter', 'Roberts', 'Gomez', 'Phillips', 'Evans', 'Turner', 'Diaz',
    'Parker', 'Cruz', 'Edwards', 'Collins', 'Reyes', 'Stewart', 'Morris', 'Morales',
    'Murphy', 'Cook', 'Rogers', 'Morgan', 'Cooper', 'Peterson', 'Bailey', 'Reed',
  ];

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
        name: 'Austin Card House',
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
      {
        id: REAL_OWNER_USER.id,
        email: REAL_OWNER_USER.email,
        full_name: 'Dan Bekavac',
        role: 'admin',
      },
      {
        id: DEMO_USER.id,
        email: JAQK_DEMO_EMAIL,
        full_name: JAQK_DEMO_DISPLAY_NAME,
        avatar_url: JAQK_SAFE_AVATAR_URL,
        use_avatar_as_profile_pic: false,
      },
    ],
    commander_subscriptions: [
      {
        id: 'sub-jaqk-1996',
        venue_id: JAQK_VENUE_ID,
        owner_id: REAL_OWNER_USER.id,
        tier: 'club',
        status: 'active',
      },
    ],
    commander_venue_settings: [
      {
        venue_id: JAQK_VENUE_ID,
        room_open: true,
        club_name: 'Club JAQK',
        show_player_names_on_display: true,
      },
    ],
    commander_staff: [
      {
        id: '19960000-0000-4000-9000-000000000001',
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
        user_id: null,
        email: 'cashier@clubjaqk.local',
        display_name: 'Patrick Callahan',
        role: 'cashier',
        is_active: true,
      },
      {
        id: '19960000-0000-4000-9000-000000000003',
        venue_id: JAQK_VENUE_ID,
        user_id: null,
        email: 'floor@clubjaqk.local',
        display_name: 'Lisa Chen',
        role: 'floor',
        is_active: true,
      },
      {
        id: '19960000-0000-4000-9000-000000000004',
        venue_id: JAQK_VENUE_ID,
        user_id: null,
        email: 'dealer1@clubjaqk.local',
        display_name: 'Carlos Mendoza',
        role: 'dealer',
        is_active: true,
      },
      {
        id: '19960000-0000-4000-9000-000000000005',
        venue_id: JAQK_VENUE_ID,
        user_id: null,
        email: 'dealer2@clubjaqk.local',
        display_name: 'Elena Vance',
        role: 'dealer',
        is_active: true,
      },
      {
        id: '19960000-0000-4000-9000-000000000006',
        venue_id: JAQK_VENUE_ID,
        user_id: null,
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
    commander_members: memberIds.map((id, idx) => ({
      id,
      venue_id: JAQK_VENUE_ID,
      member_number: `JAQK-${String(idx + 1).padStart(5, '0')}`,
      first_name: firstNames[idx],
      last_name: lastNames[idx],
      email: `${firstNames[idx].toLowerCase()}.${lastNames[idx].toLowerCase()}@gmail.com`,
      phone: `+1555900${1201 + idx}`,
      membership_tier: idx < 6 ? 'vip' : 'gold',
      membership_status: 'active',
    })),
    commander_games: [],
    commander_seats: [],
    commander_table_seats: [],
    commander_table_sessions: [],
    commander_player_sessions: [],
    commander_waitlist: [],
    commander_tournaments: [],
    commander_tournament_entries: [],
    commander_dealer_rotations: [],
    commander_cash_transactions: [],
  });

  installPinLimiter(harness.db);
  harness.db.users['owner-token'] = REAL_OWNER_USER;
  harness.db.users['demo-token'] = DEMO_USER;
  harness.db.authAdmin.getUserById = async (uid) => {
    if (uid === DEMO_USER.id) return { data: { user: { ...DEMO_USER } }, error: null };
    if (uid === REAL_OWNER_USER.id) return { data: { user: { ...REAL_OWNER_USER } }, error: null };
    return { data: { user: null }, error: { message: 'User not found' } };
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

  routes.tablesById = (await import('../../pages/api/tables/[id]')).default;
  routes.tablesMaintenance = (await import('../../pages/api/tables/maintenance')).default;
  routes.gamesById = (await import('../../pages/api/games/[id]')).default;
  routes.gamesBreak = (await import('../../pages/api/games/[id]/break')).default;
  routes.tournamentsById = (await import('../../pages/api/tournaments/[id]')).default;
  routes.tournamentClock = (await import('../../pages/api/tournaments/[id]/clock')).default;
  routes.membersById = (await import('../../pages/api/members/[id]')).default;
  routes.waitlistById = (await import('../../pages/api/waitlist/[id]')).default;
  const leadMod = await import('../../pages/api/demo/jaqk-onboarding-lead');
  routes.jaqkOnboardingLead = leadMod.default;
  routes.dispatchJaqkHandraiserToWorldHub = leadMod.dispatchJaqkHandraiserToWorldHub;
  routes.liveClock = (await import('../../pages/api/displays/live-clock')).default;
  routes.publicRewards = (await import('../../pages/api/memberships/public-rewards')).default;
  routes.venueOfferings = (await import('../../pages/api/public/venue-offerings')).default;
  routes.venueLiveSnapshot = (await import('../../pages/api/public/venue-live-snapshot')).default;
  routes.embedFeed = (await import('../../pages/api/public/embed-feed')).default;
  routes.rotateQr = (await import('../../pages/api/members/[id]/rotate-qr')).default;
  routes.lawfulErasure = (await import('../../pages/api/compliance/lawful-erasure')).default;
  routes.deviceToken = (await import('../../pages/api/dealer/device-token')).default;
  routes.pauseAll = (await import('../../pages/api/tournaments/pause-all')).default;
  routes.leagueById = (await import('../../pages/api/leagues/[id]/index')).default;
  routes.leagueSeason = (await import('../../pages/api/leagues/[id]/season')).default;
  routes.promotionsById = (await import('../../pages/api/promotions/[id]')).default;
  routes.freerollsById = (await import('../../pages/api/freerolls/[id]/index')).default;
  routes.clockPresets = (await import('../../pages/api/clock-presets')).default;
  routes.dealersById = (await import('../../pages/api/dealers/[id]')).default;
  routes.cashierDrawers = (await import('../../pages/api/cashier/drawers')).default;
  routes.servicesMenu = (await import('../../pages/api/services/menu')).default;
  routes.settings = (await import('../../pages/api/settings')).default;
});

let serialIp = 10;
function nextIpHeaders(extra = {}) {
  serialIp = (serialIp % 230) + 1;
  return { 'x-real-ip': `198.51.100.${serialIp}`, ...extra };
}

beforeEach(() => {
  clearCommanderStaffCacheForTests();
  seedBaseJaqkVenue();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Phase 22 Lane A - 19-Table Enterprise Seeding & Sub-350ms Freshness Gate', () => {
  it('seeds all 19 enterprise modules on venue 1996 and gates checkClubJaqk24x7FloorFreshness on enterprise_modules_need_seed', async () => {
    const nowDate = new Date();
    const nowMs = nowDate.getTime();

    await ensureClubJaqkDemoAccount(harness.client());
    const hb = await runClubJaqk24x7FloorHeartbeat(harness.client(), { now: nowDate });
    expect(hb.ok).toBe(true);
    expect(hb.runningCashGamesCount).toBe(6);
    expect(hb.runningTournamentsCount).toBe(2);

    const t = harness.db.tables;

    // Items #4 & #10: Service Menu (8), Service Requests (5), Reward Store (6)
    const menuItems = (t.commander_service_menu_items || []).filter((r) => r.venue_id === JAQK_VENUE_ID);
    expect(menuItems).toHaveLength(8);
    expect(new Set(menuItems.map((m) => m.category))).toEqual(
      new Set(['Beverages', 'Food', 'Snacks', 'Table Supplies']),
    );
    for (const m of menuItems) {
      expect(m.comp_eligible).toBe(true);
      expect(m.is_available).toBe(true);
      expect(m.price_cents).toBeGreaterThanOrEqual(0);
      expect(m.price_cents).toBeLessThanOrEqual(2400);
    }

    const serviceReqs = (t.commander_service_requests || []).filter((r) => r.venue_id === JAQK_VENUE_ID);
    expect(serviceReqs).toHaveLength(5);
    expect(new Set(serviceReqs.map((r) => r.request_type))).toEqual(
      new Set(['chips', 'drink', 'food', 'table_change', 'other']),
    );
    for (const reqRow of serviceReqs) {
      expect(['pending', 'acknowledged', 'in_progress', 'completed']).toContain(reqRow.status);
      expect([1, 2, 3, 4]).toContain(reqRow.table_number);
    }

    const rewards = (t.commander_reward_store_items || []).filter((r) => r.venue_id === JAQK_VENUE_ID);
    expect(rewards).toHaveLength(6);
    for (const item of rewards) {
      expect(item.cost_points).toBeGreaterThanOrEqual(500);
      expect(item.cost_points).toBeLessThanOrEqual(15000);
      expect(item.stock).toBe(25);
      expect(item.is_active).toBe(true);
      expect(item.name.length).toBeLessThanOrEqual(80);
      expect(item.description.length).toBeLessThanOrEqual(200);
      expect(item.name).not.toMatch(/\b(?:test|sample)\b/i);
    }

    // Item #5: 2 Live 'called' waitlist timers (75s & 140s) + 13+ 'waiting', and Top-6 Dollar Payout Ladders
    const activeWl = (t.commander_waitlist || []).filter(
      (w) => w.venue_id === JAQK_VENUE_ID && ['waiting', 'called'].includes(w.status),
    );
    const calledWl = activeWl.filter((w) => w.status === 'called');
    const waitingWl = activeWl.filter((w) => w.status === 'waiting');
    expect(calledWl).toHaveLength(2);
    expect(waitingWl.length).toBeGreaterThanOrEqual(13);
    const calledAgesSec = calledWl
      .map((w) => Math.round((nowMs - Date.parse(w.last_called_at)) / 1000))
      .sort((a, b) => a - b);
    expect(calledAgesSec).toEqual([75, 140]);
    for (const cRow of calledWl) {
      expect(Date.parse(cRow.call_expires_at)).toBeGreaterThan(nowMs + 10 * 60_000);
    }

    const runningTourneys = (t.commander_tournaments || []).filter(
      (tr) => tr.venue_id === JAQK_VENUE_ID && tr.status === 'running',
    );
    expect(runningTourneys).toHaveLength(2);
    for (const tr of runningTourneys) {
      expect(Array.isArray(tr.payout_structure)).toBe(true);
      expect(tr.payout_structure).toHaveLength(6);
      expect(tr.payout_structure[0].place).toBe(1);
      expect(tr.payout_structure[0].percentage).toBe(35);
      expect(tr.payout_structure.every((p) => Number(p.amount) > 0)).toBe(true);
    }
    expect(buildClubJaqkTop6PayoutStructure(5000)[0]).toEqual({
      place: 1,
      percentage: 35,
      amount: 1750,
    });

    // Item #11: Chip Inventory Racks, 4 VIP Front-Money Accounts + Ledger, 6 Safe Lockers, 6 Player Boxes
    const chipRows = (t.commander_chip_inventory_ledger || []).filter((r) => r.venue_id === JAQK_VENUE_ID);
    expect(chipRows.length).toBeGreaterThanOrEqual(12);
    expect(new Set(chipRows.map((r) => r.location_type))).toEqual(
      new Set(['vault', 'drawer', 'table_tray']),
    );
    for (const cr of chipRows) {
      expect([100, 500, 2500, 10000, 50000]).toContain(cr.denomination_cents);
      expect(cr.delta_count).toBeGreaterThan(0);
      expect(cr.balance_after).toBe(cr.delta_count);
      expect(cr.event_type).toBe('opening_float');
    }

    const fmAccounts = (t.commander_front_money_accounts || []).filter((r) => r.venue_id === JAQK_VENUE_ID);
    expect(fmAccounts).toHaveLength(4);
    expect(new Set(fmAccounts.map((a) => a.member_id)).size).toBe(4);
    for (const acc of fmAccounts) {
      expect(acc.status).toBe('active');
      expect(acc.balance_usd).toBeGreaterThanOrEqual(2500);
      expect(acc.balance_usd).toBeLessThanOrEqual(15000);
    }

    const fmLedger = (t.commander_front_money_ledger || []).filter((r) => r.venue_id === JAQK_VENUE_ID);
    expect(fmLedger.length).toBeGreaterThanOrEqual(8);
    for (const lr of fmLedger) {
      expect(['wire_deposit', 'cash_deposit', 'draw_buyin']).toContain(lr.entry_type);
      expect(lr.source_currency).toBe('USD');
      expect(lr.source_amount).toBeGreaterThan(0);
      expect(lr.usd_amount).toBeGreaterThan(0);
      expect(lr.balance_after_usd).toBeGreaterThanOrEqual(0);
    }

    const lockers = (t.commander_physical_safe_lockers || []).filter((r) => r.venue_id === JAQK_VENUE_ID);
    expect(lockers).toHaveLength(6);
    expect(lockers.filter((l) => l.status === 'assigned')).toHaveLength(4);
    expect(lockers.filter((l) => l.status === 'available')).toHaveLength(2);

    const boxes = (t.commander_player_boxes || []).filter((r) => r.venue_id === JAQK_VENUE_ID);
    expect(boxes).toHaveLength(6);
    expect(boxes.map((b) => b.box_number).sort()).toEqual([
      'BOX-101', 'BOX-102', 'BOX-103', 'BOX-104', 'BOX-105', 'BOX-106',
    ]);

    // Item #12: Live Main-to-Feeder Must-Move Chain (Table 2 -> Table 1) & 2 Interest Pools
    const table1 = t.commander_tables.find((tb) => tb.venue_id === JAQK_VENUE_ID && tb.table_number === 1);
    const table2 = t.commander_tables.find((tb) => tb.venue_id === JAQK_VENUE_ID && tb.table_number === 2);
    const g1 = t.commander_games.find((g) => g.table_id === table1.id && g.status === 'running');
    const g2 = t.commander_games.find((g) => g.table_id === table2.id && g.status === 'running');
    expect(g2.is_must_move).toBe(true);
    expect(g2.parent_game_id).toBe(g1.id);
    expect(g2.game_type).toBe(g1.game_type);
    expect(g2.stakes).toBe(g1.stakes);

    const mmQueue = (t.commander_must_move_queue || []).filter((q) => q.venue_id === JAQK_VENUE_ID);
    expect(mmQueue).toHaveLength(4);
    expect(mmQueue.map((q) => q.must_move_order)).toEqual([1, 2, 3, 4]);
    expect(mmQueue.every((q) => q.from_table_number === 2 && q.to_table_number === 1 && q.status === 'queued')).toBe(true);

    const pools = (t.commander_game_interest_pools || []).filter((p) => p.venue_id === JAQK_VENUE_ID);
    expect(pools).toHaveLength(2);
    const ploPool = pools.find((p) => p.game_type === 'PLO' && p.stakes === '5/10/25');
    const mixedPool = pools.find((p) => p.game_type === 'Mixed' && p.stakes === '20/40');
    expect(ploPool).toBeTruthy();
    expect(mixedPool).toBeTruthy();
    const comms = t.commander_game_interest_commitments || [];
    expect(comms.filter((c) => c.pool_id === ploPool.id && c.status === 'interested')).toHaveLength(6);
    expect(comms.filter((c) => c.pool_id === mixedPool.id && c.status === 'interested')).toHaveLength(5);

    // Item #13: 3 Wall-Clock Presets & 8 Verified Reputation Reviews
    const presets = (t.commander_clock_presets || []).filter((p) => p.venue_id === JAQK_VENUE_ID);
    expect(presets).toHaveLength(3);
    expect(presets.filter((p) => p.is_default === true)).toHaveLength(1);
    expect(presets.map((p) => p.name).sort()).toEqual([
      'Bounty High-Contrast',
      'Championship Cobalt',
      'Final Table Broadcast',
    ]);

    const reviews = (t.commander_venue_reviews || []).filter((r) => r.venue_id === JAQK_VENUE_ID);
    expect(reviews).toHaveLength(8);
    for (const rv of reviews) {
      expect([4, 5]).toContain(rv.overall_rating);
      expect(rv.is_verified).toBe(true);
      expect(rv.is_published).toBe(true);
      expect(`${rv.title} ${rv.content} ${rv.venue_response}`).not.toMatch(/\b(?:test|sample)\b/i);
    }

    // Item #17: 3 Dealer Toke Settlements, 2 Reconciled Blind Shift Counts, 1 Title-31 CTR Filing
    const tokes = (t.commander_dealer_toke_settlements || []).filter((r) => r.venue_id === JAQK_VENUE_ID);
    expect(tokes).toHaveLength(3);
    for (const tk of tokes) {
      expect(['cash_chip_tipout', 'tournament_toke_pool']).toContain(tk.settlement_type);
      expect(['cash', 'chip_exchange']).toContain(tk.payment_method);
      expect(tk.downs_dealt).toBeGreaterThanOrEqual(8);
      expect(tk.downs_dealt).toBeLessThanOrEqual(12);
      expect(tk.gross_amount_cents).toBeGreaterThanOrEqual(28000);
      expect(tk.gross_amount_cents).toBeLessThanOrEqual(46000);
    }

    const blinds = (t.commander_shift_blind_counts || []).filter((r) => r.venue_id === JAQK_VENUE_ID);
    expect(blinds).toHaveLength(2);
    for (const bc of blinds) {
      expect(bc.status).toBe('attested');
      expect(bc.variance_cents).toBe(0);
      expect(bc.attestation_hash).toMatch(/^[a-f0-9]{64}$/);
    }

    const ctrs = (t.commander_ctr_filings || []).filter((r) => r.venue_id === JAQK_VENUE_ID);
    expect(ctrs).toHaveLength(2);
    const filedCtr = ctrs.find((c) => c.player_key === 'member:jaqk-vip-01');
    const unfiledCtr = ctrs.find((c) => c.player_key === 'member:jaqk-vip-02');
    expect(filedCtr).toMatchObject({
      player_key: 'member:jaqk-vip-01',
      total_cash_in: 12500,
      total_cash_out: 4200,
      bsa_id: 'BSA-1996-20270101-01',
    });
    expect(unfiledCtr).toMatchObject({
      player_key: 'member:jaqk-vip-02',
      total_cash_in: 11800,
      total_cash_out: 0,
      filed_at: null,
      bsa_id: null,
    });
    // Generated column `due_date` (`GENERATED ALWAYS AS (business_date + 15) STORED`) must NEVER be written
    for (const c of ctrs) {
      expect(Object.prototype.hasOwnProperty.call(c, 'due_date')).toBe(false);
    }

    // Phase 23 #264, #265, #266, #267 enterprise parity checks
    const repRows = (t.commander_player_reputation || []).filter((r) => r.venue_id === JAQK_VENUE_ID);
    expect(repRows).toHaveLength(8);
    expect(repRows.every((r) => r.reviewer_type === 'staff' && r.reliability === 5 && r.context === 'cash_game')).toBe(true);

    const rewardRules = (t.commander_venue_reward_rules || []).find((r) => Number(r.venue_id) === JAQK_VENUE_ID);
    expect(rewardRules).toMatchObject({
      venue_id: JAQK_VENUE_ID,
      enabled: true,
      store_enabled: true,
      publish_on_public_page: true,
      program_name: 'Club JAQK Players Club',
      points_per_hour: 15,
      points_per_tournament: 50,
      gold_points: 150,
      platinum_points: 500,
      vip_points: 1200,
      tier5_points: 2500,
      changed_via: 'loyalty',
    });

    // #266: Table 1 capped at <= 8/9 seats (Seat 9 open for Ready Move), zero 1/3 waitlist rows, 2 table_change_queue entries
    expect(g1.current_players).toBeLessThanOrEqual(8);
    expect(table1.occupied_seats).toBeLessThanOrEqual(8);
    const t1Seats = (t.commander_table_seats || []).filter(
      (s) => s.venue_id === JAQK_VENUE_ID && s.table_number === 1 && s.status === 'occupied',
    );
    expect(t1Seats.length).toBeLessThanOrEqual(8);
    expect(activeWl.some((w) => String(w.stakes) === '1/3')).toBe(false);

    const settingsRow = (t.commander_venue_settings || []).find((s) => s.venue_id === JAQK_VENUE_ID);
    const tcq = settingsRow?.desk_customization?.table_change_queue || [];
    expect(tcq.filter((r) => r.status === 'waiting')).toHaveLength(2);
    expect(settingsRow?.desk_customization?.tc_config?.vault_state?.cash_bills_usd).toBe(125000);
    expect(settingsRow?.desk_customization?.tc_config?.player_markers).toHaveLength(2);
    expect(settingsRow?.desk_customization?.tc_config?.chip_fills).toHaveLength(2);

    // #267: 3 chip runner tickets (requested, picked_up, delivered), KDS 'preparing', toke 'badge', 2x $5,900 CTR cage rows
    const runnerTickets = (t.commander_chip_runner_tickets || []).filter((r) => r.venue_id === JAQK_VENUE_ID);
    expect(runnerTickets).toHaveLength(3);
    expect(new Set(runnerTickets.map((r) => r.status))).toEqual(
      new Set(['requested', 'picked_up', 'delivered']),
    );
    const foodReq = serviceReqs.find((r) => r.request_type === 'food');
    expect(foodReq.kds_status).toBe('preparing');
    expect(tokes.every((tk) => tk.dealer_ack_method === 'badge')).toBe(true);
    const ctrBuyIns = (t.commander_cash_transactions || []).filter(
      (tx) => tx.venue_id === JAQK_VENUE_ID && tx.type === 'buy_in' && Number(tx.amount) === 5900,
    );
    expect(ctrBuyIns).toHaveLength(2);
    expect(ctrBuyIns.every((tx) => /\[MEMBER:/i.test(String(tx.notes || '')))).toBe(true);

    // Item #18: Full-Pit iPad Fleet Hardware Telemetry & Freshness Gate
    const hw = (t.commander_hardware_telemetry || []).filter((r) => r.venue_id === JAQK_VENUE_ID);
    expect(hw.length).toBeGreaterThanOrEqual(20);
    for (const tableNum of [1, 2, 3, 4, 5, 6, 15, 16, 17]) {
      expect(hw.some((d) => d.device_key === `table-tablet-1996-t${tableNum}` && d.device_type === 'table_tablet')).toBe(true);
      expect(hw.some((d) => d.device_key === `dealer-tablet-1996-t${tableNum}` && d.device_type === 'dealer_tablet')).toBe(true);
    }
    expect(hw.some((d) => d.device_key === 'kiosk-1996-lobby' && d.device_type === 'kiosk')).toBe(true);
    expect(hw.some((d) => d.device_type === 'tv_display')).toBe(false);
    expect(
      hw.some(
        (d) => d.device_key === 'printer-1996-cage' && d.device_type === 'thermal_printer' && d.printer_status === 'ready',
      ),
    ).toBe(true);

    // Freshness probe succeeds with fastPath: true when all enterprise tables exist
    const freshCheck = await checkClubJaqk24x7FloorFreshness(harness.client(), { nowMs });
    expect(freshCheck.fresh).toBe(true);
    expect(freshCheck.floor.fastPath).toBe(true);

    // Clearing any of service menu, reward store, hardware telemetry, or CTR filings triggers enterprise_modules_need_seed
    const savedRewards = [...t.commander_reward_store_items];
    t.commander_reward_store_items = [];
    const staleRewards = await checkClubJaqk24x7FloorFreshness(harness.client(), { nowMs });
    expect(staleRewards).toEqual({ fresh: false, reason: 'enterprise_modules_need_seed' });
    t.commander_reward_store_items = savedRewards;

    const savedHw = [...t.commander_hardware_telemetry];
    t.commander_hardware_telemetry = savedHw.slice(0, 4);
    const staleHw = await checkClubJaqk24x7FloorFreshness(harness.client(), { nowMs });
    expect(staleHw).toEqual({ fresh: false, reason: 'enterprise_modules_need_seed' });
    t.commander_hardware_telemetry = savedHw;

    const savedCtrs = [...t.commander_ctr_filings];
    t.commander_ctr_filings = [];
    const staleCtrs = await checkClubJaqk24x7FloorFreshness(harness.client(), { nowMs });
    expect(staleCtrs).toEqual({ fresh: false, reason: 'enterprise_modules_need_seed' });
    t.commander_ctr_filings = savedCtrs;

    const savedRep = [...t.commander_player_reputation];
    t.commander_player_reputation = [];
    const staleRep = await checkClubJaqk24x7FloorFreshness(harness.client(), { nowMs });
    expect(staleRep).toEqual({ fresh: false, reason: 'enterprise_modules_need_seed' });
    t.commander_player_reputation = savedRep;

    const savedRules = [...t.commander_venue_reward_rules];
    t.commander_venue_reward_rules = [{ ...savedRules[0], enabled: false }];
    const staleRules = await checkClubJaqk24x7FloorFreshness(harness.client(), { nowMs });
    expect(staleRules).toEqual({ fresh: false, reason: 'enterprise_modules_need_seed' });
    t.commander_venue_reward_rules = savedRules;
  });

  it('contains zero emoji pictographs and zero synthetic Test/Sample labels in new enterprise files', () => {
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
    for (const rel of [
      'src/lib/commander/clubJaqkDemoEnterpriseModules.js',
      'pages/api/demo/jaqk-onboarding-lead.js',
    ]) {
      const src = readFileSync(join(ROOT, rel), 'utf8');
      expect(emojiRe.test(src), `${rel} must contain zero emojis`).toBe(false);
      expect(/[\u2013\u2014]/.test(src), `${rel} must contain zero en/em dashes`).toBe(false);
    }
  });
});

describe('Phase 22 Lane A - Item #14 Multi-Visitor Destructive Floor Teardown Shield', () => {
  it('enforces strict demo-only actor & venue-1996 scoping while guaranteeing Dan owner immunity', () => {
    const demoStaff = {
      id: 'demo-staff-1',
      venue_id: 1996,
      email: 'demo@clubjaqk.com',
      display_name: 'Marcus Sterling',
      role: 'manager',
      is_demo: true,
    };
    const ownerStaff = {
      id: '19960000-0000-4000-9000-000000000001',
      user_id: REAL_OWNER_USER.id,
      venue_id: 1996,
      email: REAL_OWNER_USER.email,
      display_name: 'Dan Bekavac',
      role: 'owner',
    };

    expect(isClubJaqkProtectedDemoMutation({}, demoStaff, 1996)).toBe(true);
    expect(isClubJaqkProtectedDemoMutation({}, demoStaff, 777)).toBe(false);
    expect(isClubJaqkProtectedDemoMutation({}, ownerStaff, 1996)).toBe(false);
    expect(
      isClubJaqkProtectedDemoMutation(
        {},
        { ...demoStaff, user_id: REAL_OWNER_USER.id },
        1996,
      ),
    ).toBe(false);
    expect(
      isClubJaqkProtectedDemoMutation(
        {},
        { ...demoStaff, email: REAL_OWNER_USER.email },
        1996,
      ),
    ).toBe(false);
  });

  it('blocks canonical table/tournament/member DELETEs (403), simulates canonical game/table/tournament teardown (200 dry_run), and permits extra 7th game & 21st table cleanup', async () => {
    const ensured = await ensureClubJaqkDemoAccount(harness.client());
    await runClubJaqk24x7FloorHeartbeat(harness.client(), { now: new Date() });

    const demoToken = signStaffSession({
      id: ensured.staff.id,
      user_id: DEMO_USER.id,
      venue_id: JAQK_VENUE_ID,
      role: 'manager',
      email: JAQK_DEMO_EMAIL,
      display_name: JAQK_DEMO_DISPLAY_NAME,
      is_demo: true,
    });
    const demoHeaders = () =>
      nextIpHeaders({
        'x-staff-session': JSON.stringify(demoToken),
        authorization: 'Bearer demo-token',
      });

    const idleCanonicalTable = harness.db.tables.commander_tables.find(
      (t) => t.venue_id === JAQK_VENUE_ID && t.table_number <= 20 && t.status === 'available',
    );
    const activeCanonicalTable = harness.db.tables.commander_tables.find(
      (t) => t.venue_id === JAQK_VENUE_ID && t.table_number === 1,
    );
    const runningGame = harness.db.tables.commander_games.find(
      (g) => g.venue_id === JAQK_VENUE_ID && g.status === 'running',
    );
    const runningTourney = harness.db.tables.commander_tournaments.find(
      (t) => t.venue_id === JAQK_VENUE_ID && t.status === 'running',
    );
    const targetMember = harness.db.tables.commander_members.find(
      (m) => m.venue_id === JAQK_VENUE_ID,
    );
    const calledWaitlist = harness.db.tables.commander_waitlist.find(
      (w) => w.venue_id === JAQK_VENUE_ID && w.status === 'called',
    );

    // 1. Block DELETE on canonical commander_tables (<= 20), commander_tournaments, commander_members
    const delTableRes = await call(routes.tablesById, {
      method: 'DELETE',
      headers: demoHeaders(),
      query: { id: idleCanonicalTable.id },
    });
    expect(delTableRes.statusCode).toBe(403);
    expect(delTableRes.body).toMatchObject({ success: false, demo_protected: true });
    expect(harness.db.tables.commander_tables.some((t) => t.id === idleCanonicalTable.id)).toBe(true);

    const delTourneyRes = await call(routes.tournamentsById, {
      method: 'DELETE',
      headers: demoHeaders(),
      query: { id: runningTourney.id },
    });
    expect(delTourneyRes.statusCode).toBe(403);
    expect(delTourneyRes.body).toMatchObject({ success: false, demo_protected: true });
    expect(
      harness.db.tables.commander_tournaments.find((t) => t.id === runningTourney.id).status,
    ).toBe('running');

    const delMemberRes = await call(routes.membersById, {
      method: 'DELETE',
      headers: demoHeaders(),
      query: { id: targetMember.id },
    });
    expect(delMemberRes.statusCode).toBe(403);
    expect(delMemberRes.body).toMatchObject({ success: false, demo_protected: true });
    expect(
      harness.db.tables.commander_members.find((m) => m.id === targetMember.id).membership_status,
    ).toBe('active');

    // 2. Non-destructive 200 dry-run simulation on closing canonical cash game (6 running)
    const closeGameRes = await call(routes.gamesById, {
      method: 'PATCH',
      headers: demoHeaders(),
      query: { id: runningGame.id },
      body: { status: 'closed' },
    });
    expect(closeGameRes.statusCode).toBe(200);
    expect(closeGameRes.body).toMatchObject({
      success: true,
      data: {
        dry_run: true,
        demo_protected: true,
        message: JAQK_SANDBOX_DRY_RUN_MESSAGE,
      },
    });
    expect(
      harness.db.tables.commander_games.filter((g) => g.venue_id === JAQK_VENUE_ID && g.status === 'running'),
    ).toHaveLength(6);

    // 3. Non-destructive 200 dry-run simulation on setting active canonical table <= 20 to available/maintenance
    const patchTableAvailRes = await call(routes.tablesById, {
      method: 'PATCH',
      headers: demoHeaders(),
      query: { id: activeCanonicalTable.id },
      body: { status: 'available' },
    });
    expect(patchTableAvailRes.statusCode).toBe(200);
    expect(patchTableAvailRes.body.data).toMatchObject({
      dry_run: true,
      demo_protected: true,
      message: JAQK_SANDBOX_DRY_RUN_MESSAGE,
    });
    expect(
      harness.db.tables.commander_tables.find((t) => t.id === activeCanonicalTable.id).status,
    ).toBe('in_use');

    // 4. Non-destructive 200 dry-run simulation on completing/cancelling canonical running tournament (2 running)
    const completeTourneyRes = await call(routes.tournamentsById, {
      method: 'PATCH',
      headers: demoHeaders(),
      query: { id: runningTourney.id },
      body: { status: 'completed' },
    });
    expect(completeTourneyRes.statusCode).toBe(200);
    expect(completeTourneyRes.body.data).toMatchObject({
      dry_run: true,
      demo_protected: true,
      message: JAQK_SANDBOX_DRY_RUN_MESSAGE,
    });

    const endClockRes = await call(routes.tournamentClock, {
      method: 'POST',
      headers: demoHeaders(),
      query: { id: runningTourney.id },
      body: { action: 'end' },
    });
    expect(endClockRes.statusCode).toBe(200);
    expect(endClockRes.body.data).toMatchObject({
      dry_run: true,
      demo_protected: true,
      message: JAQK_SANDBOX_DRY_RUN_MESSAGE,
    });
    expect(
      harness.db.tables.commander_tournaments.find((t) => t.id === runningTourney.id).status,
    ).toBe('running');

    // 5. Non-destructive 200 dry-run simulation on removing canonical called waitlist row
    const delWaitlistRes = await call(routes.waitlistById, {
      method: 'DELETE',
      headers: demoHeaders(),
      query: { id: calledWaitlist.id },
    });
    expect(delWaitlistRes.statusCode).toBe(200);
    expect(delWaitlistRes.body.data).toMatchObject({
      dry_run: true,
      demo_protected: true,
    });
    expect(
      harness.db.tables.commander_waitlist.find((w) => w.id === calledWaitlist.id).status,
    ).toBe('called');

    // 6. Visitor-created EXTRA 21st table CAN be deleted, and EXTRA 7th cash game passes the shield!
    const extraTableId = '19960000-0000-4000-9200-000000000021';
    harness.db.tables.commander_tables.push({
      id: extraTableId,
      venue_id: JAQK_VENUE_ID,
      table_number: 21,
      table_name: 'Table 21',
      max_seats: 9,
      status: 'available',
      mode: 'cash',
      current_game_id: null,
    });
    const delExtraTableRes = await call(routes.tablesById, {
      method: 'DELETE',
      headers: demoHeaders(),
      query: { id: extraTableId },
    });
    expect(delExtraTableRes.statusCode).toBe(200);
    expect(delExtraTableRes.body.data?.demo_protected).toBeUndefined();
    expect(harness.db.tables.commander_tables.some((t) => t.id === extraTableId)).toBe(false);

    const extraGameId = '19960000-0000-4000-9300-000000000007';
    harness.db.rpcHandlers.commander_floor_close_cash = ({ p_game }) => {
      const g = harness.db.tables.commander_games.find((r) => r.id === p_game);
      if (g) g.status = 'closed';
      return { data: { ...g, status: 'closed' }, error: null };
    };
    harness.db.tables.commander_games.push({
      id: extraGameId,
      venue_id: JAQK_VENUE_ID,
      table_id: idleCanonicalTable.id,
      game_type: 'nlh',
      stakes: '1/2',
      status: 'running',
      current_players: 0,
      max_players: 9,
    });
    const closeExtraGameRes = await call(routes.gamesById, {
      method: 'DELETE',
      headers: demoHeaders(),
      query: { id: extraGameId },
    });
    expect(closeExtraGameRes.statusCode).toBe(200);
    expect(closeExtraGameRes.body.data?.demo_protected).toBeUndefined();
    expect(harness.db.tables.commander_games.find((g) => g.id === extraGameId).status).toBe('closed');
  });
});

describe('Phase 22 Lane A - Item #7 POST /api/demo/jaqk-onboarding-lead', () => {
  it('validates venue_name, rejects demo@clubjaqk.com and 555900* phones, persists commander_onboarding_leads, bridges to World Hub with fault isolation, and returns register_href', async () => {
    const hubCalls = [];
    vi.stubGlobal('fetch', async (url, init) => {
      hubCalls.push({ url, body: JSON.parse(init.body) });
      return { ok: true, json: async () => ({ ok: true }) };
    });

    // Reject GET (405)
    const getRes = await call(routes.jaqkOnboardingLead, {
      method: 'GET',
      headers: nextIpHeaders(),
    });
    expect(getRes.statusCode).toBe(405);

    // Reject demo@clubjaqk.com (400)
    const demoEmailRes = await call(routes.jaqkOnboardingLead, {
      method: 'POST',
      headers: nextIpHeaders(),
      body: { venue_name: 'Lone Star Social Club', email: 'demo@clubjaqk.com' },
    });
    expect(demoEmailRes.statusCode).toBe(400);

    // Reject quarantined 555900* phone (400)
    const demoPhoneRes = await call(routes.jaqkOnboardingLead, {
      method: 'POST',
      headers: nextIpHeaders(),
      body: { venue_name: 'Lone Star Social Club', phone: '+15559001234' },
    });
    expect(demoPhoneRes.statusCode).toBe(400);

    // Valid email lead with defaults + outreach cookie
    const okEmailRes = await call(routes.jaqkOnboardingLead, {
      method: 'POST',
      headers: nextIpHeaders({ cookie: 'sp_jaqk_outreach=ao_19960000abcdef1234567890' }),
      body: {
        venue_name: 'Lone Star Social Club',
        email: 'gm@lonestarpoker.com',
        role_persona: 'gm',
        explored_surfaces: ['tables', 'waitlist', 'cashier'],
      },
    });
    expect(okEmailRes.statusCode).toBe(200);
    expect(okEmailRes.body.ok).toBe(true);
    expect(okEmailRes.body.lead_id).toBeTruthy();
    expect(okEmailRes.body.register_href).toContain('/commander/register?');
    expect(okEmailRes.body.register_href).toContain('tier=club');
    expect(okEmailRes.body.register_href).toContain('org=Lone+Star+Social+Club');
    expect(okEmailRes.body.register_href).not.toContain('city=');
    expect(okEmailRes.body.register_href).not.toContain('state=');
    expect(okEmailRes.body.register_href).not.toContain('tables=');

    const storedLeads = harness.db.tables.commander_onboarding_leads || [];
    expect(storedLeads).toHaveLength(1);
    expect(storedLeads[0]).toMatchObject({
      venue_name: 'Lone Star Social Club',
      contact_name: 'Club Manager',
      email: 'gm@lonestarpoker.com',
      city: '',
      state: '',
      table_count: null,
      status: 'demo_completed',
      source: 'jaqk_live_demo',
      utm_source: 'club_jaqk_24x7',
    });
    expect(storedLeads[0].notes).toContain('Persona: gm');
    expect(storedLeads[0].notes).toContain('tables, waitlist, cashier');

    expect(hubCalls).toHaveLength(1);
    expect(hubCalls[0].url).toBe('https://smarter.poker/api/growth/capture');
    expect(hubCalls[0].body).toMatchObject({
      action: 'capture_jaqk_demo_handraiser',
      venueName: 'Lone Star Social Club',
      contactName: 'Club Manager',
      email: 'gm@lonestarpoker.com',
      city: null,
      state: null,
      tableCount: null,
      rolePersona: 'gm',
      outreachToken: 'ao_19960000abcdef1234567890',
    });

    // Phone-only submission + upstream World Hub timeout fault isolation (never fails response, zero PII logged)
    const warnSpy = vi.spyOn(console, 'warn');
    vi.stubGlobal('fetch', async () => {
      throw new Error('AbortError: Upstream Timed Out');
    });

    const okPhoneRes = await call(routes.jaqkOnboardingLead, {
      method: 'POST',
      headers: nextIpHeaders(),
      body: {
        venue_name: 'Dallas High-Limit Room',
        contact_name: 'Jordan Vance',
        phone: '+15126409821',
        city: 'Dallas',
        state: 'tx',
        table_count: '18',
      },
    });
    expect(okPhoneRes.statusCode).toBe(200);
    expect(okPhoneRes.body.ok).toBe(true);
    expect(okPhoneRes.body.register_href).toContain('org=Dallas+High-Limit+Room');
    expect(okPhoneRes.body.register_href).toContain('city=Dallas');
    expect(okPhoneRes.body.register_href).toContain('tables=18');
    expect(harness.db.tables.commander_onboarding_leads).toHaveLength(2);
    expect(warnSpy).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
  });
});

describe('Phase 22 Lane A - Item #8 First-Load JS Bundle Decompression Contracts', () => {
  it('defers non-first-paint modules across /commander/dashboard, /commander/tables, and /commander/waitlist/desk without adding webpack runtime chunks or breaking UI labels', () => {
    const dashSrc = readFileSync(join(ROOT, 'pages/commander/dashboard.js'), 'utf8');
    expect(dashSrc).not.toMatch(/^import\s+\{[^}]*busEmit[^}]*\}\s+from\s+['"][^'"]*EventBus['"]/m);
    expect(dashSrc).toContain("import('../../src/engine/EventBus')");
    expect(dashSrc).toContain('module.DashboardSidebar');
    expect(dashSrc).toContain('module.DashboardSearchResults');

    const tablesSrc = readFileSync(join(ROOT, 'pages/commander/tables.js'), 'utf8');
    expect(tablesSrc).toContain('loadCommanderTablesRoom');
    expect(tablesSrc).not.toMatch(/^import\s+InlineStyle\s+from/m);

    const deskSrc = readFileSync(join(ROOT, 'pages/commander/waitlist/desk.js'), 'utf8');
    expect(deskSrc).toContain('const { saveDeskCustomizationAction } = await gameTools()');
    expect(deskSrc).toContain('const { openWaitlistGameAction } = await gameTools()');

    const appSrc = readFileSync(join(ROOT, 'pages/_app.js'), 'utf8');
    expect(appSrc).toContain('/[?&]demo=jaqk(?:&|$)/i.test(window.location.search)');
    expect(appSrc).toContain('window.sessionStorage.jaqk_dl = JSON.stringify(');
    expect(appSrc).toContain("window.localStorage.removeItem('commander_kiosk_locked')");
    expect(appSrc).toMatch(/&& !isPublicScreenRoute\(router\.pathname\)/);
    expect(appSrc).toContain('shouldMountPowerHost(router.pathname)');
    expect(appSrc).toMatch(/shouldMountVenuePush\(router\.pathname\) && <VenuePushBridge \/>/);
    expect(appSrc).toContain('useEffect(() => installAuthFlowMonitor(), []);');
  });
});

describe('Phase 23 Lane 1 - #260, #261, #266, #268 & #269 Forensic Hardening', () => {
  it('#260: serves single-venue Club JAQK (venue_id = 1996, is_active = false, is_suppressed = true) on live-clock, public-rewards, venue-offerings, venue-live-snapshot, and embed-feed while keeping suppressed non-1996 & merged alias venues 404', async () => {
    await ensureClubJaqkDemoAccount(harness.client());
    await runClubJaqk24x7FloorHeartbeat(harness.client(), { now: new Date() });

    // Match live production Postgres row on poker_venues.id = 1996 (suppressed from multi-venue PNM directories)
    const jaqkVenue = harness.db.tables.poker_venues.find((v) => v.id === JAQK_VENUE_ID);
    jaqkVenue.is_active = false;
    jaqkVenue.is_suppressed = true;
    jaqkVenue.canonical_venue_id = null;

    harness.db.tables.poker_venues.push({
      id: 888,
      name: 'Suppressed Other Room',
      city: 'Dallas',
      state: 'TX',
      is_active: false,
      is_suppressed: true,
      canonical_venue_id: null,
    });

    const clock1996 = await call(routes.liveClock, {
      method: 'GET',
      headers: nextIpHeaders(),
      query: { venue_id: '1996' },
    });
    expect(clock1996.statusCode).toBe(200);
    expect(clock1996.body.success).toBe(true);
    expect(clock1996.body.data.active_tournament).toBeTruthy();

    const rewards1996 = await call(routes.publicRewards, {
      method: 'GET',
      headers: nextIpHeaders(),
      query: { venue_id: '1996' },
    });
    expect(rewards1996.statusCode).toBe(200);
    expect(rewards1996.body.data.enabled).toBe(true);
    expect(rewards1996.body.data.ladder?.program_name).toBe('Club JAQK Players Club');

    const offerings1996 = await call(routes.venueOfferings, {
      method: 'GET',
      headers: nextIpHeaders(),
      query: { venue_id: '1996' },
    });
    expect(offerings1996.statusCode).toBe(200);
    expect(offerings1996.body.data.earned_rewards_published).toBe(true);

    const snap1996 = await call(routes.venueLiveSnapshot, {
      method: 'GET',
      headers: nextIpHeaders(),
      query: { venue_id: '1996' },
    });
    expect(snap1996.statusCode).toBe(200);
    expect(snap1996.body.success).toBe(true);

    const embed1996 = await call(routes.embedFeed, {
      method: 'GET',
      headers: nextIpHeaders(),
      query: { venue_id: '1996' },
    });
    expect(embed1996.statusCode).toBe(200);
    expect(embed1996.body.success).toBe(true);

    // Non-1996 suppressed venue MUST still return 404 across all single-venue endpoints
    for (const handler of [
      routes.liveClock,
      routes.publicRewards,
      routes.venueOfferings,
      routes.venueLiveSnapshot,
      routes.embedFeed,
    ]) {
      const suppressedRes = await call(handler, {
        method: 'GET',
        headers: nextIpHeaders(),
        query: { venue_id: '888' },
      });
      expect(suppressedRes.statusCode).toBe(404);
    }

    // If canonical_venue_id is set (merged alias), even id=1996 returns 404
    jaqkVenue.canonical_venue_id = 1828;
    const aliasOfferings = await call(routes.venueOfferings, {
      method: 'GET',
      headers: nextIpHeaders(),
      query: { venue_id: '1996' },
    });
    expect(aliasOfferings.statusCode).toBe(404);
  });

  it('#261: jaqk-onboarding-lead forwards vertical to World Hub and appends phone, venue_id (!== 1996), and tier=charity on register_href', async () => {
    const hubBodies = [];
    vi.stubGlobal('fetch', async (_url, init) => {
      hubBodies.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true }) };
    });

    const charityRes = await call(routes.jaqkOnboardingLead, {
      method: 'POST',
      headers: nextIpHeaders(),
      body: {
        venue_name: 'Rockford Lions Charity Poker',
        email: 'director@rockfordlions.org',
        phone: '+13126408899',
        city: 'Rockford',
        state: 'IL',
        table_count: '8',
        venue_id: 2450,
        vertical: 'charities',
        role_persona: 'td',
      },
    });
    expect(charityRes.statusCode).toBe(200);
    expect(charityRes.body.register_href).toContain('tier=charity');
    expect(charityRes.body.register_href).toContain('vertical=charity');
    expect(charityRes.body.register_href).toContain('venue_id=2450');
    expect(charityRes.body.register_href).toContain('phone=%2B13126408899');
    expect(charityRes.body.register_href).toContain('city=Rockford');
    expect(charityRes.body.register_href).toContain('state=IL');
    expect(charityRes.body.register_href).toContain('tables=8');
    expect(hubBodies[0]).toMatchObject({
      vertical: 'charities',
      city: 'Rockford',
      state: 'IL',
      tableCount: '8',
    });

    // venue_id = 1996 MUST never leak onto register_href
    const selfJaqkVidRes = await call(routes.jaqkOnboardingLead, {
      method: 'POST',
      headers: nextIpHeaders(),
      body: {
        venue_name: 'Metro Card Club',
        email: 'owner@metrocardclub.com',
        venue_id: 1996,
      },
    });
    expect(selfJaqkVidRes.statusCode).toBe(200);
    expect(selfJaqkVidRes.body.register_href).not.toContain('venue_id=');
    vi.unstubAllGlobals();
  });

  it('#266 & #268: heals legacy 1/3 waitlist rows to 1/2 during heartbeat and strips [REVOKED_QR:...] tags + previous_qr_codes on JAQK-00001..00003', async () => {
    await ensureClubJaqkDemoAccount(harness.client());
    const card1 = harness.db.tables.commander_members.find((m) => m.member_number === 'JAQK-00001');
    card1.qr_code = 'CMD-1996-POISONED99';
    card1.membership_status = 'suspended';
    card1.notes = 'VIP Regular [REVOKED_QR:CMD-1996-JAQK00001]';
    card1.previous_qr_codes = ['CMD-1996-JAQK00001'];

    harness.db.tables.commander_waitlist.push({
      id: 'wl-legacy-13',
      venue_id: JAQK_VENUE_ID,
      game_type: 'nlh',
      stakes: '1/3',
      player_name: 'Samantha Reyes',
      player_phone: '+15559001002',
      position: 1,
      status: 'waiting',
      created_at: new Date().toISOString(),
    });

    await purgeSyntheticClubJaqkRecords(harness.client(), JAQK_VENUE_ID);
    const healedCard1 = harness.db.tables.commander_members.find((m) => m.member_number === 'JAQK-00001');
    expect(healedCard1.qr_code).toBe('CMD-1996-JAQK00001');
    expect(healedCard1.membership_status).toBe('active');
    expect(healedCard1.notes).toBe('VIP Regular');
    expect(healedCard1.previous_qr_codes).toEqual([]);

    await runClubJaqk24x7FloorHeartbeat(harness.client(), { now: new Date() });
    const healedWl = harness.db.tables.commander_waitlist.find((w) => w.id === 'wl-legacy-13');
    expect(healedWl.stakes).toBe('1/2');
  });

  it('#268 & #269: shields all 13 destructive member/floor/cage/promo/league/device/settings branches on venue 1996 for demo actors while preserving Dan owner & non-1996 venue immunity', async () => {
    const ensured = await ensureClubJaqkDemoAccount(harness.client());
    await runClubJaqk24x7FloorHeartbeat(harness.client(), { now: new Date() });

    const demoToken = signStaffSession({
      id: ensured.staff.id,
      user_id: DEMO_USER.id,
      venue_id: JAQK_VENUE_ID,
      role: 'manager',
      email: JAQK_DEMO_EMAIL,
      display_name: JAQK_DEMO_DISPLAY_NAME,
      is_demo: true,
    });
    const demoOwnerRoleToken = signStaffSession({
      id: ensured.staff.id,
      user_id: DEMO_USER.id,
      venue_id: JAQK_VENUE_ID,
      role: 'owner',
      email: JAQK_DEMO_EMAIL,
      display_name: JAQK_DEMO_DISPLAY_NAME,
      is_demo: true,
    });
    const realOwnerToken = signStaffSession({
      id: '19960000-0000-4000-9000-000000000001',
      user_id: REAL_OWNER_USER.id,
      venue_id: JAQK_VENUE_ID,
      role: 'owner',
      email: REAL_OWNER_USER.email,
      display_name: 'Dan Bekavac',
    });

    const demoHeaders = () =>
      nextIpHeaders({
        'x-staff-session': JSON.stringify(demoToken),
        authorization: 'Bearer demo-token',
      });
    const demoOwnerHeaders = () =>
      nextIpHeaders({
        'x-staff-session': JSON.stringify(demoOwnerRoleToken),
        authorization: 'Bearer demo-token',
      });
    const realOwnerHeaders = () =>
      nextIpHeaders({
        'x-staff-session': JSON.stringify(realOwnerToken),
        authorization: 'Bearer owner-token',
      });

    const card1 = harness.db.tables.commander_members.find((m) => m.member_number === 'JAQK-00001');
    const promo = harness.db.tables.commander_promotions.find((p) => p.venue_id === JAQK_VENUE_ID);
    const preset = harness.db.tables.commander_clock_presets.find((p) => p.venue_id === JAQK_VENUE_ID);
    const dealer = harness.db.tables.commander_dealers.find((d) => d.venue_id === JAQK_VENUE_ID);
    const menuItem = harness.db.tables.commander_service_menu_items.find((m) => m.venue_id === JAQK_VENUE_ID);

    const leagueId = '19960000-0000-4000-9500-000000000001';
    const freerollId = '19960000-0000-4000-9600-000000000001';
    const drawerId = '19960000-0000-4000-9700-000000000001';
    harness.db.tables.commander_leagues = [
      { id: leagueId, venue_id: JAQK_VENUE_ID, name: 'Club JAQK Championship League', status: 'active', scoring_system: {} },
    ];
    harness.db.tables.commander_freerolls = [
      { id: freerollId, venue_id: JAQK_VENUE_ID, name: 'Club JAQK Monthly $10K Freeroll', status: 'qualifying', qualification_type: 'hours', qualification_threshold: 20, settings: {} },
    ];
    harness.db.tables.commander_cashier_drawers = [
      { id: drawerId, venue_id: JAQK_VENUE_ID, staff_id: ensured.staff.id, staff_name: JAQK_DEMO_DISPLAY_NAME, status: 'open', opening_cash: 5000, business_date: '2027-01-02' },
    ];

    // #268: rotate-qr, lawful-erasure, members/[id] PATCH ban/suspend on JAQK-00001
    const rotRes = await call(routes.rotateQr, {
      method: 'POST',
      headers: demoHeaders(),
      query: { id: card1.id },
      body: { reason: 'Lost card' },
    });
    expect(rotRes.statusCode).toBe(403);
    expect(rotRes.body.demo_protected).toBe(true);

    const eraseRes = await call(routes.lawfulErasure, {
      method: 'POST',
      headers: demoOwnerHeaders(),
      body: {
        venue_id: JAQK_VENUE_ID,
        member_id: card1.id,
        legal_basis: 'ccpa',
        reason: 'Visitor clicked erase in demo mode',
        owner_pin: '1234',
      },
    });
    expect(eraseRes.statusCode).toBe(403);
    expect(eraseRes.body.demo_protected).toBe(true);

    const banMemberRes = await call(routes.membersById, {
      method: 'PATCH',
      headers: demoHeaders(),
      query: { id: card1.id },
      body: { membership_status: 'banned' },
    });
    expect(banMemberRes.statusCode).toBe(403);
    expect(banMemberRes.body.demo_protected).toBe(true);

    // #269: device-token (DELETE & rotate_table_qr), pause-all, leagues, season, promotions, freerolls, clock-presets, dealers, drawers, menu, settings
    expect(
      (await call(routes.deviceToken, { method: 'DELETE', headers: demoHeaders(), query: { table_number: '1' } })).statusCode,
    ).toBe(403);
    expect(
      (await call(routes.deviceToken, { method: 'POST', headers: demoHeaders(), body: { action: 'rotate_table_qr', table_number: 1 } })).statusCode,
    ).toBe(403);
    expect(
      (await call(routes.pauseAll, { method: 'POST', headers: demoHeaders(), body: { action: 'pause_all' } })).statusCode,
    ).toBe(403);
    expect(
      (await call(routes.leagueById, { method: 'DELETE', headers: demoHeaders(), query: { id: leagueId } })).statusCode,
    ).toBe(403);
    expect(
      (await call(routes.leagueById, { method: 'PATCH', headers: demoHeaders(), query: { id: leagueId }, body: { status: 'cancelled' } })).statusCode,
    ).toBe(403);
    expect(
      (await call(routes.leagueSeason, { method: 'POST', headers: demoHeaders(), query: { id: leagueId }, body: { action: 'close_season' } })).statusCode,
    ).toBe(403);
    expect(
      (await call(routes.leagueSeason, { method: 'POST', headers: demoHeaders(), query: { id: leagueId }, body: { action: 'archive_season' } })).statusCode,
    ).toBe(403);
    expect(
      (await call(routes.promotionsById, { method: 'DELETE', headers: demoHeaders(), query: { id: promo.id } })).statusCode,
    ).toBe(403);
    expect(
      (await call(routes.promotionsById, { method: 'PATCH', headers: demoHeaders(), query: { id: promo.id }, body: { is_active: false } })).statusCode,
    ).toBe(403);
    expect(
      (await call(routes.freerollsById, { method: 'DELETE', headers: demoHeaders(), query: { id: freerollId } })).statusCode,
    ).toBe(403);
    expect(
      (await call(routes.freerollsById, { method: 'PATCH', headers: demoHeaders(), query: { id: freerollId }, body: { status: 'cancelled' } })).statusCode,
    ).toBe(403);
    expect(
      (await call(routes.clockPresets, { method: 'DELETE', headers: demoHeaders(), query: { id: preset.id } })).statusCode,
    ).toBe(403);
    expect(
      (await call(routes.dealersById, { method: 'DELETE', headers: demoHeaders(), query: { id: dealer.id } })).statusCode,
    ).toBe(403);
    expect(
      (await call(routes.dealersById, { method: 'PATCH', headers: demoHeaders(), query: { id: dealer.id }, body: { is_active: false } })).statusCode,
    ).toBe(403);
    expect(
      (await call(routes.cashierDrawers, { method: 'POST', headers: demoHeaders(), body: { venue_id: JAQK_VENUE_ID, action: 'close', drawer_id: drawerId, counted_cash: 5000 } })).statusCode,
    ).toBe(403);
    expect(
      (await call(routes.servicesMenu, { method: 'DELETE', headers: demoHeaders(), query: { id: menuItem.id } })).statusCode,
    ).toBe(403);
    expect(
      (await call(routes.servicesMenu, { method: 'PATCH', headers: demoHeaders(), body: { id: menuItem.id, is_available: false } })).statusCode,
    ).toBe(403);

    const badSettingsPayloads = [
      { show_player_names_on_display: false },
      { business_day_rollover_hour: 9 },
      { venue_profile: { timezone: 'America/New_York' } },
      { required_waiver_version: 'v2' },
      { desk_customization: { id_security: { require_waiver_on_enroll: true } } },
    ];
    for (let sIdx = 0; sIdx < badSettingsPayloads.length; sIdx += 1) {
      const sRes = await call(routes.settings, {
        method: 'PUT',
        headers: { ...demoHeaders(), 'x-real-ip': `198.51.100.${40 + sIdx}` },
        body: badSettingsPayloads[sIdx],
      });
      expect(sRes.statusCode).toBe(403);
      expect(sRes.body.demo_protected).toBe(true);
    }

    // Real owner Dan (`daniel@bekavactrading.com`) retains 100% owner immunity on venue 1996
    const ownerDelPreset = await call(routes.clockPresets, {
      method: 'DELETE',
      headers: { ...realOwnerHeaders(), 'x-real-ip': '198.51.100.99' },
      query: { id: preset.id },
    });
    expect(ownerDelPreset.statusCode).toBe(200);
  });
});


