/**
 * Wave 3B Regression Tests: TD Control Center, Clock, Players, Register & Tables
 * Pins every P0 bug fix (P0-01, P0-02, P0-03, P0-13, P0-14, P0-15, P0-16, P0-17, P0-22)
 * and P1 Table Captain 1:1+ upgrade across:
 *   - pages/api/tournaments/[id]/clock.js
 *   - pages/api/tournaments/[id]/floor-view.js
 *   - pages/api/tournaments/[id]/balance-execute.js
 *   - pages/api/tournaments/[id]/register.js
 *   - pages/api/tournaments/[id]/convert-waitlist.js
 *   - pages/commander/td/[tournamentId]/index.js
 *   - pages/commander/td/[tournamentId]/clock.js
 *   - pages/commander/td/[tournamentId]/players.js
 *   - pages/commander/cashier/[tournamentId]/register.js
 *   - pages/commander/td/[tournamentId]/tables.js
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

// ─── Shared mutable mock state for handler execution tests ───
let mockStaff = { id: 'staff-1', venue_id: 101, role: 'manager' };
let mockTournament = null;
let mockEntries = [];
let unavailableTable = null;
let mockWaitlistRows = [];
let mockRpcCalls = [];
let mockInsertCalls = [];
let mockUpdateCalls = [];

function createMockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    headersSent: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.headersSent = true; return this; },
  };
  return res;
}

function makeQuery(resolvedValue, tableName) {
  const q = {
    _filters: [],
    select: vi.fn(() => q),
    eq: vi.fn((col, val) => { q._filters.push(['eq', col, val]); return q; }),
    neq: vi.fn(() => q),
    in: vi.fn(() => q),
    not: vi.fn(() => q),
    is: vi.fn(() => q),
    or: vi.fn(() => q),
    gte: vi.fn(() => q),
    order: vi.fn(() => q),
    limit: vi.fn(() => q),
    maybeSingle: vi.fn(async () => {
      if (tableName === 'commander_tournament_entries' && q._filters.some(f => f[1] === 'id')) {
        const idVal = q._filters.find(f => f[1] === 'id')[2];
        const found = mockEntries.find(e => e.id === idVal) || null;
        return { data: found, error: null };
      }
      return resolvedValue;
    }),
    update: vi.fn((payload) => {
      mockUpdateCalls.push({ table: tableName, payload });
      const uq = makeQuery({ data: [{ id: 'u-1' }], error: null }, tableName);
      return uq;
    }),
    insert: vi.fn((payload) => {
      mockInsertCalls.push({ table: tableName, payload });
      const inserted = { id: 'entry-new-1', ...payload };
      return makeQuery({ data: inserted, error: null }, tableName);
    }),
    then: (resolve, reject) => Promise.resolve(resolvedValue).then(resolve, reject),
  };
  return q;
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (tableName) => {
      if (tableName === unavailableTable) return makeQuery({data:null,error:{code:'53300'}}, tableName);
      if (tableName === 'commander_tournaments') {
        return makeQuery({ data: mockTournament, error: null }, tableName);
      }
      if (tableName === 'commander_tournament_entries') {
        return makeQuery({ data: mockEntries, count: mockEntries.length, error: null }, tableName);
      }
      if (tableName === 'commander_waitlist') {
        return makeQuery({ data: mockWaitlistRows, error: null }, tableName);
      }
      if (tableName === 'commander_staff') {
        return makeQuery({ data: { id: mockStaff.id }, error: null }, tableName);
      }
      if (tableName === 'commander_tables' || tableName === 'tables' || tableName === 'profiles' ||
          tableName === 'commander_self_exclusions' || tableName === 'commander_spending_limits' ||
          tableName === 'commander_cash_transactions' || tableName === 'commander_waitlist_history' ||
          tableName === 'social_stories') {
        return makeQuery({ data: null, error: null }, tableName);
      }
      return makeQuery({ data: [], error: null }, tableName);
    },
    rpc: vi.fn(async (name, params) => {
      mockRpcCalls.push({ name, params });
      if (name === 'commander_record_clock_correction') {
        const updated = {
          ...mockTournament,
          ...(params.p_updates || {}),
          settings: {
            ...(mockTournament?.settings || {}),
            clock_state: params.p_clock_state,
          },
        };
        return { data: updated, error: null };
      }
      return { data: null, error: null };
    }),
  }),
}));

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: vi.fn(async () => mockStaff),
  guardWriteStaff: vi.fn(async () => mockStaff),
  verifyStaffSession: vi.fn(async () => ({ staff: mockStaff })),
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: vi.fn(() => true),
  LIMITS: { read: {}, write: {} },
}));

vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => {}),
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));

vi.mock('../../src/lib/commander/pushNotifications', () => ({
  sendPushNotification: vi.fn(async () => {}),
  isOneSignalConfigured: vi.fn(() => false),
}));

vi.mock('../../src/lib/commander/tournamentAutoBreak', () => ({
  checkAndExecuteAutoBreak: vi.fn(async () => null),
}));

vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: vi.fn(async () => 'America/Chicago'),
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: "America/Chicago", rolloverHour: 0 }),
  clearVenueRolloverCache: () => {},
  clearVenueTimeZoneCache: () => {},
}));

const { default: clockHandler } = await import('../../pages/api/tournaments/[id]/clock.js');
const { default: floorViewHandler } = await import('../../pages/api/tournaments/[id]/floor-view.js');
const { default: balanceExecuteHandler } = await import('../../pages/api/tournaments/[id]/balance-execute.js');
const { default: convertWaitlistHandler } = await import('../../pages/api/tournaments/[id]/convert-waitlist.js');

const DEFAULT_BLINDS = [
  { small_blind: 100, big_blind: 200, ante: 200, duration: 20 },
  { small_blind: 200, big_blind: 400, ante: 400, duration: 20 },
  { small_blind: 300, big_blind: 600, ante: 600, duration: 20 },
];

beforeEach(() => {
  unavailableTable = null;
  mockStaff = { id: 'staff-1', venue_id: 101, role: 'manager' };
  mockRpcCalls = [];
  mockInsertCalls = [];
  mockUpdateCalls = [];
  mockEntries = [];
  mockWaitlistRows = [];
  mockTournament = {
    id: 'tourney-1',
    venue_id: 101,
    name: 'Nightly Freezeout',
    status: 'final_table',
    current_level: 1,
    buyin_amount: 100,
    buyin_fee: 20,
    starting_chips: 20000,
    blind_structure: DEFAULT_BLINDS,
    settings: {
      clock_state: {
        isRunning: true,
        levelStartedAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
        pausedAt: null,
        pausedDuration: 0,
      },
    },
  };
});

describe('P0-01: clock.js supports ALL clock actions during final_table and preserves final_table on resume', () => {
  it('pauses final_table and saves pre_break_status = final_table', async () => {
    const res = createMockRes();
    await clockHandler({ method: 'POST', query: { id: 'tourney-1' }, body: { action: 'pause' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    const write = mockRpcCalls.find(c => c.name === 'commander_record_clock_correction');
    expect(write.params.p_updates.status).toBe('paused');
    expect(write.params.p_clock_state.isRunning).toBe(false);
    expect(write.params.p_clock_state.pre_break_status).toBe('final_table');
  });

  it('resumes a paused final_table back to final_table (never demoting to running)', async () => {
    mockTournament.status = 'paused';
    mockTournament.settings.clock_state = {
      isRunning: false,
      levelStartedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      pausedAt: new Date(Date.now() - 2 * 60 * 1000).toISOString(),
      pausedDuration: 0,
      pre_break_status: 'final_table',
    };
    const res = createMockRes();
    await clockHandler({ method: 'POST', query: { id: 'tourney-1' }, body: { action: 'resume' } }, res);
    expect(res.statusCode).toBe(200);
    const write = mockRpcCalls.find(c => c.name === 'commander_record_clock_correction');
    expect(write.params.p_updates.status).toBe('final_table');
    expect(write.params.p_clock_state.isRunning).toBe(true);
    expect(write.params.p_clock_state.pre_break_status).toBeNull();
  });

  it('supports next_level (including 0:00 auto-advance), prev_level, set_level, set_time, add_time during final_table', async () => {
    // next_level with from_level (auto-advance)
    let res = createMockRes();
    await clockHandler({ method: 'POST', query: { id: 'tourney-1' }, body: { action: 'next_level', from_level: 1 } }, res);
    expect(res.statusCode).toBe(200);
    expect(mockRpcCalls.at(-1).params.p_updates.current_level).toBe(2);
    expect(mockRpcCalls.at(-1).params.p_clock_state.isRunning).toBe(true);

    // prev_level
    res = createMockRes();
    await clockHandler({ method: 'POST', query: { id: 'tourney-1' }, body: { action: 'prev_level' } }, res);
    expect(res.statusCode).toBe(200);
    expect(mockRpcCalls.at(-1).params.p_updates.current_level).toBe(0);
    expect(mockRpcCalls.at(-1).params.p_clock_state.isRunning).toBe(true);

    // set_level
    res = createMockRes();
    await clockHandler({ method: 'POST', query: { id: 'tourney-1' }, body: { action: 'set_level', level: 2 } }, res);
    expect(res.statusCode).toBe(200);
    expect(mockRpcCalls.at(-1).params.p_updates.current_level).toBe(2);
    expect(mockRpcCalls.at(-1).params.p_clock_state.isRunning).toBe(true);

    // set_time (jump to 10:00 on a 20:00 level)
    res = createMockRes();
    await clockHandler({ method: 'POST', query: { id: 'tourney-1' }, body: { action: 'set_time', seconds: 600 } }, res);
    expect(res.statusCode).toBe(200);
    const setTimeClock = mockRpcCalls.at(-1).params.p_clock_state;
    expect(setTimeClock.isRunning).toBe(true);
    const elapsedMs = Date.now() - new Date(setTimeClock.levelStartedAt).getTime();
    expect(elapsedMs).toBeGreaterThan(590_000);
    expect(elapsedMs).toBeLessThan(610_000);

    // add_time
    res = createMockRes();
    await clockHandler({ method: 'POST', query: { id: 'tourney-1' }, body: { action: 'add_time', seconds: 60 } }, res);
    expect(res.statusCode).toBe(200);
  });

  it('supports start_break and end_break on final_table without losing final_table status', async () => {
    let res = createMockRes();
    await clockHandler({ method: 'POST', query: { id: 'tourney-1' }, body: { action: 'start_break' } }, res);
    expect(res.statusCode).toBe(200);
    const startWrite = mockRpcCalls.at(-1).params;
    expect(startWrite.p_updates.status).toBe('paused');
    expect(startWrite.p_clock_state.on_break).toBe(true);
    expect(startWrite.p_clock_state.pre_break_status).toBe('final_table');

    mockTournament.status = 'paused';
    mockTournament.settings.clock_state = startWrite.p_clock_state;

    res = createMockRes();
    await clockHandler({ method: 'POST', query: { id: 'tourney-1' }, body: { action: 'end_break' } }, res);
    expect(res.statusCode).toBe(200);
    const endWrite = mockRpcCalls.at(-1).params;
    expect(endWrite.p_updates.status).toBe('final_table');
    expect(endWrite.p_clock_state.on_break).toBe(false);
    expect(endWrite.p_clock_state.isRunning).toBe(true);
  });
});

describe('P0-02 & P0-22: floor-view reports not_started for unstarted events and alerts.final_table', () => {
  it.each(['commander_tournaments', 'commander_tournament_entries', 'commander_tables'])('reports a failed %s read as unavailable', async table => {
    unavailableTable = table;
    mockEntries = [{ id:'ticket', status:'active', table_number:1, seat_number:2 }];
    const res = createMockRes();
    await floorViewHandler({ method:'GET', query:{ id:'tourney-1', include:'tables,entries' } }, res);
    expect(res.statusCode).toBe(503);
    expect(res.body.success).toBe(false);
    expect(res.body.data).toBeUndefined();
  });

  it('emits clock_state.status = not_started for scheduled / registration tournaments without levelStartedAt', async () => {
    for (const status of ['scheduled', 'registration']) {
      mockTournament.status = status;
      mockTournament.settings = {};
      const res = createMockRes();
      await floorViewHandler({ method: 'GET', query: { id: 'tourney-1', include: 'tournament,clock,alerts' } }, res);
      expect(res.statusCode).toBe(200);
      expect(res.body.data.clock.clock_state.status).toBe('not_started');
      expect(res.body.data.alerts.final_table).toBe(false);
    }
  });

  it('emits alerts.final_table = true when tournament.status === final_table', async () => {
    mockTournament.status = 'final_table';
    const res = createMockRes();
    await floorViewHandler({ method: 'GET', query: { id: 'tourney-1', include: 'tournament,clock,alerts' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.alerts.final_table).toBe(true);
  });
});

describe('P0-17: balance-execute accepts registered seated players matching balance-suggest', () => {
  it('moves a registered player holding a seat without rejecting as not active', async () => {
    mockEntries = [
      { id: 'entry-reg-1', player_name: 'Registered Alice', table_number: 2, seat_number: 4, status: 'registered', metadata: {} },
    ];
    const res = createMockRes();
    await balanceExecuteHandler({
      method: 'POST',
      query: { id: 'tourney-1' },
      body: { moves: [{ entry_id: 'entry-reg-1', to_table: 1, to_seat: 7 }] },
    }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.executed).toBe(1);
    expect(res.body.data.failed).toBe(0);
  });
});

describe('P0-16: convert-waitlist supports walk-in cash waitlist rows without player_id', () => {
  it('registers a walk-in waitlist row via player_name instead of skipping as NO_LINKED_ACCOUNT', async () => {
    mockTournament.status = 'registration';
    mockTournament.buyin_amount = 0;
    mockTournament.buyin_fee = 0;
    mockWaitlistRows = [
      {
        id: 'wl-walkin-1',
        player_id: null,
        player_name: 'Walk-In Dan',
        player_phone: '555-0199',
        status: 'waiting',
        game_type: 'NLH',
        stakes: '1/3',
        signup_method: 'walk_in',
        notes: null,
        created_at: new Date().toISOString(),
        position: 1,
      },
    ];
    const res = createMockRes();
    await convertWaitlistHandler({
      method: 'POST',
      query: { id: 'tourney-1' },
      body: { waitlist_ids: ['wl-walkin-1'], payment_method: 'cash' },
    }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.converted).toHaveLength(1);
    expect(res.body.data.skipped).toHaveLength(0);
    expect(res.body.data.converted[0].player_name).toBe('Walk-In Dan');
  });
});

describe('P0-03, P0-13/14/15/17 & P1 UI contracts across TD Pages 8-12', () => {
  const TD_PAGES = [
    'pages/commander/td/[tournamentId]/index.js',
    'pages/commander/td/[tournamentId]/clock.js',
    'pages/commander/td/[tournamentId]/players.js',
    'pages/commander/cashier/[tournamentId]/register.js',
    'pages/commander/td/[tournamentId]/tables.js',
  ];

  it('never passes bare onClick={fetchFloor} (P0-03) and wraps loading state in CommanderLayout', () => {
    for (const file of TD_PAGES) {
      const src = read(file);
      expect(src, `${file} bare onClick={fetchFloor}`).not.toMatch(/onClick=\{fetchFloor\}/);
      expect(src, `${file} CommanderLayout on loading`).toMatch(/if \(loading\) \{[\s\S]{0,120}<CommanderLayout/);
    }
  });

  it('safely extracts string error messages instead of rendering raw {code, message} objects (P0-13/14/15/17)', () => {
    for (const file of TD_PAGES) {
      const src = read(file);
      expect(src, `${file} extractErrorMessage`).toMatch(/extractErrorMessage/);
      expect(src, `${file} raw json.error in toast`).not.toMatch(/text:\s*(?:json|res|elimJson)\.error\s*\|\|/);
    }
  });

  it('TD Clock handles not_started -> start, mutes embedded iframe, and exposes P1 upgrades', () => {
    const src = read('pages/commander/td/[tournamentId]/clock.js');
    expect(src).toContain('clock-display?preview=1&muted=1');
    expect(src).toMatch(/isNotStarted \? 'start'/);
    expect(src).toContain("clockAction('set_level'");
    expect(src).toContain("clockAction('set_time'");
    expect(src).toContain("'start_break'");
    expect(src).toContain("'end_break'");
    expect(src).toContain("e.code === 'Space'");
    expect(src).toContain("e.key === 'ArrowRight'");
    expect(src).toContain("e.key === 'ArrowLeft'");
    expect(src).toContain('Shot Clock');
  });

  it('TD Register exposes P1 automatic re-entry detection, Late-Reg countdown, paymentMethods, and thermal ticket print', () => {
    const src = read('pages/commander/cashier/[tournamentId]/register.js');
    expect(src).toContain('CASH_TX_PAYMENT_METHOD_OPTIONS');
    expect(src).toContain('Late-Reg Open');
    expect(src).toContain('Process Re-Entry #');
    expect(src).toContain('/api/commander/print-jobs');
    expect(src).toContain('Auto-Print Tournament Receipt On Register');
  });

  it('TD Control Center wires Player Push Notification modal, Floor Announcement banner, and status controls', () => {
    const src = read('pages/commander/td/[tournamentId]/index.js');
    expect(src).toContain('/api/commander/tournaments/${tournamentId}/notify');
    expect(src).toContain('Push Alert To Players');
    expect(src).toContain('Floor-Wide Announcement');
    expect(src).toContain('Floor Controls');
    expect(src).toContain("'start_break'");
    expect(src).toContain("'end_break'");
  });

  it('TD Tables avoids in-place state sort mutation, uses ConfirmDialog, and exposes Break Order + Final Table Redraw', () => {
    const src = read('pages/commander/td/[tournamentId]/tables.js');
    expect(src).toContain('[...selectedTable.players]');
    expect(src).not.toMatch(/if\s*\(\s*!confirm\(/);
    expect(src).toContain('requestConfirm(');
    expect(src).toContain('break_order');
    expect(src).toContain('Final Table Redraw');
  });
});
