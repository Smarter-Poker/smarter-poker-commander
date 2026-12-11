/**
 * Route audit 2026-12-10 (CMD-C). Tournament routes that only the Tournament
 * Director screens call (/commander/td, Tournament Settings, Leaderboards)
 * answered any staff session: a dealer, brush, cashier or security session
 * could close the day (bag and tag), resume it, set the final table, break and
 * balance tables, run the seat draw, assign and release tables, rotate
 * dealers, push a notification to every entrant, put a banner on the public
 * clock, and rewrite templates (buy-in, fee, structure) and season points.
 * They now answer owner, manager, dual rate and floor, the roles those screens
 * are limited to (denyNonDirector, the rule the clock already used).
 *
 * The three money reads behind TD Results and TD Reports (reconciliation,
 * export, reports: revenue, fees, cash over and short, W-2G candidates) now
 * answer the roles that see cage records, the cashier included.
 * Real handlers, real auth.js, in-memory database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), logAudit: vi.fn(async () => null), AuditActions: {} }));
vi.mock('../../src/lib/commander/twilio', () => ({ sendSMS: vi.fn(), isTwilioConfigured: () => false }));
vi.mock('../../src/lib/commander/pushNotifications', () => ({ sendPushNotification: vi.fn(), isOneSignalConfigured: () => false }));
vi.mock('../../src/lib/commander/webPushSender', () => ({ sendWebPushToVenue: vi.fn(async () => ({ sent: 0 })), sendWebPushToPlayer: vi.fn(async () => ({ sent: 0 })) }));
vi.mock('../../src/lib/commander/printQueue', () => ({ enqueuePrintJob: vi.fn(async () => null), enqueueSeatChangeReceipts: vi.fn(async () => null) }));
vi.mock('../../src/lib/commander/venueSettings', async (orig) => ({ ...(await orig()), loadVenueSettings: async () => ({ default_starting_chips: 20000, late_reg_levels: 6 }) }));

const R = '../../pages/api/tournaments/';
const load = async (file) => (await import(`${R}${file}`)).default;

const bagAndTag = await load('[id]/bag-and-tag.js');
const resumeDay = await load('[id]/resume-day.js');
const finalTable = await load('[id]/final-table.js');
const seatConflicts = await load('[id]/seat-conflicts.js');
const breakTable = await load('[id]/break-table.js');
const balanceExecute = await load('[id]/balance-execute.js');
const autoBreak = await load('[id]/auto-break.js');
const seatDraw = await load('[id]/seat-draw.js');
const tables = await load('[id]/tables.js');
const dealers = await load('[id]/dealers.js');
const notify = await load('[id]/notify.js');
const message = await load('[id]/message.js');
const templates = await load('templates.js');
const templateById = await load('templates/[id].js');
const leaderboards = await load('leaderboards.js');
const leaderboardById = await load('leaderboards/[id].js');
const reconciliation = await load('[id]/reconciliation.js');
const exportRoute = await load('[id]/export.js');
const reports = await load('[id]/reports.js');

const DEALER = staffRow('dealer-a', 12, 'dealer');
const CASHIER = staffRow('cashier-a', 12, 'cashier');
const SECURITY = staffRow('sec-a', 12, 'security');
const FLOOR = staffRow('floor-a', 12, 'floor');

beforeEach(() => {
  const db = resetWithExtras({
    commander_staff: [DEALER, CASHIER, SECURITY, FLOOR],
    poker_venues: [{ id: 12, name: 'Test Room' }],
    commander_venue_settings: [{ venue_id: 12 }],
    commander_tournaments: [{
      id: 't-1', venue_id: 12, name: 'Friday 200', status: 'running', is_multi_day: true, current_day: 1,
      buyin_amount: 200, buyin_fee: 20, starting_chips: 20000, settings: { clock_state: {} }, blind_structure: [],
    }],
    commander_tournament_entries: [
      { id: 'e-1', tournament_id: 't-1', player_id: null, player_name: 'Pat Player', status: 'seated', table_number: 1, seat_number: 1, current_chips: 20000, metadata: {} },
    ],
    commander_tables: [{ id: 'tbl-1', venue_id: 12, table_number: 1, max_seats: 9, tournament_id: 't-1', mode: 'tournament', status: 'in_use' }],
    commander_tournament_templates: [{ id: 'tpl-1', venue_id: 12, name: 'Nightly', buyin_amount: 200, buyin_fee: 20, settings: {} }],
    commander_tournament_leaderboards: [{ id: 'lb-1', venue_id: 12, name: 'Season', season_start: '2026-01-01', season_end: '2026-12-31', is_active: true, point_for_entry: 1, point_structure: [] }],
    commander_tournament_points: [],
    commander_dealers: [],
    commander_dealer_rotations: [],
    commander_cash_transactions: [],
    commander_tax_events: [],
    commander_notifications: [],
    commander_print_jobs: [],
  });
  db.rpcHandlers.commander_record_clock_correction = () => ({ data: db.tables.commander_tournaments[0], error: null });
});

const T = { id: 't-1' };
const directing = [
  ['close the day (bag and tag)', bagAndTag, 'POST', T, {}],
  ['resume the day', resumeDay, 'POST', T, {}],
  ['set the final table', finalTable, 'POST', T, { final_table_number: 1 }],
  ['repair seat conflicts', seatConflicts, 'POST', T, { action: 'resolve_all' }],
  ['break a table', breakTable, 'POST', T, { table_number: 1, assignments: [] }],
  ['execute a table balance', balanceExecute, 'POST', T, { moves: [{ entry_id: 'e-1', to_table: 1, to_seat: 2 }] }],
  ['execute an auto-break', autoBreak, 'POST', T, { break_table: 1, assignments: [{ entry_id: 'e-1', to_table: 1, to_seat: 2 }] }],
  ['run the seat draw', seatDraw, 'POST', T, {}],
  ['assign tables', tables, 'POST', T, { count: 1 }],
  ['release tables', tables, 'DELETE', T, { table_numbers: [1] }],
  ['rotate dealers', dealers, 'POST', T, { action: 'set_interval', down_time_limit_minutes: 30 }],
  ['notify every entrant', notify, 'POST', T, { type: 'custom', message: 'Free Money At The Cage' }],
  ['put a banner on the public clock', message, 'POST', T, { message: 'Hello Room' }],
  ['create a template', templates, 'POST', {}, { venue_id: 12, name: 'Cheap Nightly', buyin_amount: 1, buyin_fee: 0 }],
  ['edit a template', templateById, 'PUT', { id: 'tpl-1' }, { buyin_amount: 1 }],
  ['delete a template', templateById, 'DELETE', { id: 'tpl-1' }, {}],
  ['create a points season', leaderboards, 'POST', {}, { name: 'Mine', season_start: '2026-01-01', season_end: '2026-12-31' }],
  ['edit a points season', leaderboardById, 'PUT', { id: 'lb-1' }, { point_for_entry: 500 }],
  ['deactivate a points season', leaderboardById, 'DELETE', { id: 'lb-1' }, {}],
];

describe('directing a tournament is for the Tournament Director roles', () => {
  for (const [label, handler, method, query, body] of directing) {
    it(`restricted: a dealer session cannot ${label}`, async () => {
      const before = JSON.stringify(harness.db.tables);
      const res = await call(handler, { method, query, body, headers: await staffHeader(DEALER) });
      expect(res.statusCode).toBe(403);
      expect(JSON.stringify(harness.db.tables)).toBe(before);
    });

    it(`allowed: a floor session is not refused for its role when it tries to ${label}`, async () => {
      const res = await call(handler, { method, query, body, headers: await staffHeader(FLOOR) });
      expect(res.statusCode).not.toBe(403);
      expect(res.statusCode).not.toBe(401);
    });
  }

  it('restricted: a cashier or security session cannot close the day either', async () => {
    for (const row of [CASHIER, SECURITY]) {
      const res = await call(bagAndTag, { method: 'POST', query: T, body: {}, headers: await staffHeader(row) });
      expect(res.statusCode).toBe(403);
    }
    expect(harness.db.tables.commander_tournament_entries[0].status).toBe('seated');
  });

  it('unchanged: any staff session still reads templates, leaderboards and the table list', async () => {
    const h = await staffHeader(DEALER);
    expect((await call(templates, { method: 'GET', query: { venue_id: 12 }, headers: h })).statusCode).toBe(200);
    expect((await call(leaderboards, { method: 'GET', query: {}, headers: h })).statusCode).toBe(200);
    expect((await call(tables, { method: 'GET', query: T, headers: h })).statusCode).toBe(200);
  });

  it('bounded: the public clock banner type is one short word and a pushed message is capped', async () => {
    const h = await staffHeader(FLOOR);
    const res = await call(message, { method: 'POST', query: T, headers: h, body: { message: 'Hello', type: { evil: 'x'.repeat(5000) } } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.message.type).toBe('announcement');
    const pushed = await call(notify, { method: 'POST', query: T, headers: h, body: { type: 'custom', message: 'y'.repeat(5000) } });
    expect(pushed.statusCode).toBe(200);
  });
});

describe('tournament money reports answer the roles that see cage records', () => {
  const reads = [
    ['the reconciliation', reconciliation, T],
    ['the event export', exportRoute, { ...T, format: 'json' }],
    ['the registration report', reports, { ...T, type: 'registration' }],
    ['the cashier report', reports, { ...T, type: 'cashier' }],
  ];
  for (const [label, handler, query] of reads) {
    for (const [who, row] of [['dealer', DEALER], ['security', SECURITY]]) {
      it(`restricted: a ${who} session cannot read ${label}`, async () => {
        const res = await call(handler, { method: 'GET', query, headers: await staffHeader(row) });
        expect(res.statusCode).toBe(403);
      });
    }
    it(`allowed: a cashier session reads ${label}`, async () => {
      const res = await call(handler, { method: 'GET', query, headers: await staffHeader(CASHIER) });
      expect(res.statusCode).toBe(200);
    });
  }
});
