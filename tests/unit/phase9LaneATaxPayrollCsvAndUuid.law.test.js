/**
 * Phase 9 Lane A Forensic Anti-Regression Law Suite
 *
 * Enforces permanent source-code and behavioral laws across:
 *   - P9-01: Multi-page (>1,000 rows; 2,250 rows across 3 pages) PostgREST anti-truncation
 *            (`readAllPages`) on `members/[id]/win-loss-statement.js`, `player/tax-statement.js`,
 *            and `promotions/escrow-ledger.js` with penny-exact financial conservation.
 *   - P9-02: Multi-page (>1,000 rows; 2,250 rows across 3 pages) payroll & nightly toke
 *            settlement anti-truncation (`staff/payroll.js` + `dealers/toke-settlement.js`),
 *            CSV export audit logging (`logAudit`), optional mock table resilience, and
 *            `400 INVALID_TOURNAMENT_ID` UUID entry guards on `dealers/toke-settlement.js`.
 *   - P9-03: Repo-wide CSV spreadsheet formula-injection seal (`csvSafe.js`) neutralizing
 *            `=`, `+`, `-`, `@`, `\t`, `\r`, and whitespace-prefixed formula payloads while
 *            preserving signed numeric literals across all 10 export surfaces.
 *   - P9-04: PostgreSQL `22P02` malformed-UUID `400` entry guards BEFORE `.eq(...)` on
 *            `tables/balance-advisor.js`, `tournaments/[id]/entries/[entryId]/receipt.js`,
 *            `admin/webhooks/[id]/replay.js`, and `admin/api-keys/[id].js`.
 *   - P9-05: TypeScript `// @ts-check` API hardening wave 4 (`>= 60` `pages/api/**` handlers
 *            carrying `// @ts-check` at line 1 with zero ts-suppression pragmas).
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');
const readRepo = (relPath) => readFileSync(join(ROOT, relPath), 'utf8');

function walkFiles(dir, exts, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, exts, out);
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

const mockState = vi.hoisted(() => ({
  sb: null,
  staff: null,
  user: null,
  adminScope: { ok: true, isPlatformAdmin: true, venueIds: [101], staff: null },
  auditCalls: [],
  staffAuditCalls: [],
  eqCalls: [],
}));

/**
 * Strict PostgREST simulator enforcing a hard `maxRows = 1000` per-request cap,
 * exactly matching production PostgREST `db-max-rows = 1000`. Any route that uses
 * a single `.limit(1000)` instead of `readAllPages` silently drops rows > 1,000!
 */
function createPostgrestMaxRowsMock(seedTables = {}, { maxRows = 1000, rpcHandlers = {} } = {}) {
  const tables = {};
  for (const [k, v] of Object.entries(seedTables)) {
    tables[k] = v === '__OMIT__' ? '__OMIT__' : (Array.isArray(v) ? v.map((r) => ({ ...r })) : []);
  }

  function resolveCol(row, col) {
    if (typeof col === 'string' && col.includes('->>')) {
      const [jsonCol, key] = col.split('->>');
      return row?.[jsonCol]?.[key];
    }
    return row?.[col];
  }

  function from(tableName) {
    if (tables[tableName] === '__OMIT__') return null;
    const predicates = [];
    const orders = [];
    let reqLimit = null;
    let reqRange = null;
    let op = 'select';
    let writePayload = null;
    let singleMode = null;

    const execute = () => {
      const rows = Array.isArray(tables[tableName]) ? tables[tableName] : (tables[tableName] = []);
      if (op === 'insert') {
        const items = Array.isArray(writePayload) ? writePayload : [writePayload];
        const inserted = items.map((item, idx) => ({
          id: item?.id || `${tableName}-ins-${String(rows.length + idx + 1).padStart(6, '0')}`,
          created_at: item?.created_at || '2026-12-28T23:59:00.000Z',
          ...item,
        }));
        rows.push(...inserted);
        return { data: singleMode ? (inserted[0] || null) : inserted, error: null };
      }

      if (op === 'update') {
        const updated = [];
        for (let i = 0; i < rows.length; i += 1) {
          if (predicates.every((fn) => fn(rows[i]))) {
            rows[i] = { ...rows[i], ...writePayload };
            updated.push({ ...rows[i] });
          }
        }
        return { data: singleMode ? (updated[0] || null) : updated, error: null };
      }

      let matched = rows.filter((r) => predicates.every((fn) => fn(r))).map((r) => ({ ...r }));
      if (orders.length > 0) {
        matched.sort((a, b) => {
          for (const [col, asc] of orders) {
            const va = resolveCol(a, col);
            const vb = resolveCol(b, col);
            if (va === vb) continue;
            if (va == null) return -1;
            if (vb == null) return 1;
            const cmp = typeof va === 'number' && typeof vb === 'number'
              ? va - vb
              : String(va).localeCompare(String(vb));
            if (cmp !== 0) return asc ? cmp : -cmp;
          }
          return 0;
        });
      }

      if (reqRange) {
        const [fromIdx, toIdx] = reqRange;
        matched = matched.slice(fromIdx, Math.min(toIdx + 1, fromIdx + maxRows));
      } else {
        const effectiveCap = reqLimit !== null ? Math.min(reqLimit, maxRows) : maxRows;
        matched = matched.slice(0, effectiveCap);
      }

      if (singleMode) {
        return { data: matched[0] ?? null, error: null };
      }
      return { data: matched, error: null };
    };

    const builder = {
      select() { return builder; },
      insert(payload) { op = 'insert'; writePayload = payload; return builder; },
      update(payload) { op = 'update'; writePayload = payload; return builder; },
      delete() { op = 'delete'; return builder; },
      eq(col, val) {
        mockState.eqCalls.push({ table: tableName, col, val });
        predicates.push((r) => String(resolveCol(r, col)) === String(val));
        return builder;
      },
      neq(col, val) {
        predicates.push((r) => String(resolveCol(r, col)) !== String(val));
        return builder;
      },
      in(col, vals) {
        const set = new Set((vals || []).map(String));
        predicates.push((r) => set.has(String(resolveCol(r, col))));
        return builder;
      },
      is(col, val) {
        predicates.push((r) => (val === null ? resolveCol(r, col) == null : resolveCol(r, col) === val));
        return builder;
      },
      gt(col, val) {
        predicates.push((r) => {
          const cell = resolveCol(r, col);
          if (cell == null) return false;
          return typeof cell === 'number' && typeof val === 'number'
            ? cell > val
            : String(cell) > String(val);
        });
        return builder;
      },
      gte(col, val) {
        predicates.push((r) => String(resolveCol(r, col) ?? '') >= String(val));
        return builder;
      },
      lt(col, val) {
        predicates.push((r) => String(resolveCol(r, col) ?? '') < String(val));
        return builder;
      },
      lte(col, val) {
        predicates.push((r) => String(resolveCol(r, col) ?? '') <= String(val));
        return builder;
      },
      ilike(col, pattern) {
        const escaped = String(pattern)
          .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          .replace(/%/g, '.*')
          .replace(/_/g, '.');
        const re = new RegExp(`^${escaped}$`, 'i');
        predicates.push((r) => re.test(String(resolveCol(r, col) ?? '')));
        return builder;
      },
      like(col, pattern) {
        const escaped = String(pattern)
          .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          .replace(/%/g, '.*');
        const re = new RegExp(`^${escaped}$`);
        predicates.push((r) => re.test(String(resolveCol(r, col) ?? '')));
        return builder;
      },
      or() { return builder; },
      not(col, opName, val) {
        if (opName === 'is' && val === null) {
          predicates.push((r) => resolveCol(r, col) != null);
        }
        return builder;
      },
      order(col, opts = {}) {
        orders.push([col, opts.ascending !== false]);
        return builder;
      },
      range(fromIdx, toIdx) {
        reqRange = [Number(fromIdx), Number(toIdx)];
        return builder;
      },
      limit(n) {
        reqLimit = Number(n);
        return builder;
      },
      maybeSingle() {
        singleMode = 'maybeSingle';
        return Promise.resolve(execute());
      },
      single() {
        singleMode = 'single';
        return Promise.resolve(execute());
      },
      then(onFulfilled, onRejected) {
        return Promise.resolve(execute()).then(onFulfilled, onRejected);
      },
    };
    return builder;
  }

  return {
    tables,
    from,
    async rpc(fnName, args = {}) {
      if (typeof rpcHandlers[fnName] === 'function') {
        return rpcHandlers[fnName](args, tables);
      }
      return { data: null, error: null };
    },
  };
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => new Proxy({}, {
    get(_t, prop) {
      return mockState.sb ? mockState.sb[prop] : undefined;
    },
  }),
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {} },
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));

