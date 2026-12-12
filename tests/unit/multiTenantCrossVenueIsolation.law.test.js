/**
 * Multi-Tenant Cross-Venue Isolation Law Suite ("Tenant A Never Reads/Writes Tenant B")
 *
 * Uses REAL HMAC-signed staff/owner sessions (via `src/lib/commander/auth.js`)
 * bound to Tenant A (`venue_id: 101`) and attempts to READ and MUTATE Tenant B
 * (`venue_id: 202`) resources across all 6 core Commander operational domains:
 *   1. Tables
 *   2. Waitlist
 *   3. Cage / Cashier Transactions
 *   4. Members
 *   5. Tournaments
 *   6. Promotions
 *   + Services / QR Scan / Fail-closed static law
 *
 * Every single cross-venue attempt MUST be refused with HTTP 403 (or 404 when
 * the query itself is strictly scoped by `staff.venue_id`), and MUST perform
 * ZERO database writes against Tenant B.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ withRateLimit: (fn) => fn }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  AuditActions: new Proxy({}, { get: (_t, prop) => ({ action: String(prop).toLowerCase(), category: 'test' }) }),
  logAction: vi.fn(async () => ({ ok: true })),
}));

// Domain 1: Tables
const { default: tablesIndex } = await import('../../pages/api/tables/index.js');
const { default: tablesById } = await import('../../pages/api/tables/[id].js');
const { default: tablesByVenue } = await import('../../pages/api/tables/venue/[venueId].js');
const { default: tablesProvision } = await import('../../pages/api/tables/provision-tables.js');
const { default: tablesHouseRules } = await import('../../pages/api/tables/house-rules.js');
const { default: tablesMaintenance } = await import('../../pages/api/tables/maintenance.js');

// Domain 2: Waitlist
const { default: waitlistIndex } = await import('../../pages/api/waitlist/index.js');
const { default: waitlistById } = await import('../../pages/api/waitlist/[id].js');
const { default: waitlistCall } = await import('../../pages/api/waitlist/call.js');
const { default: waitlistSeat } = await import('../../pages/api/waitlist/seat.js');
const { default: waitlistReorder } = await import('../../pages/api/waitlist/reorder.js');

// Domain 3: Cage / Cashier
const { default: cashierHandler } = await import('../../pages/api/cashier.js');
const { default: cashierFills } = await import('../../pages/api/cashier/fills.js');
const { default: cashierVaultMarkers } = await import('../../pages/api/cashier/vault-markers.js');
const { default: cashierPlayerBoxes } = await import('../../pages/api/cashier/player-boxes.js');
const { default: cashierTitle31 } = await import('../../pages/api/cashier/title31.js');
const { default: cashierReceipt } = await import('../../pages/api/cashier/receipt.js');

// Domain 4: Members
const { default: membersIndex } = await import('../../pages/api/members/index.js');
const { default: membersById } = await import('../../pages/api/members/[id].js');
const { default: membersCheckin } = await import('../../pages/api/members/checkin.js');
const { default: membersHours } = await import('../../pages/api/members/hours.js');
const { default: membersSearch } = await import('../../pages/api/members/search.js');
const { default: membersScan } = await import('../../pages/api/members/scan.js');
const { default: membersCard } = await import('../../pages/api/members/card.js');

// Domain 5: Tournaments
const { default: tournamentsIndex } = await import('../../pages/api/tournaments/index.js');
const { default: tournamentsById } = await import('../../pages/api/tournaments/[id].js');
const { default: tournamentsClock } = await import('../../pages/api/tournaments/[id]/clock.js');
const { default: tournamentsEntries } = await import('../../pages/api/tournaments/[id]/entries.js');
const { default: tournamentsRegister } = await import('../../pages/api/tournaments/[id]/register.js');
const { default: tournamentsPayout } = await import('../../pages/api/tournaments/[id]/payout.js');
const { default: tournamentsTables } = await import('../../pages/api/tournaments/[id]/tables.js');
const { default: tournamentsCopyDay } = await import('../../pages/api/tournaments/copy-day.js');

// Domain 6: Promotions
const { default: promotionsIndex } = await import('../../pages/api/promotions/index.js');
const { default: promotionsById } = await import('../../pages/api/promotions/[id].js');
const { default: promotionsAwards } = await import('../../pages/api/promotions/[id]/awards.js');
const { default: promotionsDrawing } = await import('../../pages/api/promotions/[id]/drawing.js');
const { default: promotionsLedger } = await import('../../pages/api/promotions/ledger.js');
const { default: promotionsJackpotLedger } = await import('../../pages/api/promotions/jackpot-ledger.js');

// Additional operational surfaces hardened in Wave 3
const { default: servicesIndex } = await import('../../pages/api/services/index.js');
const { default: qrScanHandler } = await import('../../pages/api/qr-scan.js');

const VENUE_A = 101;
const VENUE_B = 202;

const TENANT_A_OWNER = staffRow('staff-a-owner', VENUE_A, 'owner', {
  user_id: '11111111-1111-4111-8111-111111111111',
  linked_user_id: '11111111-1111-4111-8111-111111111111',
});

const IDS = {
  tableB: 'tbl-b-0001',
  waitlistB: 'wl-b-0001',
  txB: 'tx-b-0001',
  memberB: '22222222-2222-4222-8222-222222222222',
  tournamentB: '33333333-3333-4333-8333-333333333333',
  promoB: '44444444-4444-4444-8444-444444444444',
};

function seedTwoVenues() {
  return harness.reset({
    poker_venues: [
      { id: VENUE_A, name: 'Venue A Club', is_active: true },
      { id: VENUE_B, name: 'Venue B Club', is_active: true },
    ],
    commander_staff: [TENANT_A_OWNER],
    commander_tables: [
      { id: 'tbl-a-0001', venue_id: VENUE_A, table_number: 1, table_name: 'Table 1', max_seats: 9, status: 'available' },
      { id: IDS.tableB, venue_id: VENUE_B, table_number: 1, table_name: 'Venue B Table 1', max_seats: 9, status: 'available' },
    ],
    commander_waitlist: [
      {
        id: IDS.waitlistB,
        venue_id: VENUE_B,
        player_name: 'Tenant B Player',
        game_type: 'nlh',
        stakes: '1/3',
        status: 'waiting',
        position: 1,
      },
    ],
    commander_cash_transactions: [
      {
        id: IDS.txB,
        venue_id: VENUE_B,
        player_name: 'Tenant B VIP',
        type: 'buy_in',
        amount: 500,
        status: 'completed',
      },
    ],
    commander_members: [
      {
        id: IDS.memberB,
        venue_id: VENUE_B,
        first_name: 'Bob',
        last_name: 'VenueB',
        member_number: 'MEM-B-001',
        qr_code: `CMD-${VENUE_B}-SECRET`,
        membership_status: 'active',
        total_visits: 5,
        total_hours_played: 12,
      },
    ],
    commander_tournaments: [
      {
        id: IDS.tournamentB,
        venue_id: VENUE_B,
        name: 'Venue B Championship',
        tournament_type: 'freezeout',
        buyin_amount: 200,
        starting_chips: 20000,
        status: 'registration',
        scheduled_start: '2026-12-12T18:00:00.000Z',
        settings: {},
      },
    ],
    commander_promotions: [
      {
        id: IDS.promoB,
        venue_id: VENUE_B,
        name: 'Venue B High Hand',
        promotion_type: 'high_hand',
        status: 'active',
        prize_value: 500,
      },
    ],
    commander_venue_settings: [
      { venue_id: VENUE_A, time_zone: 'America/Chicago', rollover_hour: 4 },
      { venue_id: VENUE_B, time_zone: 'America/Chicago', rollover_hour: 4 },
    ],
    staff_second_factor_policy: [],
  });
}

function assertRefusedWithoutTenantBWrites(res, label) {
  expect([403, 404], `${label} must refuse Tenant A accessing Tenant B (got ${res.statusCode}: ${JSON.stringify(res.body)})`).toContain(res.statusCode);
  expect(res.body?.success, `${label} must return success: false`).toBe(false);
  expect(harness.db.writes, `${label} must perform ZERO DB writes against Tenant B`).toEqual([]);
}

let headersA;

beforeEach(async () => {
  seedTwoVenues();
  headersA = await staffHeader(TENANT_A_OWNER);
});

describe('Multi-Tenant Cross-Venue Isolation ("Tenant A Never Reads/Writes Tenant B")', () => {
  it('1. TABLES: Tenant A cannot read, create, update, delete, provision, or change rules/maintenance for Tenant B tables', async () => {
    const cases = [
      ['GET /api/tables?venue_id=B', tablesIndex, { method: 'GET', query: { venue_id: String(VENUE_B) }, headers: headersA }],
      ['POST /api/tables (venue B)', tablesIndex, { method: 'POST', body: { venue_id: VENUE_B, table_number: 5 }, headers: headersA }],
      ['PATCH /api/tables batch (venue B)', tablesIndex, { method: 'PATCH', body: { venue_id: VENUE_B, updates: [{ id: IDS.tableB, position_x: 10 }] }, headers: headersA }],
      ['GET /api/tables/[id] (table B)', tablesById, { method: 'GET', query: { id: IDS.tableB }, headers: headersA }],
      ['PATCH /api/tables/[id] (table B)', tablesById, { method: 'PATCH', query: { id: IDS.tableB }, body: { table_name: 'Hijacked' }, headers: headersA }],
      ['DELETE /api/tables/[id] (table B)', tablesById, { method: 'DELETE', query: { id: IDS.tableB }, headers: headersA }],
      ['GET /api/tables/venue/[venueId] (venue B)', tablesByVenue, { method: 'GET', query: { venueId: String(VENUE_B) }, headers: headersA }],
      ['POST /api/tables/provision-tables (venue B)', tablesProvision, { method: 'POST', body: { venue_id: VENUE_B, count: 5 }, headers: headersA }],
      ['GET /api/tables/house-rules (venue B)', tablesHouseRules, { method: 'GET', query: { venue_id: String(VENUE_B) }, headers: headersA }],
      ['POST /api/tables/house-rules (venue B)', tablesHouseRules, { method: 'POST', body: { venue_id: VENUE_B, table_number: 1, rules: {} }, headers: headersA }],
      ['GET /api/tables/maintenance (venue B)', tablesMaintenance, { method: 'GET', query: { venue_id: String(VENUE_B) }, headers: headersA }],
      ['POST /api/tables/maintenance (venue B)', tablesMaintenance, { method: 'POST', body: { venue_id: VENUE_B, table_id: IDS.tableB, status: 'maintenance' }, headers: headersA }],
    ];

    for (const [label, handler, req] of cases) {
      seedTwoVenues();
      const res = await call(handler, req);
      assertRefusedWithoutTenantBWrites(res, label);
    }
  });

  it('2. WAITLIST: Tenant A cannot read, join, patch, delete, call, seat, or reorder Tenant B waitlist', async () => {
    const cases = [
      ['GET /api/waitlist?venue_id=B', waitlistIndex, { method: 'GET', query: { venue_id: String(VENUE_B) }, headers: headersA }],
      ['POST /api/waitlist (venue B)', waitlistIndex, { method: 'POST', body: { venue_id: VENUE_B, game_type: 'nlh', stakes: '1/3', player_name: 'Intruder' }, headers: headersA }],
      ['PATCH /api/waitlist/[id] (entry B)', waitlistById, { method: 'PATCH', query: { id: IDS.waitlistB }, body: { status: 'cancelled' }, headers: headersA }],
      ['DELETE /api/waitlist/[id] (entry B)', waitlistById, { method: 'DELETE', query: { id: IDS.waitlistB }, headers: headersA }],
      ['POST /api/waitlist/call (entry B)', waitlistCall, { method: 'POST', body: { waitlist_id: IDS.waitlistB, table_number: 1 }, headers: headersA }],
      ['POST /api/waitlist/seat (entry B)', waitlistSeat, { method: 'POST', body: { waitlist_id: IDS.waitlistB, table_number: 1, seat_number: 1 }, headers: headersA }],
      ['POST /api/waitlist/reorder (entry B)', waitlistReorder, { method: 'POST', body: { entry_id: IDS.waitlistB, direction: 'up' }, headers: headersA }],
    ];

    for (const [label, handler, req] of cases) {
      seedTwoVenues();
      const res = await call(handler, req);
      assertRefusedWithoutTenantBWrites(res, label);
    }
  });

  it('3. CAGE / CASHIER: Tenant A cannot read or mutate Tenant B cage ledger, fills, vault markers, player boxes, Title 31, or receipts', async () => {
    const cases = [
      ['GET /api/cashier?venue_id=B', cashierHandler, { method: 'GET', query: { venue_id: String(VENUE_B) }, headers: headersA }],
      ['POST /api/cashier (venue B)', cashierHandler, { method: 'POST', body: { venue_id: VENUE_B, type: 'buy_in', amount: 100, player_name: 'Bob' }, headers: headersA }],
      ['PATCH /api/cashier void (tx B)', cashierHandler, { method: 'PATCH', body: { transaction_id: IDS.txB, void_reason: 'hijack' }, headers: headersA }],
      ['GET /api/cashier/fills?venue_id=B', cashierFills, { method: 'GET', query: { venue_id: String(VENUE_B) }, headers: headersA }],
      ['POST /api/cashier/fills (venue B)', cashierFills, { method: 'POST', body: { venue_id: VENUE_B, table_number: 1, amount: 1000, direction: 'fill' }, headers: headersA }],
      ['GET /api/cashier/vault-markers?venue_id=B', cashierVaultMarkers, { method: 'GET', query: { venue_id: String(VENUE_B) }, headers: headersA }],
      ['POST /api/cashier/vault-markers (venue B)', cashierVaultMarkers, { method: 'POST', body: { venue_id: VENUE_B, action: 'issue_marker', amount: 500, player_name: 'Bob' }, headers: headersA }],
      ['GET /api/cashier/player-boxes?venue_id=B', cashierPlayerBoxes, { method: 'GET', query: { venue_id: String(VENUE_B) }, headers: headersA }],
      ['POST /api/cashier/player-boxes (venue B)', cashierPlayerBoxes, { method: 'POST', body: { venue_id: VENUE_B, action: 'deposit', amount: 200, member_id: IDS.memberB }, headers: headersA }],
      ['GET /api/cashier/title31?venue_id=B', cashierTitle31, { method: 'GET', query: { venue_id: String(VENUE_B) }, headers: headersA }],
      ['GET /api/cashier/receipt?transaction_id=txB', cashierReceipt, { method: 'GET', query: { transaction_id: IDS.txB }, headers: headersA }],
    ];

    for (const [label, handler, req] of cases) {
      seedTwoVenues();
      const res = await call(handler, req);
      assertRefusedWithoutTenantBWrites(res, label);
    }
  });

  it('4. MEMBERS: Tenant A cannot read, create, update, delete, check in, search, scan, or print cards for Tenant B members', async () => {
    const cases = [
      ['GET /api/members?venue_id=B', membersIndex, { method: 'GET', query: { venue_id: String(VENUE_B) }, headers: headersA }],
      ['POST /api/members (venue B)', membersIndex, { method: 'POST', body: { venue_id: VENUE_B, first_name: 'Eve', last_name: 'Mallory' }, headers: headersA }],
      ['GET /api/members/[id] (member B)', membersById, { method: 'GET', query: { id: IDS.memberB }, headers: headersA }],
      ['PATCH /api/members/[id] (member B)', membersById, { method: 'PATCH', query: { id: IDS.memberB }, body: { membership_status: 'banned' }, headers: headersA }],
      ['DELETE /api/members/[id] (member B)', membersById, { method: 'DELETE', query: { id: IDS.memberB }, headers: headersA }],
      ['POST /api/members/checkin (member B)', membersCheckin, { method: 'POST', body: { member_id: IDS.memberB }, headers: headersA }],
      ['GET /api/members/hours?venue_id=B', membersHours, { method: 'GET', query: { venue_id: String(VENUE_B) }, headers: headersA }],
      ['GET /api/members/search?venue_id=B', membersSearch, { method: 'GET', query: { venue_id: String(VENUE_B), q: 'Bob' }, headers: headersA }],
      ['POST /api/members/scan (venue B)', membersScan, { method: 'POST', body: { venue_id: VENUE_B, qr_code: `CMD-${VENUE_B}-SECRET` }, headers: headersA }],
      ['POST /api/members/scan (Tenant B QR card under Tenant A)', membersScan, { method: 'POST', body: { qr_code: `CMD-${VENUE_B}-SECRET` }, headers: headersA }],
      ['GET /api/members/card?memberId=memberB', membersCard, { method: 'GET', query: { memberId: IDS.memberB }, headers: headersA }],
    ];

    for (const [label, handler, req] of cases) {
      seedTwoVenues();
      const res = await call(handler, req);
      assertRefusedWithoutTenantBWrites(res, label);
    }
  });

  it('5. TOURNAMENTS: Tenant A cannot create, update, delete, control clock, register, pay out, assign tables, or copy days for Tenant B tournaments', async () => {
    const cases = [
      [
        'POST /api/tournaments (venue B)',
        tournamentsIndex,
        {
          method: 'POST',
          body: {
            venue_id: VENUE_B,
            name: 'Hijack Event',
            tournament_type: 'freezeout',
            buyin_amount: 100,
            starting_chips: 10000,
            scheduled_start: '2026-12-13T18:00:00.000Z',
          },
          headers: headersA,
        },
      ],
      ['PATCH /api/tournaments/[id] (tournament B)', tournamentsById, { method: 'PATCH', query: { id: IDS.tournamentB }, body: { name: 'Hijacked' }, headers: headersA }],
      ['DELETE /api/tournaments/[id] (tournament B)', tournamentsById, { method: 'DELETE', query: { id: IDS.tournamentB }, headers: headersA }],
      ['POST /api/tournaments/[id]/clock (tournament B)', tournamentsClock, { method: 'POST', query: { id: IDS.tournamentB }, body: { action: 'start' }, headers: headersA }],
      ['GET /api/tournaments/[id]/entries (tournament B)', tournamentsEntries, { method: 'GET', query: { id: IDS.tournamentB }, headers: headersA }],
      ['POST /api/tournaments/[id]/register (tournament B)', tournamentsRegister, { method: 'POST', query: { id: IDS.tournamentB }, body: { player_name: 'Intruder' }, headers: headersA }],
      ['GET /api/tournaments/[id]/payout (tournament B)', tournamentsPayout, { method: 'GET', query: { id: IDS.tournamentB }, headers: headersA }],
      ['POST /api/tournaments/[id]/payout (tournament B)', tournamentsPayout, { method: 'POST', query: { id: IDS.tournamentB }, body: { entry_id: 'e1', place: 1, amount: 1000 }, headers: headersA }],
      ['GET /api/tournaments/[id]/tables (tournament B)', tournamentsTables, { method: 'GET', query: { id: IDS.tournamentB }, headers: headersA }],
      ['POST /api/tournaments/[id]/tables (tournament B)', tournamentsTables, { method: 'POST', query: { id: IDS.tournamentB }, body: { count: 2 }, headers: headersA }],
      ['DELETE /api/tournaments/[id]/tables (tournament B)', tournamentsTables, { method: 'DELETE', query: { id: IDS.tournamentB }, body: {}, headers: headersA }],
      ['POST /api/tournaments/copy-day (venue B)', tournamentsCopyDay, { method: 'POST', body: { venue_id: VENUE_B, source_date: '2026-12-12', target_dates: ['2026-12-13'] }, headers: headersA }],
    ];

    for (const [label, handler, req] of cases) {
      seedTwoVenues();
      const res = await call(handler, req);
      assertRefusedWithoutTenantBWrites(res, label);
    }
  });

  it('6. PROMOTIONS & SERVICES/QR: Tenant A cannot read, create, update, delete, award, draw, or inspect ledgers for Tenant B', async () => {
    const cases = [
      ['GET /api/promotions?venue_id=B', promotionsIndex, { method: 'GET', query: { venue_id: String(VENUE_B) }, headers: headersA }],
      ['POST /api/promotions (venue B)', promotionsIndex, { method: 'POST', body: { venue_id: VENUE_B, name: 'Hijack Promo', promotion_type: 'high_hand' }, headers: headersA }],
      ['GET /api/promotions/[id] (promo B)', promotionsById, { method: 'GET', query: { id: IDS.promoB }, headers: headersA }],
      ['PATCH /api/promotions/[id] (promo B)', promotionsById, { method: 'PATCH', query: { id: IDS.promoB }, body: { name: 'Hijacked' }, headers: headersA }],
      ['DELETE /api/promotions/[id] (promo B)', promotionsById, { method: 'DELETE', query: { id: IDS.promoB }, headers: headersA }],
      ['GET /api/promotions/[id]/awards (promo B)', promotionsAwards, { method: 'GET', query: { id: IDS.promoB }, headers: headersA }],
      ['POST /api/promotions/[id]/awards (promo B)', promotionsAwards, { method: 'POST', query: { id: IDS.promoB }, body: { player_name: 'Intruder', prize_amount: 500 }, headers: headersA }],
      ['POST /api/promotions/[id]/drawing (promo B)', promotionsDrawing, { method: 'POST', query: { id: IDS.promoB }, body: { action: 'draw' }, headers: headersA }],
      ['GET /api/promotions/ledger?venue_id=B', promotionsLedger, { method: 'GET', query: { venue_id: String(VENUE_B) }, headers: headersA }],
      ['GET /api/promotions/jackpot-ledger?venue_id=B', promotionsJackpotLedger, { method: 'GET', query: { venue_id: String(VENUE_B) }, headers: headersA }],
      ['POST /api/promotions/jackpot-ledger (venue B)', promotionsJackpotLedger, { method: 'POST', body: { venue_id: VENUE_B, action: 'payout', amount: 1000 }, headers: headersA }],
      ['GET /api/services?venue_id=B', servicesIndex, { method: 'GET', query: { venue_id: String(VENUE_B) }, headers: headersA }],
      ['POST /api/services (venue B)', servicesIndex, { method: 'POST', body: { venue_id: VENUE_B, request_type: 'floor' }, headers: headersA }],
      ['GET /api/qr-scan?venue_id=B', qrScanHandler, { method: 'GET', query: { venue_id: String(VENUE_B) }, headers: headersA }],
      ['POST /api/qr-scan (venue B)', qrScanHandler, { method: 'POST', body: { venue_id: VENUE_B, scan_type: 'check-in' }, headers: headersA }],
    ];

    for (const [label, handler, req] of cases) {
      seedTwoVenues();
      const res = await call(handler, req);
      assertRefusedWithoutTenantBWrites(res, label);
    }
  });

  it('static law: zero API routes carry legacy fail-open venue_id null-bypass helpers', () => {
    const ROOT = join(__dirname, '..', '..');
    const apiDir = join(ROOT, 'pages', 'api');
    const files = [];
    const walk = (d) => {
      if (!existsSync(d)) return;
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const full = join(d, e.name);
        if (e.isDirectory()) walk(full);
        else if (/\.(js|ts)$/.test(e.name)) files.push(full);
      }
    };
    walk(apiDir);

    const offenders = [];
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      if (/if\s*\(\s*staff\.venue_id\s*===\s*undefined\s*\|\|\s*staff\.venue_id\s*===\s*null\s*\)\s*return\s+false\s*;/.test(src)) {
        offenders.push(relative(ROOT, f).split(sep).join('/'));
      }
      if (/if\s*\(\s*staff\.venue_id\s*!==\s*undefined\s*&&\s*String\(\s*staff\.venue_id\s*\)\s*!==/.test(src)) {
        offenders.push(relative(ROOT, f).split(sep).join('/'));
      }
    }
    expect(offenders, 'Use fail-closed denyCrossVenue() from src/lib/commander/venueScope.js').toEqual([]);
  });
});
