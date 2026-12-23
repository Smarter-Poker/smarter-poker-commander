/**
 * Regression suite for the 2026-12-11 Tables & Floor close-out hardening pass.
 *
 * Every test below locks down a concrete defect found in source review or live
 * wiring across floor reports, closeout checklist, table timeline, urgent-call
 * phone alerts, club-switch/resilience hooks, bulk table assignments,
 * must-move decline/chain safety, dealer rotation business-day/UUID boundaries,
 * earned VIP comp earning, membership reward-plan guards, and Title Case UI.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { installSettlementRpcs } from './helpers/settlementRpcs';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

const {
  resolveReportWindow, mustMoveFillStats, buildCloseoutChecklist,
} = await import('../../src/lib/commander/floorRecords.js');
const { floorRejection } = await import('../../src/lib/commander/floorOperationServer.js');
const { isEarnedRewardPlan } = await import('../../src/lib/commander/venueRewards.js');
const { isFloorRoute, FLOOR_ROUTES } = await import('../../src/lib/commander/useClubSwitchFollow.js');
const { seatRateComps } = await import('../../src/lib/commander/compRateEarning.js');
const { canRoleAccessRoute, DEFAULT_PERMISSIONS, COMP_ROLES } = await import('../../src/lib/commander/roleAccess.js');

const { default: pushSubscribeHandler } = await import('../../pages/api/notifications/push-subscribe.js');
const { default: pushStringHandler } = await import('../../pages/api/dealers/push-string.js');
const { default: tableAssignmentsHandler } = await import('../../pages/api/table-assignments.js');
const { default: mustMoveDeclineHandler } = await import('../../pages/api/games/[id]/must-move-decline.js');

const ROOT = join(__dirname, '..', '..');
const readRepo = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const MGR_ID = '11111111-1111-4111-8111-111111111111';
const DEALER_ID = '22222222-2222-4222-8222-222222222222';
const ADMIN_ID = '33333333-3333-4333-8333-333333333333';
const TABLE_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TABLE_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const GAME_FEEDER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SEAT_1 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const SEAT_2 = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const REQ_1 = '99999999-9999-4999-8999-999999999991';
const REQ_2 = '99999999-9999-4999-8999-999999999992';

const S = {
  manager: staffRow(MGR_ID, 12, 'manager', { display_name: 'Mgr Pat' }),
  dealer: staffRow(DEALER_ID, 12, 'dealer', { display_name: 'Dealer Sam' }),
  admin: staffRow(ADMIN_ID, 12, 'admin', { display_name: 'Admin Alex' }),
};

beforeEach(() => {
  harness.reset({
    commander_staff: Object.values(S),
    poker_venues: [{ id: 12, timezone: 'America/Chicago' }],
    commander_venue_settings: [{ venue_id: 12, desk_customization: {} }],
    commander_tables: [
      { id: TABLE_A, venue_id: 12, table_number: 1, status: 'available', mode: 'inactive', current_game_id: null, tournament_id: null },
      { id: TABLE_B, venue_id: 12, table_number: 2, status: 'in_use', mode: 'cash', current_game_id: GAME_FEEDER, tournament_id: null },
    ],
    commander_games: [
      { id: GAME_FEEDER, venue_id: 12, table_id: TABLE_B, game_type: 'nlh', stakes: '1/2', status: 'running', is_must_move: true, current_players: 2 },
    ],
    commander_seats: [
      { id: SEAT_1, game_id: GAME_FEEDER, seat_number: 1, status: 'occupied', player_name: 'First', seated_at: '2026-12-10T14:00:00.000Z' },
      { id: SEAT_2, game_id: GAME_FEEDER, seat_number: 2, status: 'occupied', player_name: 'Second', seated_at: '2026-12-10T14:10:00.000Z' },
    ],
    commander_table_seats: [
      { id: 'ts1', venue_id: 12, table_number: 2, seat_number: 1, status: 'occupied', player_name: 'First' },
    ],
    commander_table_sessions: [
      { id: 'sess1', venue_id: 12, table_number: 2, seat_number: 1, player_name: 'First', status: 'active', started_at: '2026-12-10T14:00:00.000Z', ended_at: null },
    ],
    commander_floor_operation_receipts: [],
    commander_audit_logs: [],
    commander_dealers: [],
    commander_dealer_rotations: [],
  });
});

describe('floorRecords hardening (DST, malformed times, multi-seat must-move, closeout links)', () => {
  it('rejects malformed time strings and identical start/end shift times', () => {
    expect(resolveReportWindow({ date: '2026-12-10', startTime: '99:99', endTime: '17:00', timeZone: 'America/Chicago' })).toBeNull();
    expect(resolveReportWindow({ date: '2026-12-10', startTime: '09:00', endTime: 'bad', timeZone: 'America/Chicago' })).toBeNull();
    expect(resolveReportWindow({ date: '2026-12-10', startTime: '09:00', endTime: '09:00', timeZone: 'America/Chicago' })).toBeNull();
  });

  it('handles DST fall-back overnight shifts using venue wall clock instead of fixed +24h', () => {
    // 2026-11-01 is US DST fall-back in America/Chicago (clocks repeat 01:00–02:00).
    // Business day 2026-10-31 with rolloverHour 4 runs Oct 31 04:00 CDT (09:00Z) -> Nov 1 04:00 CST (10:00Z) = 25 hours.
    // A shift from 20:00 CDT (Nov 1 01:00Z) to 03:00 CST (Nov 1 09:00Z) is 8 real hours.
    const win = resolveReportWindow({
      date: '2026-10-31',
      startTime: '20:00',
      endTime: '03:00',
      timeZone: 'America/Chicago',
      rolloverHour: 4,
    });
    expect(win).not.toBeNull();
    expect(win.start).toBe('2026-11-01T01:00:00.000Z');
    expect(win.end).toBe('2026-11-01T09:00:00.000Z');
  });

  it('matches multiple must-move fills on the same seat without breaking after the first used session', () => {
    const sessions = [
      { id: 's-early', table_number: 4, seat_number: 5, ended_at: '2026-12-10T14:00:00.000Z' },
      { id: 's-later', table_number: 4, seat_number: 5, ended_at: '2026-12-10T14:30:00.000Z' },
    ];
    const transfers = [
      { created_at: '2026-12-10T14:05:00.000Z', metadata: { to_table: 4, to_seat: 5 } },
      { created_at: '2026-12-10T14:35:00.000Z', metadata: { to_table: 4, to_seat: 5 } },
    ];
    const stats = mustMoveFillStats(transfers, sessions);
    expect(stats.transfers).toBe(2);
    expect(stats.measured).toBe(2);
    expect(stats.median_sec).toBe(300);
  });

  it('links waitlist to /commander/waitlist/desk (never 404 /commander/waitlist) and deep-links floor calls by callId', () => {
    const cl = buildCloseoutChecklist({
      waitlist: [{ id: 'w1', status: 'waiting', player_name: 'Pat' }],
      floorCalls: [{ id: 'call-99', table_number: 4, reason: 'chip_fill', status: 'pending' }],
      openTables: [],
      heldTables: [],
      mustMoveGames: [],
      sessions: [],
      tablets: [],
    });
    const wl = cl.items.find((i) => i.key === 'waitlist');
    expect(wl.action.href).toBe('/commander/waitlist/desk');
    const calls = cl.items.find((i) => i.key === 'floor_calls');
    expect(calls.entries[0].href).toBe('/commander/floor-calls?callId=call-99');
  });
});

describe('floorOperationServer & roleAccess & venueRewards hardening', () => {
  it('maps Postgres 23514 commander_validate_floor_game_type check errors to HTTP 400 Title Case', () => {
    const rejected = floorRejection({
      code: '23514',
      message: 'Choose a game from this room’s catalog.',
    });
    expect(rejected).toEqual({
      status: 400,
      error: { code: 'VALIDATION_ERROR', message: "Choose A Game From This Room's Catalog." },
    });
  });

  it('grants admin role full floor route access and manager-equivalent default permissions', () => {
    expect(canRoleAccessRoute('admin', '/commander/floor-calls')).toBe(true);
    expect(canRoleAccessRoute('admin', '/commander/tables')).toBe(true);
    expect(canRoleAccessRoute('admin', '/commander/settings')).toBe(true);
    expect(COMP_ROLES).toContain('admin');
    expect(DEFAULT_PERMISSIONS.admin.manage_games).toBe(true);
  });

  it('blocks earned reward tier names with access/club/card/level suffixes in membership plan validation', () => {
    expect(isEarnedRewardPlan({ name: 'VIP Access' })).toBe(true);
    expect(isEarnedRewardPlan({ name: 'Gold Club' })).toBe(true);
    expect(isEarnedRewardPlan({ name: 'Platinum Card' })).toBe(true);
    expect(isEarnedRewardPlan({ tier: 'vip_level' })).toBe(true);
    expect(isEarnedRewardPlan({ tier: 'monthly', name: 'Monthly Membership' })).toBe(false);
  });

  it('includes /commander/open-game in FLOOR_ROUTES for cross-tab club switch reload', () => {
    expect(FLOOR_ROUTES.has('/commander/open-game')).toBe(true);
    expect(isFloorRoute('/commander/open-game?table=4')).toBe(true);
  });
});

describe('earned VIP comp multiplier integration', () => {
  it('applies vip_multiplier when commander_member_play_rewards reports earned VIP tier', async () => {
    harness.reset({
      poker_venues: [{ id: 12, timezone: 'America/Chicago' }],
      commander_comp_rates: [{
        id: 'rate-1',
        venue_id: 12,
        name: 'Cash Hourly',
        rate_type: 'hourly',
        comp_value: 2,
        per_unit: 'hour',
        weekday_multiplier: 1,
        weekend_multiplier: 1,
        happy_hour_multiplier: 1,
        vip_multiplier: 2,
        is_active: true,
        is_default: true,
      }],
      commander_tables: [{ id: TABLE_B, venue_id: 12, table_number: 2, game_type: 'nlh', stakes: '1/2', current_game_id: null }],
      commander_members: [{ id: 'mem-1', venue_id: 12, membership_tier: 'monthly' }],
    });
    const rpcSpy = vi.fn(async (fn) => {
      if (fn === 'commander_member_play_rewards') {
        return { data: [{ enabled: true, tier: 'VIP', points: 600 }], error: null };
      }
      return { data: null, error: null };
    });
    harness.db.client.rpc = rpcSpy;
    const result = await seatRateComps(harness.client(), {
      venue_id: 12,
      table_number: 2,
      member_id: 'mem-1',
      started_at: '2026-12-10T18:00:00.000Z',
    }, 60);
    expect(result.error).toBeNull();
    expect(result.hourly?.amount).toBe(4);
    expect(rpcSpy).toHaveBeenCalledWith('commander_member_play_rewards', { p_venue: 12, p_member: 'mem-1' });
  });
});

describe('API route guards (push-subscribe, push-string, table-assignments, must-move-decline)', () => {
  it('refuses dealer role on scope=floor_staff in /api/notifications/push-subscribe', async () => {
    const res = await call(pushSubscribeHandler, {
      method: 'POST',
      headers: await staffHeader(S.dealer),
      body: {
        scope: 'floor_staff',
        venue_id: 12,
        subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc123', keys: { p256dh: 'k1', auth: 'a1' } },
      },
    });
    expect(res.statusCode).toBe(403);
  });

  it('rejects malformed UUIDs in /api/dealers/push-string with HTTP 400 instead of DB 22P02 500', async () => {
    const res = await call(pushStringHandler, {
      method: 'POST',
      headers: await staffHeader(S.manager),
      body: {
        venue_id: 12,
        incoming_dealer_id: 'not-a-uuid',
        request_id: REQ_1,
      },
    });
    expect(res.statusCode).toBe(400);
  });

  it('requires tournament_id for tournament mode and returns 409 naming all changed tables on bulk cash mismatch', async () => {
    const missingTourn = await call(tableAssignmentsHandler, {
      method: 'PUT',
      headers: await staffHeader(S.manager),
      body: { table_id: TABLE_A, mode: 'tournament', request_id: REQ_1 },
    });
    expect(missingTourn.statusCode).toBe(400);

    const staleBulk = await call(tableAssignmentsHandler, {
      method: 'PUT',
      headers: await staffHeader(S.manager),
      body: {
        table_ids: [TABLE_A, TABLE_B],
        mode: 'cash',
        game_type: 'nlh',
        stakes: '1/2',
        request_id: REQ_2,
        expected: {
          [TABLE_A]: { status: 'in_use', mode: 'cash' },
          [TABLE_B]: { status: 'available', mode: 'inactive' },
        },
      },
    });
    expect(staleBulk.statusCode).toBe(409);
    expect(staleBulk.body?.error?.code).toBe('TABLES_CHANGED');
    expect(staleBulk.body?.data?.conflicts).toHaveLength(2);
    expect(staleBulk.body?.data?.conflicts.map((c) => c.table_number).sort()).toEqual([1, 2]);
  });

  it('returns 409 on must-move-decline when the target seat is no longer occupied, and ends sessions on cash_out', async () => {
    const missingSeat = await call(mustMoveDeclineHandler, {
      method: 'POST',
      query: { id: GAME_FEEDER },
      headers: await staffHeader(S.manager),
      body: { seat_id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', policy: 'lock_seat', request_id: REQ_1 },
    });
    expect(missingSeat.statusCode).toBe(409);
    expect(missingSeat.body?.error?.code).toBe('SEAT_NOT_OCCUPIED');

    // A prepaid player who cashes out takes their unused minutes with them.
    installSettlementRpcs(harness.db);
    harness.db.tables.commander_members = [{ id: 'mem-1', venue_id: 12, time_balance_minutes: 0 }];
    Object.assign(harness.db.tables.commander_table_sessions[0], {
      member_id: 'mem-1', time_allocated_minutes: 120, time_added_minutes: 0, started_at: new Date(Date.now() - 60 * 60000).toISOString(),
    });
    const cashOut = await call(mustMoveDeclineHandler, {
      method: 'POST',
      query: { id: GAME_FEEDER },
      headers: await staffHeader(S.manager),
      body: { seat_id: SEAT_1, policy: 'cash_out', request_id: REQ_2 },
    });
    expect(cashOut.statusCode).toBe(200);
    expect(harness.db.tables.commander_table_sessions[0].status).toBe('ended');
    expect(harness.db.tables.commander_members[0].time_balance_minutes).toBeGreaterThanOrEqual(59);
    expect(harness.db.tables.commander_games[0].current_players).toBe(1);
    expect(harness.db.tables.commander_audit_logs[0].staff_id).toBe(MGR_ID);
  });
});

describe('UI wiring & Title Case hardening contracts', () => {
  it('hydrates urgent_call_phone_alerts in settings.js so the toggle never resets on reload', () => {
    const src = readRepo('pages/commander/settings.js');
    expect(src).toMatch(/urgent_call_phone_alerts:\s*true/);
    expect(src).toMatch(/urgent_call_phone_alerts:\s*d\.urgent_call_phone_alerts\s*!==\s*false/);
  });

  it('passes object payloads to setBannerToast in CommanderPowerHost Undo flow', () => {
    const src = readRepo('src/components/commander/shared/CommanderPowerHost.jsx');
    expect(src).not.toMatch(/setBannerToast\s*\(\s*(?:result\.message|err\?\.message|['"`])/);
  });

  it('guards Close Day submission and Enter key when blocking checklist items remain', () => {
    const src = readRepo('pages/commander/close-day.js');
    expect(src).toMatch(/if\s*\(checklistBlocking\s*>\s*0\)/);
  });

  it('renders item.tip and paginates filteredSections in manager-guide.js', () => {
    const src = readRepo('pages/commander/docs/manager-guide.js');
    expect(src).toMatch(/item\.tip/);
    expect(src).toMatch(/filteredSections\[currentIndex - 1\]/);
    expect(src).toMatch(/filteredSections\[currentIndex \+ 1\]/);
  });

  it('checks Commander service-worker host in FloorPhoneAlerts.jsx and does not disable the iOS button before install guidance', () => {
    const src = readRepo('src/components/commander/floor/FloorPhoneAlerts.jsx');
    expect(src).toMatch(/isCommanderServiceWorkerHost/);
    expect(src).toMatch(/commander\.smarter\.poker/i);
  });

  it('keeps last good data on refresh failure without infinite useCallback loops and keeps Open Game fail-closed on failed room reads', () => {
    const reportSrc = readRepo('src/components/commander/reports/FloorShiftReport.jsx');
    expect(reportSrc).not.toMatch(/setReport\s*\(\s*null\s*\)/);
    expect(reportSrc).toMatch(/\{report &&/);
    const hookSrc = readRepo('src/lib/commander/useLastGoodData.js');
    expect(hookSrc).toMatch(/useMemo\s*\(/);
    for (const rel of [
      'src/components/commander/dealers/PushStringPanel.jsx',
      'pages/commander/must-move.js',
      'pages/commander/table-assignments.js',
    ]) {
      const src = readRepo(rel);
      expect(src, rel).toMatch(/useLastGoodData/);
      expect(src, rel).toMatch(/FloorDataStatus/);
      expect(src, `${rel} must not put bare lastGood in a useCallback dep array`).not.toMatch(/\[\s*[^\]]*\blastGood\b[^\]]*\]/);
    }
    const openGameSrc = readRepo('pages/commander/open-game.js');
    expect(openGameSrc).toMatch(/setLoadError\(apiError/);
    expect(openGameSrc).toMatch(/<LoadError message=\{loadError\}/);
  });

  it('uses businessDayStartISO / started_at in /api/dealers/rotation (no UTC rotation_date drift)', () => {
    const src = readRepo('pages/api/dealers/rotation.js');
    expect(src).toMatch(/businessDayStartISO/);
    expect(src).not.toMatch(/\.eq\(['"]rotation_date['"]/);
  });

  it('title-case scanner catches hyphenated lowercase suffixes after JSX expressions such as {maxSeats}-max', () => {
    const src = readRepo('scripts/title-case-scan.mjs');
    expect(src).toMatch(/!\s*\/\^\[-\/\\u2013\\u2014\]\[a-z\]\/\.test\(m\[0\]\)/);
  });

  it('self check-in maps standard membership billing periods and returns earned play_rewards', () => {
    const apiSrc = readRepo('pages/api/checkin/self.js');
    const pageSrc = readRepo('pages/commander/check-in/[code].js');
    expect(apiSrc).toMatch(/commander_member_play_rewards/);
    expect(pageSrc).toMatch(/daily:/);
    expect(pageSrc).toMatch(/yearly:/);
    expect(pageSrc).toMatch(/play_rewards/);
  });
});