vi.mock('../../src/lib/commander/auth', async (orig) => {
  const actual = await orig();
  return {
    ...actual,
    guardStaff: async (_req, res) => {
      if (!mockState.staff) {
        res.status(401).json({ success: false, error: 'Unauthorized' });
        return null;
      }
      return mockState.staff;
    },
    guardUser: async (_req, res) => {
      if (!mockState.user) {
        res.status(401).json({ success: false, error: 'Unauthorized' });
        return null;
      }
      return mockState.user;
    },
  };
});

vi.mock('../../src/lib/commander/adminAuth', () => ({
  resolveAdminScope: async () => mockState.adminScope,
  isVenueAllowedInScope: () => true,
}));

vi.mock('../../src/lib/commander/audit', () => ({
  logAudit: async (entry) => {
    mockState.auditCalls.push(entry);
  },
  logAction: async (action, details) => {
    mockState.auditCalls.push({ action, details });
  },
}));

vi.mock('../../src/lib/commander/staffAudit', () => ({
  recordStaffAction: async (entry) => {
    mockState.staffAuditCalls.push(entry);
  },
}));

vi.mock('../../src/lib/commander/venueRealtimePulse', () => ({
  fireServerVenuePulse: async () => ({ ok: true }),
}));

function invokeHandler(handler, { method = 'GET', query = {}, body = undefined, headers = {} } = {}) {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    rawBody: null,
    headersSent: false,
    setHeader(k, v) {
      this.headers[String(k).toLowerCase()] = v;
      return this;
    },
    getHeader(k) {
      return this.headers[String(k).toLowerCase()];
    },
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(payload) {
      this.body = payload;
      this.headersSent = true;
      return this;
    },
    send(payload) {
      this.rawBody = payload;
      this.headersSent = true;
      return this;
    },
  };
  const req = {
    method,
    query,
    body,
    headers: { 'x-forwarded-for': '127.0.0.1', ...headers },
    socket: { remoteAddress: '127.0.0.1' },
  };
  return Promise.resolve(handler(req, res)).then(() => res);
}

const { default: memberWinLossHandler } = await import('../../pages/api/members/[id]/win-loss-statement.js');
const {
  default: playerTaxStatementHandler,
  verifyTaxStatementCode,
} = await import('../../pages/api/player/tax-statement.js');
const { default: escrowLedgerHandler } = await import('../../pages/api/promotions/escrow-ledger.js');
const { default: staffPayrollHandler } = await import('../../pages/api/staff/payroll.js');
const { default: tokeSettlementHandler } = await import('../../pages/api/dealers/toke-settlement.js');
const { default: balanceAdvisorHandler } = await import('../../pages/api/tables/balance-advisor.js');
const { default: receiptHandler } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/receipt.js');
const { default: webhookReplayHandler } = await import('../../pages/api/admin/webhooks/[id]/replay.js');
const { default: apiKeyDeleteHandler } = await import('../../pages/api/admin/api-keys/[id].js');

const { csvEscape, csvSafeCell, buildIncidentsExportCsv } = await import('../../src/lib/commander/csvSafe.js');
const { formatForm8027Csv } = await import('../../src/lib/commander/irsIrisGenerator.js');
const { formatPayrollCsv } = await import('../../pages/api/exports/payroll.js');
const { buildGpiAndCardPlayerExport } = await import('../../src/lib/commander/seriesOverlayAndGpi.js');
const { buildHendonMobCSV } = await import('../../pages/api/exports/hendon-mob.js');
const { buildLeagueAuditCsvBundle } = await import('../../src/lib/commander/leagueEscrow.js');
const { buildIrsIrisW2gCsv } = await import('../../src/lib/commander/irsEfileExport.js');
const { buildVenue1099MiscCsv } = await import('../../src/lib/commander/promo1099MiscAggregator.js');
const { buildFincenCtrCsv } = await import('../../src/lib/commander/fincenExport.js');
const { buildTaxPacketCsv, escapeCsvCell: escapeTaxPacketCell } = await import('../../pages/api/reports/tax-packet.js');
const {
  buildTdClockAuditCsv,
  escapeCsvCell: escapeTdDrawerCell,
} = await import('../../src/components/commander/td/TdWave2OperationsDrawer.jsx');

const SAVED_ENV = {
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  COMMANDER_STAFF_SESSION_SECRET: process.env.COMMANDER_STAFF_SESSION_SECRET,
};

const VENUE_ID = 101;
const STAFF_MANAGER = {
  id: '11111111-1111-4111-8111-111111111111',
  venue_id: VENUE_ID,
  role: 'manager',
  display_name: 'Morgan Manager',
  is_active: true,
};
const MEMBER_ID = '22222222-2222-4222-8222-222222222222';
const PLAYER_ID = '33333333-3333-4333-8333-333333333333';

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'phase9-lane-a-test-service-role-key';
  process.env.COMMANDER_STAFF_SESSION_SECRET = 'phase9-lane-a-test-session-secret-0123456789abcdef';
  mockState.staff = { ...STAFF_MANAGER };
  mockState.user = { id: PLAYER_ID, email: 'grinder@example.com' };
  mockState.adminScope = { ok: true, isPlatformAdmin: true, venueIds: [VENUE_ID], staff: STAFF_MANAGER };
  mockState.auditCalls = [];
  mockState.staffAuditCalls = [];
  mockState.eqCalls = [];
  mockState.sb = createPostgrestMaxRowsMock({});
});

afterEach(() => {
  for (const [k, v] of Object.entries(SAVED_ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

// ============================================================================
// P9-01: Annual Tax/CPA Statement & Jackpot Escrow 1,000-Row Anti-Truncation
// ============================================================================
describe('P9-01: Annual Tax/CPA Statement & Jackpot Escrow >1,000-Row Anti-Truncation (readAllPages)', () => {
  it('aggregates 2,250 cash transactions, 1,150 tournament entries across 250 tournaments, and 1,050 W-2G events in members/[id]/win-loss-statement without truncation', async () => {
    const cashTxs = Array.from({ length: 2250 }, (_, idx) => {
      const isBuyin = idx % 2 === 0;
      return {
        id: `ctx-${String(idx + 1).padStart(6, '0')}`,
        venue_id: VENUE_ID,
        session_id: `sess-${String((idx % 300) + 1).padStart(4, '0')}`,
        tournament_id: null,
        type: isBuyin ? 'buy_in' : 'cash_out',
        amount: isBuyin ? 100 : 140,
        payment_method: 'cash',
        notes: `[MEMBER:${MEMBER_ID}] Cage Slip`,
        voided_at: null,
        created_at: '2026-06-15T18:00:00.000Z',
      };
    });

    // 250 distinct tournaments (> 200 single-chunk ceiling)
    const tournaments = Array.from({ length: 250 }, (_, idx) => ({
      id: `trn-${String(idx + 1).padStart(5, '0')}`,
      venue_id: VENUE_ID,
      name: `Daily Deepstack #${idx + 1}`,
      buyin_amount: 100,
      buyin_fee: 20,
      rebuy_amount: 100,
      addon_amount: 100,
      scheduled_start: '2026-07-01T18:00:00.000Z',
      status: 'completed',
    }));

    const entries = Array.from({ length: 1150 }, (_, idx) => ({
      id: `ent-${String(idx + 1).padStart(6, '0')}`,
      tournament_id: `trn-${String((idx % 250) + 1).padStart(5, '0')}`,
      player_id: PLAYER_ID,
      player_name: 'Elena Grinder',
      status: 'cashed',
      rebuy_count: 0,
      rebuy_fees: 0,
      addon_taken: false,
      payout_amount: 200,
      bounty_winnings: 0,
      registered_at: '2026-07-01T17:30:00.000Z',
      created_at: '2026-07-01T17:30:00.000Z',
    }));

    const taxEvents = Array.from({ length: 1050 }, (_, idx) => ({
      id: `tax-${String(idx + 1).padStart(6, '0')}`,
      venue_id: VENUE_ID,
      member_id: MEMBER_ID,
      event_type: 'tournament_win',
      event_date: '2026-07-01',
      gross_amount: 6000,
      buy_in: 500,
      net_amount: 5500,
      withholding_amount: 100,
      tin_ciphertext_v1: 'v1:SECRET.DO_NOT_LEAK.TAG123',
      created_at: '2026-07-01T23:00:00.000Z',
    }));

    mockState.sb = createPostgrestMaxRowsMock(
      {
        commander_members: [
          {
            id: MEMBER_ID,
            venue_id: VENUE_ID,
            user_id: PLAYER_ID,
            member_number: 'M-9001',
            first_name: 'Elena',
            last_name: 'Grinder',
          },
        ],
        poker_venues: [{ id: VENUE_ID, name: 'Cobalt Flagship Room' }],
        commander_cash_transactions: cashTxs,
        commander_tournaments: tournaments,
        commander_tournament_entries: entries,
        commander_tax_events: taxEvents,
      },
      { maxRows: 1000 },
    );

    const res = await invokeHandler(memberWinLossHandler, {
      method: 'GET',
      query: { id: MEMBER_ID, venue_id: String(VENUE_ID), tax_year: '2026', format: 'json' },
    });

    expect(res.statusCode).toBe(200);
    const data = res.body.data;
    // 1,125 * $100 = $112,500 buy-in; 1,125 * $140 = $157,500 cash-out; net = +$45,000 across 300 sessions
    expect(data.cash_summary).toEqual({
      buyInTotal: 112500,
      cashOutTotal: 157500,
      netCashWinLoss: 45000,
      sessionCount: 300,
    });
    // All 250 tournaments enriched ($100 + $20 = $120 buy-in * 1,150 = $138,000; $200 * 1,150 = $230,000; net = +$92,000)
    expect(data.statement.total_events).toBe(1150);
    expect(data.statement.total_buyins).toBe(138000);
    expect(data.statement.total_cashes).toBe(230000);
    expect(data.statement.netWinLoss).toBe(92000);
    // All 1,050 W-2G forms aggregated ($6,000 * 1,050 = $6,300,000; withheld = $105,000)
    expect(data.w2g_summary).toEqual({
      formsCount: 1050,
      reportableGrossTotal: 6300000,
      federalWithheldTotal: 105000,
    });
    expect(data.combined_net_win_loss).toBe(137000);
    expect(JSON.stringify(res.body)).not.toContain('DO_NOT_LEAK');
  });

  it('aggregates 2,250 cash transactions across 1,250 sessions (>200 sessionIds), 1,100 entries, and 1,050 W-2G rows in player/tax-statement with authentic VER-TAX signature', async () => {
    const sessions = Array.from({ length: 1250 }, (_, idx) => ({
      id: `sess-${String(idx + 1).padStart(6, '0')}`,
      venue_id: VENUE_ID,
      member_id: MEMBER_ID,
      started_at: '2026-05-10T18:00:00.000Z',
      ended_at: '2026-05-10T20:00:00.000Z',
      duration_minutes: 120,
      status: 'completed',
    }));

    // Seed half via [MEMBER:<id>] tag and half via session_id WITHOUT notes tag (across sessions #1..#1125, well past slice(0, 200)!)
    const cashTxs = Array.from({ length: 2250 }, (_, idx) => {
      const isBuyin = idx % 2 === 0;
      const viaSessionOnly = idx >= 1000;
      return {
        id: `ptx-${String(idx + 1).padStart(6, '0')}`,
        venue_id: VENUE_ID,
        session_id: `sess-${String((idx % 1250) + 1).padStart(6, '0')}`,
        tournament_id: null,
        type: isBuyin ? 'buy_in' : 'cash_out',
        amount: isBuyin ? 50 : 75,
        payment_method: 'cash',
        notes: viaSessionOnly ? 'Session Cage Slip' : `[MEMBER:${MEMBER_ID}] Tagged Slip`,
        voided_at: null,
        created_at: '2026-05-10T19:00:00.000Z',
      };
    });

    const entries = Array.from({ length: 1100 }, (_, idx) => ({
      id: `pent-${String(idx + 1).padStart(6, '0')}`,
      tournament_id: 'trn-main-2026',
      player_id: idx < 600 ? PLAYER_ID : null,
      status: 'eliminated',
      total_invested: 100,
      payout_amount: 150,
      bounty_winnings: 0,
      finish_position: 10,
      registered_at: '2026-08-15T18:00:00.000Z',
      metadata: idx >= 600 ? { member_id: MEMBER_ID } : {},
    }));

    const taxEvents = Array.from({ length: 1050 }, (_, idx) => ({
      id: `ptax-${String(idx + 1).padStart(6, '0')}`,
      venue_id: VENUE_ID,
      player_id: PLAYER_ID,
      event_type: 'tournament_win',
      event_date: '2026-08-15',
      gross_amount: 5500,
      buy_in: 500,
      net_amount: 5000,
      withholding_amount: 0,
      w2g_generated: true,
    }));

    mockState.sb = createPostgrestMaxRowsMock(
      {
        poker_venues: [{ id: VENUE_ID, name: 'Cobalt Flagship Room', city: 'Austin', state: 'TX' }],
        commander_members: [
          { id: MEMBER_ID, venue_id: VENUE_ID, user_id: PLAYER_ID, first_name: 'Elena', last_name: 'Grinder' },
        ],
        commander_table_sessions: sessions,
        commander_cash_transactions: cashTxs,
        commander_tournaments: [
          {
            id: 'trn-main-2026',
            venue_id: VENUE_ID,
            name: 'Championship Main',
            buyin_amount: 90,
            buyin_fee: 10,
            scheduled_start: '2026-08-15T18:00:00.000Z',
            status: 'completed',
          },
        ],
        commander_tournament_entries: entries,
        commander_tax_events: taxEvents,
        commander_satellite_tickets: [],
      },
      { maxRows: 1000 },
    );

    const res = await invokeHandler(playerTaxStatementHandler, {
      method: 'GET',
      query: { year: '2026', format: 'json' },
    });

    expect(res.statusCode).toBe(200);
    const stmt = res.body.data;
    expect(stmt.truncated).toBe(false);
    // Cash: 1,125 * 5,000c = 5,625,000c buy-in; 1,125 * 7,500c = 8,437,500c cash-out; cash net = +2,812,500c
    // Tournament: 1,100 * 10,000c = 11,000,000c buy-in; 1,100 * 15,000c = 16,500,000c payout; tourney net = +5,500,000c
    // Combined net = 8,312,500c
    expect(stmt.totals).toMatchObject({
      cash_sessions_count: 1250,
      cash_buyin_cents: 5625000,
      cash_out_cents: 8437500,
      cash_net_cents: 2812500,
      tournament_entries_count: 1100,
      tournament_buyin_cents: 11000000,
      tournament_payout_cents: 16500000,
      tournament_net_cents: 5500000,
      w2g_count: 1050,
      w2g_gross_cents: 577500000,
      net_cents: 8312500,
      truncated: false,
    });
    expect(
      verifyTaxStatementCode({
        verifyCode: stmt.verify_code,
        playerId: PLAYER_ID,
        year: 2026,
        netCents: 8312500,
      }).valid,
    ).toBe(true);
  });

  it('reconciles 2,250 jackpot escrow rows across 3 pages in promotions/escrow-ledger (GET & POST) with newest-first balance_after_cents', async () => {
    let runningBalance = 0;
    const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
    const ledgerRows = Array.from({ length: 2250 }, (_, idx) => {
      const isPayout = idx >= 2000;
      const amt = isPayout ? 1000 : 500;
      runningBalance += isPayout ? -amt : amt;
      return {
        id: `esc-${String(idx + 1).padStart(6, '0')}`,
        venue_id: VENUE_ID,
        pool_key: 'main_jackpot',
        entry_type: isPayout ? 'payout' : 'drop',
        amount_cents: amt,
        balance_after_cents: runningBalance,
        business_date: '2026-12-28',
        created_at: new Date(baseMs + idx * 1000).toISOString(),
      };
    });
    // 2,000 * 500 = 1,000,000 drops; 250 * 1,000 = 250,000 payouts; balance = 750,000 cents
    expect(runningBalance).toBe(750000);

    mockState.sb = createPostgrestMaxRowsMock(
      { commander_jackpot_ledger: ledgerRows },
      {
        maxRows: 1000,
        rpcHandlers: {
          commander_append_jackpot_escrow_entry: (args, tables) => {
            const nextBal = 750000 + args.p_amount_cents;
            const entry = {
              id: 'esc-002251',
              venue_id: args.p_venue_id,
              pool_key: args.p_pool_key,
              entry_type: args.p_entry_type,
              amount_cents: args.p_amount_cents,
              balance_after_cents: nextBal,
              business_date: args.p_business_date,
              created_at: new Date(baseMs + 2251 * 1000).toISOString(),
            };
            tables.commander_jackpot_ledger.push(entry);
            return { data: entry, error: null };
          },
        },
      },
    );

    const getRes = await invokeHandler(escrowLedgerHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_ID) },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.total_drops_cents).toBe(1000000);
    expect(getRes.body.data.total_payouts_cents).toBe(250000);
    expect(getRes.body.data.held_escrow_balance_cents).toBe(750000);
    expect(getRes.body.data.pools[0].latest_balance_after_cents).toBe(750000);
    expect(getRes.body.data.pools[0].invariant_matches_latest).toBe(true);
    expect(getRes.body.data.entries).toHaveLength(200);
    expect(getRes.body.data.entries[0].id).toBe('esc-002250');

    const postRes = await invokeHandler(escrowLedgerHandler, {
      method: 'POST',
      body: {
        venue_id: VENUE_ID,
        pool_key: 'main_jackpot',
        entry_type: 'drop',
        amount_cents: 2500,
        business_date: '2026-12-28',
      },
    });
    expect(postRes.statusCode).toBe(201);
    expect(postRes.body.data.held_escrow_balance_cents).toBe(752500);
    expect(postRes.body.data.pools[0].invariant_matches_latest).toBe(true);
  });
});

// ============================================================================
// P9-02: Multi-Week Payroll & Nightly Toke Settlement Anti-Truncation + UUID
// ============================================================================
describe('P9-02: Multi-Week Payroll & Nightly Toke Settlement Anti-Truncation + Audit/UUID Hardening', () => {
  it('reads 2,250 rotations & toke settlements across 3 pages in staff/payroll, logs CSV export audit, and gracefully degrades when optional tables are omitted', async () => {
    const rotations = Array.from({ length: 2250 }, (_, idx) => ({
      id: `rot-${String(idx + 1).padStart(6, '0')}`,
      venue_id: VENUE_ID,
      dealer_id: 'dlr-1',
      dealer_name: 'Dana Dealer',
      started_at: '2026-12-20T14:00:00.000Z',
      ended_at: '2026-12-20T14:30:00.000Z',
      duration_minutes: 30,
    }));
    const tokes = Array.from({ length: 1200 }, (_, idx) => ({
      id: `tk-${String(idx + 1).padStart(6, '0')}`,
      venue_id: VENUE_ID,
      business_date: '2026-12-20',
      settlement_type: 'cash_chip_tipout',
      staff_id: 'st-dana',
      dealer_id: 'dlr-1',
      dealer_name: 'Dana Dealer',
      downs_dealt: 1,
      gross_amount_cents: 1000,
      declared_tips_cents: 1000,
      payment_method: 'cash',
      dealer_acknowledged_at: '2026-12-20T23:00:00.000Z',
    }));

    mockState.sb = createPostgrestMaxRowsMock(
      {
        commander_staff: [
          {
            id: 'st-dana',
            venue_id: VENUE_ID,
            display_name: 'Dana Dealer',
            role: 'dealer',
            hourly_rate_cents: 1500,
            dual_rate_floor_cents: 0,
            is_active: true,
          },
        ],
        commander_dealers: [
          { id: 'dlr-1', venue_id: VENUE_ID, employee_id: 'st-dana', name: 'Dana Dealer', is_active: true },
        ],
        commander_time_clock: [],
        commander_dealer_rotations: rotations,
        commander_dealer_toke_settlements: tokes,
      },
      { maxRows: 1000 },
    );

    const jsonRes = await invokeHandler(staffPayrollHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_ID), start_date: '2026-12-15', end_date: '2026-12-28', format: 'json' },
    });
    expect(jsonRes.statusCode).toBe(200);
    expect(jsonRes.body.data.employees[0].downs_dealt).toBe(2250);
    expect(jsonRes.body.data.totals.toke_gross_cents).toBe(1200000);
    expect(mockState.auditCalls).toHaveLength(0);

    // CSV export logs audit entry matching exports/payroll.js
    const csvRes = await invokeHandler(staffPayrollHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_ID), start_date: '2026-12-15', end_date: '2026-12-28', format: 'gusto' },
    });
    expect(csvRes.statusCode).toBe(200);
    expect(String(csvRes.rawBody)).toContain('Dana,Dealer');
    expect(mockState.auditCalls).toHaveLength(1);
    expect(mockState.auditCalls[0]).toMatchObject({
      venueId: VENUE_ID,
      action: 'export_dealer_dualrate_payroll',
      actionCategory: 'admin',
      targetType: 'commander_staff',
    });

    // Optional table omitted in mock still resolves cleanly
    mockState.sb = createPostgrestMaxRowsMock(
      {
        commander_staff: [
          { id: 'st-dana', venue_id: VENUE_ID, display_name: 'Dana Dealer', role: 'dealer', hourly_rate_cents: 1500, is_active: true },
        ],
        commander_dealer_rotations: rotations.slice(0, 4),
        commander_dealer_toke_settlements: '__OMIT__',
      },
      { maxRows: 1000 },
    );
    const omitRes = await invokeHandler(staffPayrollHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_ID), start_date: '2026-12-15', end_date: '2026-12-28', format: 'json' },
    });
    expect(omitRes.statusCode).toBe(200);
    expect(omitRes.body.data.employees[0].downs_dealt).toBe(4);
    expect(omitRes.body.data.employees[0].toke_gross_cents).toBe(0);
  });

  it('pages >1,000 rotations & settlements in dealers/toke-settlement and rejects malformed tournament_id with 400 INVALID_TOURNAMENT_ID on GET and POST', async () => {
    const rotations = Array.from({ length: 2250 }, (_, idx) => ({
      id: `trot-${String(idx + 1).padStart(6, '0')}`,
      venue_id: VENUE_ID,
      dealer_id: idx % 2 === 0 ? 'dlr-a' : 'dlr-b',
      dealer_name: idx % 2 === 0 ? 'Alice Dealer' : 'Bob Dealer',
      started_at: '2026-12-28T15:00:00.000Z',
      ended_at: '2026-12-28T15:30:00.000Z',
    }));
    const settlements = Array.from({ length: 1150 }, (_, idx) => ({
      id: `tset-${String(idx + 1).padStart(6, '0')}`,
      venue_id: VENUE_ID,
      business_date: '2026-12-28',
      settlement_type: 'cash_chip_tipout',
      dealer_id: 'dlr-a',
      dealer_name: 'Alice Dealer',
      downs_dealt: 1,
      gross_amount_cents: 500,
      declared_tips_cents: 500,
      created_at: new Date(Date.parse('2026-12-28T12:00:00.000Z') + idx * 1000).toISOString(),
    }));

    mockState.sb = createPostgrestMaxRowsMock(
      {
        poker_venues: [{ id: VENUE_ID, name: 'Cobalt Flagship Room' }],
        commander_dealer_rotations: rotations,
        commander_dealer_toke_settlements: settlements,
      },
      { maxRows: 1000 },
    );

    // 1. Malformed tournament_id rejected on GET before hitting commander_tables
    mockState.eqCalls = [];
    const badGet = await invokeHandler(tokeSettlementHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_ID), business_date: '2026-12-28', tournament_id: 'not-a-valid-uuid' },
    });
    expect(badGet.statusCode).toBe(400);
    expect(badGet.body.error.code).toBe('INVALID_TOURNAMENT_ID');
    expect(mockState.eqCalls.filter((c) => c.col === 'tournament_id')).toHaveLength(0);

    // 2. Malformed tournament_id rejected on POST distribute_tournament_toke_pool
    mockState.eqCalls = [];
    const badPost = await invokeHandler(tokeSettlementHandler, {
      method: 'POST',
      body: {
        venue_id: VENUE_ID,
        action: 'distribute_tournament_toke_pool',
        business_date: '2026-12-28',
        pool_amount_cents: 100000,
        tournament_id: 'invalid-uuid-22p02',
      },
    });
    expect(badPost.statusCode).toBe(400);
    expect(badPost.body.error.code).toBe('INVALID_TOURNAMENT_ID');
    expect(mockState.eqCalls.filter((c) => c.col === 'tournament_id')).toHaveLength(0);

    // 3. Valid multi-page GET aggregates all 2,250 downs & 1,150 settlements sorted newest-first
    const okGet = await invokeHandler(tokeSettlementHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_ID), business_date: '2026-12-28' },
    });
    expect(okGet.statusCode).toBe(200);
    expect(okGet.body.data.summary.total_verified_downs).toBe(2250);
    expect(okGet.body.data.summary.settlements_count).toBe(1150);
    expect(okGet.body.data.summary.total_settled_cents).toBe(575000);
    expect(okGet.body.data.settlements[0].id).toBe('tset-001150');

    // 4. Valid multi-page POST distribute_tournament_toke_pool splits across all 2,250 downs (1,125 + 1,125)
    const okPost = await invokeHandler(tokeSettlementHandler, {
      method: 'POST',
      body: {
        venue_id: VENUE_ID,
        action: 'distribute_tournament_toke_pool',
        business_date: '2026-12-28',
        pool_amount_cents: 225000,
      },
    });
    expect(okPost.statusCode).toBe(201);
    expect(okPost.body.data.split.total_downs).toBe(2250);
    expect(okPost.body.data.split.distributed_cents).toBe(225000);
  });
});

// ============================================================================
// P9-03: Repo-Wide CSV Spreadsheet Formula-Injection Seal (csvSafe.js)
// ============================================================================
describe('P9-03: Repo-Wide CSV Spreadsheet Formula-Injection Seal (csvSafe.js)', () => {
  const FORMULA_PAYLOADS = [
    "=CMD|' /C calc'!A0",
    '+1+1',
    '-2+3',
    '@SUM(A1:A9)',
    '\t=1',
    '\r=1',
  ];

  it('neutralizes all 6 formula triggers via csvSafeCell while preserving negative/positive numbers', () => {
    for (const payload of FORMULA_PAYLOADS) {
      const encoded = csvSafeCell(payload);
      expect(encoded.startsWith('"\''), `Expected ${payload} -> ${encoded} to be single-quote neutralized`).toBe(true);
      expect(csvEscape(payload)).toBe(encoded);
      expect(escapeTaxPacketCell(payload)).toBe(encoded);
      expect(escapeTdDrawerCell(payload)).toBe(encoded);
    }
    expect(csvSafeCell(-250.75)).toBe('-250.75');
    expect(csvSafeCell(0)).toBe('0');
    expect(csvSafeCell(1500)).toBe('1500');
    expect(escapeTaxPacketCell(-42.5)).toBe('-42.5');
    expect(escapeTdDrawerCell(-18)).toBe('-18');
  });

  it('neutralizes malicious formula payloads across all 10 CSV export surfaces and verifies csvSafe imports', () => {
    // 1. Form 8027 CSV (irsIrisGenerator.js)
    const form8027Csv = formatForm8027Csv({
      dealers: FORMULA_PAYLOADS.map((payload, idx) => ({
        dealerId: `dlr-${idx}`,
        dealerName: payload,
        downsDealt: 12,
        hoursWorked: 6,
        pooledTokesUsd: 240,
        declaredTipsUsd: 40,
        totalReportedTokesUsd: 280,
        effectiveHourlyTokeRate: 46.67,
        gitcaAllocatedTokesUsd: 280,
      })),
    });
    for (const payload of FORMULA_PAYLOADS) {
      expect(form8027Csv).toContain(csvSafeCell(payload));
    }

    // 2. Payroll CSV (exports/payroll.js: gusto, adp, paychex)
    for (const fmt of ['gusto', 'adp', 'paychex']) {
      const payrollCsv = formatPayrollCsv(
        FORMULA_PAYLOADS.map((payload, idx) => ({
          staff_id: payload,
          display_name: `${payload} Last`,
          role: 'dealer',
          email: '@SUM(A1:A9)',
          regular_hours: 40,
          overtime_hours: 2,
          dealing_hours: 42,
          dual_rate_floor_hours: 0,
          hourly_rate_usd: 15,
          dual_rate_floor_usd: 15,
          downs_dealt: 80 + idx,
          gross_wages_usd: 645,
          toke_pool_tips_usd: 400,
          declared_tips_usd: 120,
          total_tips_usd: 520,
          total_compensation_usd: 1165,
        })),
        fmt,
        { venueId: 101, endDate: '2026-12-28' },
      );
      for (const payload of FORMULA_PAYLOADS) {
        expect(payrollCsv).toContain(csvSafeCell(payload));
      }
    }

    // 3. GPI & CardPlayer POY CSV (exports/gpi-poy.js -> seriesOverlayAndGpi.js)
    for (const fmt of ['gpi_csv', 'cardplayer_csv']) {
      const gpiBuilt = buildGpiAndCardPlayerExport({
        tournament: { id: 't-1', name: "=CMD|' /C calc'!A0", buyin_amount: 200, buyin_fee: 30, current_entries: 50 },
        venue: { name: '+1+1', city: '-2+3', state: 'TX', country: 'USA' },
        finishedEntries: FORMULA_PAYLOADS.map((payload, idx) => ({
          id: `e-${idx}`,
          finish_position: idx + 1,
          player_name: payload,
          payout_amount: 1000,
        })),
        format: fmt,
      });
      expect(gpiBuilt.csv).toContain(csvSafeCell("=CMD|' /C calc'!A0"));
      expect(gpiBuilt.csv).toContain(csvSafeCell('@SUM(A1:A9)'));
    }

    // 4. Hendon Mob CSV (exports/hendon-mob.js)
    const hendonCsv = buildHendonMobCSV(
      {
        id: 't-hm',
        name: "=CMD|' /C calc'!A0",
        buyin_amount: 500,
        buyin_fee: 50,
        poker_venues: { name: '+1+1', city: '-2+3', state: '@SUM(A1:A9)', country: 'USA' },
      },
      FORMULA_PAYLOADS.map((payload, idx) => ({
        id: `hm-${idx}`,
        finish_position: idx + 1,
        player_name: payload,
        payout_amount: 2500,
        player_id: payload,
      })),
    );
    for (const payload of FORMULA_PAYLOADS) {
      expect(hendonCsv).toContain(csvSafeCell(payload));
    }

    // 5. League Audit CSV (exports/league-audit.js -> leagueEscrow.js)
    const leagueBundle = buildLeagueAuditCsvBundle({
      league: { id: 'lg-1', name: "=CMD|' /C calc'!A0", prize_pool: 1000 },
      standings: FORMULA_PAYLOADS.map((payload, idx) => ({
        rank: idx + 1,
        player_name: payload,
        points: 100,
        events_played: 3,
      })),
      adjustments: [
        {
          league_id: 'lg-1',
          created_at: '2026-12-28T00:00:00Z',
          player_name: '+1+1',
          adjustment_type: 'manual',
          points_delta: -25,
          reason: '-2+3',
          staff_name: '@SUM(A1:A9)',
        },
      ],
    });
    for (const payload of FORMULA_PAYLOADS) {
      expect(leagueBundle.sheets.standings).toContain(csvSafeCell(payload));
    }
    expect(leagueBundle.sheets.adjustments).toContain(',-25,');

    // 6. W-2G IRIS CSV & 1099-MISC CSV (tax/w2g.js)
    const w2gCsv = buildIrsIrisW2gCsv(
      FORMULA_PAYLOADS.map((payload, idx) => ({
        id: `w2g-${idx}`,
        player_name: payload,
        event_type: 'tournament_win',
        event_date: '2026-12-20',
        gross_amount: 8000,
        buy_in: 500,
        net_amount: 7500,
        withholding_amount: 0,
      })),
      { name: '+1+1', payer_ein: '12-3456789', address: '-2+3' },
    );
    for (const payload of FORMULA_PAYLOADS) {
      expect(w2gCsv).toContain(csvSafeCell(payload));
    }
    const misc1099Csv = buildVenue1099MiscCsv({
      year: 2026,
      payerName: "=CMD|' /C calc'!A0",
      payerEin: '12-3456789',
      recipients: [
        {
          recipient_key: 'member:1',
          member_id: MEMBER_ID,
          player_id: PLAYER_ID,
          member_number: '+1+1',
          player_name: '@SUM(A1:A9)',
          contact_email: '-2+3',
          contact_phone: '\t=1',
          rg_self_excluded: false,
          marketing_redacted: false,
          ytd_cents: 75000,
          ytd_usd: 750,
          payout_count: 2,
          requires_1099_misc: true,
          tin_on_file: true,
          tin_verification_status: 'verified_v1_encrypted',
          tin_last4: '6789',
          breakdown: {
            high_hand_cents: 75000, high_hand_usd: 750,
            splash_pot_cents: 0, splash_pot_usd: 0,
            bad_beat_cents: 0, bad_beat_usd: 0,
            hot_seat_cents: 0, hot_seat_usd: 0,
            drawing_cents: 0, drawing_usd: 0,
            mystery_draw_cents: 0, mystery_draw_usd: 0,
            freeroll_cents: 0, freeroll_usd: 0,
            other_promo_cents: 0, other_promo_usd: 0,
          },
        },
      ],
    });
    expect(misc1099Csv).toContain(csvSafeCell("=CMD|' /C calc'!A0"));
    expect(misc1099Csv).toContain(csvSafeCell('@SUM(A1:A9)'));

    // 7. FinCEN CTR Worksheet CSV (reports/ctr-filings.js -> fincenExport.js)
    const ctrCsv = buildFincenCtrCsv(
      FORMULA_PAYLOADS.map((payload, idx) => ({
        id: `ctr-${idx}`,
        business_date: '2026-12-20',
        due_date: '2027-01-04',
        player_name: payload,
        player_key: `key-${idx}`,
        total_cash_in: 12500,
        total_cash_out: 0,
        notes: payload,
      })),
      { payer_name: '+1+1', payer_ein: '12-3456789' },
      { now: '2026-12-28' },
    );
    for (const payload of FORMULA_PAYLOADS) {
      expect(ctrCsv).toContain(csvSafeCell(payload));
    }

    // 8. Tax Packet CSV (reports/tax-packet.js)
    const packetCsv = buildTaxPacketCsv({
      venue: { name: "=CMD|' /C calc'!A0", payer_ein: '12-3456789', address: '+1+1' },
      year: 2026,
      tournamentName: '-2+3',
      summary: {
        promotion_threshold: { amount: 2000, confirmed: true },
        total_buyins: 500,
        total_payouts: 8000,
        net_win_loss: 7500,
        w2g_count: FORMULA_PAYLOADS.length,
        w2g_filed_count: 0,
        w2g_pending_count: FORMULA_PAYLOADS.length,
        w2g_total_amount: 45000,
        withholding_total: 0,
        w2g_events: FORMULA_PAYLOADS.map((payload) => ({
          event_date: '2026-12-20',
          player_name: payload,
          event_type: 'tournament_win',
          tournament_name: 'Main',
          gross_amount: 8000,
          buy_in: 500,
          net_win: 7500,
          withholding_amount: 0,
          w2g_generated: false,
          player_acknowledged: false,
          source: 'tax_event',
          notes: payload,
        })),
        player_statements: [],
      },
    });
    for (const payload of FORMULA_PAYLOADS) {
      expect(packetCsv).toContain(csvSafeCell(payload));
    }

    // 9. Client Incident Management CSV (pages/commander/incidents.js)
    const incidentsCsv = buildIncidentsExportCsv(
      FORMULA_PAYLOADS.map((payload, idx) => ({
        id: idx + 1,
        created_at: '2026-12-28T20:00:00Z',
        resolved: false,
        severity: 'high',
        incident_type: 'dispute',
        table_number: 4,
        players_involved: [payload],
        action_taken: payload,
        description: payload,
        resolution: '',
      })),
    );
    for (const payload of FORMULA_PAYLOADS) {
      expect(incidentsCsv).toContain(csvSafeCell(payload));
    }
    expect(incidentsCsv).toContain('\n1,');
    const incidentsPageSrc = readRepo('pages/commander/incidents.js');
    expect(incidentsPageSrc).toContain('buildIncidentsExportCsv(filteredIncidents)');
    expect(incidentsPageSrc).not.toContain('const csvEscape = (val) => `"${String(val ?? \'\').replace(/"/g, \'""\')}"`');

    // 10. TD Wave 2 Operations Drawer Clock Audit CSV (TdWave2OperationsDrawer.jsx)
    const tdAuditCsv = buildTdClockAuditCsv(
      FORMULA_PAYLOADS.map((payload, idx) => ({
        at: '2026-12-28T21:00:00Z',
        action: 'pause',
        actor_name: payload,
        level: idx + 1,
        reason: payload,
        skew_ms: -45,
      })),
    );
    for (const payload of FORMULA_PAYLOADS) {
      expect(tdAuditCsv).toContain(csvSafeCell(payload));
    }
    expect(tdAuditCsv).toContain(',-45');

    // Verify all 10 files route through csvSafe
    const CSV_SEALED_FILES = [
      'src/lib/commander/irsIrisGenerator.js',
      'pages/commander/incidents.js',
      'src/components/commander/td/TdWave2OperationsDrawer.jsx',
      'pages/api/exports/payroll.js',
      'pages/api/exports/gpi-poy.js',
      'pages/api/exports/hendon-mob.js',
      'pages/api/exports/league-audit.js',
      'pages/api/tax/w2g.js',
      'pages/api/reports/ctr-filings.js',
      'pages/api/reports/tax-packet.js',
    ];
    for (const rel of CSV_SEALED_FILES) {
      expect(readRepo(rel), `${rel} must import from csvSafe`).toContain('csvSafe');
    }
  });
});

// ============================================================================
// P9-04: PostgreSQL 22P02 Malformed UUID 400 Entry Guards
// ============================================================================
describe('P9-04: PostgreSQL 22P02 Malformed UUID 400 Entry Guards', () => {
  const MALFORMED_IDS = [
    'not-a-uuid',
    '12345-bad',
    "'; DROP TABLE commander_tournaments;--",
    '11111111-2222-4333-8444-55555555555Z',
    '../../../etc/passwd',
  ];
  const VALID_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

  it('rejects malformed tournament_id on GET /api/tables/balance-advisor with 400 before querying Supabase', async () => {
    for (const badId of MALFORMED_IDS) {
      mockState.eqCalls = [];
      const res = await invokeHandler(balanceAdvisorHandler, {
        method: 'GET',
        query: { venue_id: String(VENUE_ID), mode: 'tournament', tournament_id: badId },
      });
      expect(res.statusCode, `balance-advisor must reject ${badId}`).toBe(400);
      expect(res.body.success).toBe(false);
      expect(mockState.eqCalls).toHaveLength(0);
    }
  });

  it('rejects malformed id or entryId on GET /api/tournaments/[id]/entries/[entryId]/receipt with 400 before querying Supabase', async () => {
    for (const badId of MALFORMED_IDS) {
      mockState.eqCalls = [];
      const badTourneyRes = await invokeHandler(receiptHandler, {
        method: 'GET',
        query: { id: badId, entryId: VALID_UUID },
      });
      expect(badTourneyRes.statusCode, `receipt must reject tournament id ${badId}`).toBe(400);
      expect(badTourneyRes.body.success).toBe(false);
      expect(mockState.eqCalls).toHaveLength(0);

      const badEntryRes = await invokeHandler(receiptHandler, {
        method: 'GET',
        query: { id: VALID_UUID, entryId: badId },
      });
      expect(badEntryRes.statusCode, `receipt must reject entryId ${badId}`).toBe(400);
      expect(badEntryRes.body.success).toBe(false);
      expect(mockState.eqCalls).toHaveLength(0);
    }
  });

  it('rejects malformed webhook id and malformed delivery_id on POST /api/admin/webhooks/[id]/replay with 400 before querying Supabase', async () => {
    for (const badId of MALFORMED_IDS) {
      mockState.eqCalls = [];
      const badHookRes = await invokeHandler(webhookReplayHandler, {
        method: 'POST',
        query: { id: badId },
        body: { venue_id: VENUE_ID },
      });
      expect(badHookRes.statusCode, `webhook replay must reject id ${badId}`).toBe(400);
      expect(badHookRes.body.success).toBe(false);
      expect(mockState.eqCalls).toHaveLength(0);

      const badDeliveryRes = await invokeHandler(webhookReplayHandler, {
        method: 'POST',
        query: { id: VALID_UUID },
        body: { venue_id: VENUE_ID, delivery_id: badId },
      });
      expect(badDeliveryRes.statusCode, `webhook replay must reject delivery_id ${badId}`).toBe(400);
      expect(badDeliveryRes.body.success).toBe(false);
      expect(mockState.eqCalls).toHaveLength(0);
    }
  });

  it('rejects malformed key id on DELETE /api/admin/api-keys/[id] with 400 before querying Supabase', async () => {
    for (const badId of MALFORMED_IDS) {
      mockState.eqCalls = [];
      const res = await invokeHandler(apiKeyDeleteHandler, {
        method: 'DELETE',
        query: { id: badId, venue_id: String(VENUE_ID) },
      });
      expect(res.statusCode, `api-keys/[id] must reject ${badId}`).toBe(400);
      expect(res.body.success).toBe(false);
      expect(mockState.eqCalls).toHaveLength(0);
    }
  });
});

// ============================================================================
// P9-05: TypeScript // @ts-check API Hardening Wave 4 (>= 60 API Handlers)
// ============================================================================
describe('P9-05: TypeScript // @ts-check API Hardening Wave 4 (>= 60 pages/api/** Handlers)', () => {
  it('enforces // @ts-check at line 1 across >= 60 pages/api/** handlers with zero ts-suppression pragmas', () => {
    const apiDir = join(ROOT, 'pages', 'api');
    const allApiFiles = walkFiles(apiDir, ['.js']).sort();
    const tsChecked = [];
    const forbiddenSuppressions = [];
    const suppressRe = new RegExp(`@(?:${['ts-ignore', 'ts-nocheck'].join('|')})\\b`);

    for (const fullPath of allApiFiles) {
      const rel = relative(ROOT, fullPath).split(sep).join('/');
      const src = readFileSync(fullPath, 'utf8');
      const firstLine = src.split(/\r?\n/, 1)[0].trim();
      if (firstLine === '// @ts-check') {
        tsChecked.push(rel);
      }
      if (suppressRe.test(src)) {
        forbiddenSuppressions.push(rel);
      }
    }

    expect(forbiddenSuppressions, `Forbidden ts-suppression pragma in: ${forbiddenSuppressions.join(', ')}`).toEqual([]);
    expect(tsChecked.length).toBeGreaterThanOrEqual(60);
  });
});
