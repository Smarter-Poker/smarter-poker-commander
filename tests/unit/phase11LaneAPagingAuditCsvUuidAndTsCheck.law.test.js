/**
 * Phase 11 Lane A Forensic Anti-Regression Law Suite (`P11-01` .. `P11-05`)
 *
 * Enforces permanent source-code and behavioral laws across:
 *   - P11-01: Multi-page (`>1,200` rows; `2,250` rows across 3 PostgREST pages under hard `maxRows = 1000`)
 *             `readAllPages` Wave 3 across all 17 Cage, Close-Day, Custody, Multi-Flight Tournament,
 *             Dealer Toke Fairness, Loyalty Sync & Freeroll endpoints with penny-exact totals.
 *   - P11-02: Structured immutable `logAudit` coverage across all 18 Admin, Cage, Tax & Compliance
 *             endpoints (plus `setup-stripe-products.js`) using valid `AUDIT_DB_CATEGORIES`, while
 *             strictly preserving `31 U.S.C. 5318(g)(2)` FinCEN SAR No-Tipping-Off isolation in `sar-vault.js`.
 *   - P11-03: Universal repo-wide `csvSafeCell` formula-injection neutralization (`=`, `+`, `-`, `@`, `\t`, `\r`)
 *             preserving signed finite numeric literals (`-45.5`) across server APIs, shared helpers, and
 *             client `Blob` CSV exporters, plus `commanderFetch` upgrade on Admin PIN logout.
 *   - P11-04: Dynamic `[param]` `UUID_RE` `400` entry validation BEFORE `.eq(...)` across all 21 target
 *             routes, and `// @ts-check` Wave 5 (`>= 110` `pages/api/**` handlers with `0` `@ts-ignore`/`@ts-nocheck`).
 *   - P11-05: Owner/Super-Admin `StripeCatalogProvisionerCard.jsx` (`SatinPanel`/`SatinButton`, `minHeight: 44`,
 *             role-gated `owner`/`admin`, `commanderFetch`, `submittingRef` double-tap latch, graceful `503`
 *             unconfigured handling, zero banned hexes/dashes) dynamically mounted (`ssr: false`) in
 *             `SystemInfoDetails.jsx`.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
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
 * matching production PostgREST `db-max-rows = 1000`. Any route that uses a single
 * `.limit(1000)` instead of `readAllPages` silently drops rows beyond 1,000.
 */
function createPostgrestMaxRowsMock(seedTables = {}, { maxRows = 1000, rpcHandlers = {}, storageBuckets = {} } = {}) {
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
          created_at: item?.created_at || '2026-12-29T18:00:00.000Z',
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

      if (op === 'delete') {
        const deleted = [];
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          if (predicates.every((fn) => fn(rows[i]))) {
            deleted.unshift(rows.splice(i, 1)[0]);
          }
        }
        return { data: singleMode ? (deleted[0] || null) : deleted, error: null };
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
    storage: {
      from(bucket) {
        const files = Array.isArray(storageBuckets[bucket]) ? storageBuckets[bucket] : [];
        return {
          async list() {
            return { data: files, error: null };
          },
          async remove(paths) {
            return { data: paths, error: null };
          },
        };
      },
    },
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
  LIMITS: { read: {}, write: {}, auth: {} },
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
    guardWriteStaff: async (_req, res) => {
      if (!mockState.staff) {
        res.status(401).json({ success: false, error: 'Unauthorized' });
        return null;
      }
      return mockState.staff;
    },
    guardManager: async (_req, res) => {
      if (!mockState.staff || !['owner', 'manager', 'admin'].includes(String(mockState.staff.role || '').toLowerCase())) {
        res.status(403).json({ success: false, error: 'Manager Or Owner Role Required' });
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
    verifyStaffSession: async () => (mockState.staff ? { staff: mockState.staff, error: null } : { staff: null, error: { status: 401, message: 'Unauthorized' } }),
  };
});

vi.mock('../../src/lib/commander/adminAuth', () => ({
  resolveAdminScope: async () => mockState.adminScope,
  isVenueAllowedInScope: () => true,
  guardAdminRoute: async () => (mockState.adminScope?.ok ? { ok: true, user: { id: 'admin-user-1', email: 'owner@smarter.poker' } } : null),
}));

vi.mock('../../src/lib/commander/audit', () => ({
  logAudit: async (entry) => {
    mockState.auditCalls.push(entry);
    return 'audit-id-1';
  },
  logAction: async (action, details) => {
    mockState.auditCalls.push({ action: action?.action || action, actionCategory: action?.category || 'admin', details });
    return 'audit-id-2';
  },
  AuditActions: {
    EXPORT_DOWNLOAD: { action: 'download', category: 'export' },
    ADMIN_ACTION: { action: 'admin_action', category: 'admin' },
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
    end(payload) {
      if (payload !== undefined) this.rawBody = payload;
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

const { AUDIT_DB_CATEGORIES } = await import('../../src/lib/commander/auditCategory.js');
const { csvSafeCell } = await import('../../src/lib/commander/csvSafe.js');
const { escapeCsvCell: escapeReportExportCell, buildCsvString } = await import('../../src/lib/commander/reportExport.js');
const { formatPublicStandingsCsv } = await import('../../src/lib/commander/leaguePhase7.js');
const { formatLeaderboardCsv } = await import('../../src/lib/commander/seriesPointsEngine.js');
const { buildGroupAccountingJournalCsv } = await import('../../src/lib/commander/groupScope.js');
const {
  escapeCsvCell: escapeFreerollCell,
  buildDealerTokeReportCsv,
} = await import('../../src/lib/commander/freerollCompliancePack.js');

const { default: masterBalanceSheetHandler } = await import('../../pages/api/cashier/master-balance-sheet.js');
const { default: abandonedChipBagsHandler } = await import('../../pages/api/custody/abandoned-chip-bags.js');
const { default: stakingSplitsHandler } = await import('../../pages/api/tournaments/[id]/staking-splits.js');
const { default: tokeFairnessHandler } = await import('../../pages/api/dealers/toke-fairness.js');
const {
  computeBusinessDayAuditChainAnchor,
  fetchFreerollDayReconciliation,
} = await import('../../pages/api/close-day.js');

const { default: adminApiKeysHandler } = await import('../../pages/api/admin/api-keys.js');
const { default: adminApiKeyByIdHandler } = await import('../../pages/api/admin/api-keys/[id].js');
const { default: stationCheckHandler } = await import('../../pages/api/cashier/station-check.js');
const { default: form8027Handler } = await import('../../pages/api/tax/form-8027.js');
const { default: scanReconciliationHandler } = await import('../../pages/api/reports/scan-reconciliation.js');
const { default: orphanMediaSweepHandler } = await import('../../pages/api/compliance/orphan-media-sweep.js');
const { default: churnPredictionHandler } = await import('../../pages/api/ai/churn-prediction.js');
const { default: surveillanceBookmarksHandler } = await import('../../pages/api/surveillance/bookmarks.js');
const { default: setupStripeProductsHandler } = await import('../../pages/api/setup-stripe-products.js');

const UUID_GUARDED_ROUTES = [
  ['pages/api/tournaments/[id]/export.js', 'id', () => import('../../pages/api/tournaments/[id]/export.js')],
  ['pages/api/tournaments/[id]/register.js', 'id', () => import('../../pages/api/tournaments/[id]/register.js'), 'POST'],
  ['pages/api/tournaments/[id]/staking-splits.js', 'id', () => import('../../pages/api/tournaments/[id]/staking-splits.js')],
  ['pages/api/tournaments/[id]/dinner-preorders.js', 'id', () => import('../../pages/api/tournaments/[id]/dinner-preorders.js')],
  ['pages/api/tournaments/[id]/color-up-plan.js', 'id', () => import('../../pages/api/tournaments/[id]/color-up-plan.js')],
  ['pages/api/tournaments/[id]/merge-flights.js', 'id', () => import('../../pages/api/tournaments/[id]/merge-flights.js'), 'POST'],
  ['pages/api/hands/[handId]/index.js', 'handId', () => import('../../pages/api/hands/[handId]/index.js')],
  ['pages/api/hands/[handId]/analyze.js', 'handId', () => import('../../pages/api/hands/[handId]/analyze.js'), 'POST'],
  ['pages/api/high-hands/[id].js', 'id', () => import('../../pages/api/high-hands/[id].js')],
  ['pages/api/high-hands/[id]/verify-jackpot.js', 'id', () => import('../../pages/api/high-hands/[id]/verify-jackpot.js'), 'POST'],
  ['pages/api/freerolls/[id]/index.js', 'id', () => import('../../pages/api/freerolls/[id]/index.js')],
  ['pages/api/freerolls/[id]/operations.js', 'id', () => import('../../pages/api/freerolls/[id]/operations.js')],
  ['pages/api/freerolls/[id]/optimizer.js', 'id', () => import('../../pages/api/freerolls/[id]/optimizer.js')],
  ['pages/api/freerolls/[id]/simulate.js', 'id', () => import('../../pages/api/freerolls/[id]/simulate.js'), 'POST'],
  ['pages/api/freerolls/[id]/toke-report.js', 'id', () => import('../../pages/api/freerolls/[id]/toke-report.js')],
  ['pages/api/freerolls/[id]/launch-tournament.js', 'id', () => import('../../pages/api/freerolls/[id]/launch-tournament.js'), 'POST'],
  ['pages/api/freerolls/[id]/seed-tournament.js', 'id', () => import('../../pages/api/freerolls/[id]/seed-tournament.js'), 'POST'],
  ['pages/api/freerolls/[id]/sync.js', 'id', () => import('../../pages/api/freerolls/[id]/sync.js'), 'POST'],
  ['pages/api/exports/[id]/download.js', 'id', () => import('../../pages/api/exports/[id]/download.js')],
  ['pages/api/exports/[id]/step.js', 'id', () => import('../../pages/api/exports/[id]/step.js'), 'POST'],
  ['pages/api/dealers/[id].js', 'id', () => import('../../pages/api/dealers/[id].js')],
];

const SAVED_ENV = {
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  COMMANDER_STAFF_SESSION_SECRET: process.env.COMMANDER_STAFF_SESSION_SECRET,
  ADMIN_SETUP_SECRET: process.env.ADMIN_SETUP_SECRET,
  STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
};

const VENUE_ID = 101;
const STAFF_OWNER = {
  id: '11111111-1111-4111-8111-111111111111',
  user_id: '99999999-9999-4999-8999-999999999999',
  venue_id: VENUE_ID,
  role: 'owner',
  display_name: 'Olivia Owner',
  is_active: true,
};
const TOURNAMENT_ID = '22222222-2222-4222-8222-222222222222';
const KEY_ID = '33333333-3333-4333-8333-333333333333';

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'phase11-lane-a-test-service-role-key';
  process.env.COMMANDER_STAFF_SESSION_SECRET = 'phase11-lane-a-test-session-secret-0123456789abcdef';
  mockState.staff = { ...STAFF_OWNER };
  mockState.user = { id: '44444444-4444-4444-8444-444444444444', email: 'player@smarter.poker' };
  mockState.adminScope = { ok: true, isPlatformAdmin: true, venueIds: [VENUE_ID], staff: STAFF_OWNER };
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
// P11-01: Financial, Close-Day, Master Cage & Mega-Tournament readAllPages Wave 3
// ============================================================================
describe('P11-01: Financial, Close-Day, Master Cage & Mega-Tournament readAllPages Wave 3', () => {
  const P11_01_FILES = [
    'pages/api/cashier/master-balance-sheet.js',
    'pages/api/close-day.js',
    'pages/api/custody/abandoned-chip-bags.js',
    'pages/api/tournaments/[id]/staking-splits.js',
    'pages/api/tournaments/[id]/register.js',
    'pages/api/tournaments/[id]/color-up-plan.js',
    'pages/api/tournaments/[id]/dinner-preorders.js',
    'pages/api/tournaments/[id]/notify-alternates.js',
    'pages/api/tournaments/[id]/export.js',
    'pages/api/tournaments/player-entries.js',
    'pages/api/dealers/toke-fairness.js',
    'pages/api/dealers/my-portal.js',
    'pages/api/members/loyalty-sync.js',
    'pages/api/freerolls/[id]/toke-report.js',
    'pages/api/freerolls/[id]/operations.js',
    'pages/api/freerolls/seat-progress.js',
    'pages/api/freerolls/enterprise-roi.js',
  ];

  it('wires readAllPages into all 17 Wave 3 financial, tournament, dealer & freeroll handlers', () => {
    for (const relPath of P11_01_FILES) {
      const src = readRepo(relPath);
      expect(src, `${relPath} must import readAllPages from pagedRead`).toMatch(
        /import\s*\{[^}]*\breadAllPages\b[^}]*\}\s*from\s*['"][^'"]*pagedRead['"]/,
      );
      expect(src, `${relPath} must invoke readAllPages(...)`).toMatch(/\breadAllPages\s*\(/);
    }
  });

  it('aggregates 2,250 cage transactions, 1,250 front-money deposits, and 1,100 runner fills across 3 PostgREST pages in cashier/master-balance-sheet', async () => {
    const txs = Array.from({ length: 2250 }, (_, idx) => ({
      id: `ctx-${String(idx + 1).padStart(6, '0')}`,
      venue_id: VENUE_ID,
      type: 'buy_in',
      amount: 100,
      payment_method: 'cash',
      notes: 'Table Buy-In',
      voided_at: null,
      created_at: '2026-12-28T18:00:00.000Z',
    }));
    const frontMoney = Array.from({ length: 1250 }, (_, idx) => ({
      id: `fm-${String(idx + 1).padStart(6, '0')}`,
      venue_id: VENUE_ID,
      entry_type: 'cash_deposit',
      usd_amount: 50,
      created_at: '2026-12-28T18:10:00.000Z',
    }));
    const runnerTickets = Array.from({ length: 1100 }, (_, idx) => ({
      id: `run-${String(idx + 1).padStart(6, '0')}`,
      venue_id: VENUE_ID,
      amount_dollars: 20,
      status: 'delivered',
      cash_transaction_id: null,
      created_at: '2026-12-28T18:20:00.000Z',
    }));

    mockState.sb = createPostgrestMaxRowsMock(
      {
        poker_venues: [{ id: VENUE_ID, name: 'Bellagio Room', state: 'NV', timezone: 'UTC' }],
        commander_venue_settings: [{ venue_id: VENUE_ID, desk_customization: {} }],
        commander_cash_transactions: txs,
        commander_front_money_ledger: frontMoney,
        commander_chip_runner_tickets: runnerTickets,
        commander_shift_blind_counts: [],
      },
      { maxRows: 1000 },
    );

    const res = await invokeHandler(masterBalanceSheetHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_ID), business_date: '2026-12-28' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.counts.transactions).toBe(2250);
    expect(res.body.data.counts.front_money_entries).toBe(1250);
    expect(res.body.data.counts.chip_runner_tickets).toBe(1100);
    expect(res.body.data.buy_ins).toBe(225000);
    expect(res.body.data.front_money_deposits).toBe(62500);
    expect(res.body.data.active_table_fills).toBe(22000);
  });

  it('loads all 2,250 sealed custody bags across 3 PostgREST pages in custody/abandoned-chip-bags without 1,000-row truncation', async () => {
    const bags = Array.from({ length: 2250 }, (_, idx) => ({
      id: `bag-${String(idx + 1).padStart(6, '0')}`,
      venue_id: VENUE_ID,
      seal_bag_number: `SEAL-${String(idx + 1).padStart(5, '0')}`,
      item_type: 'abandoned_chips',
      amount_cents: 1000,
      status: 'sealed_in_vault',
      dormant_after: '2027-04-01T00:00:00.000Z',
      created_at: '2026-12-28T15:00:00.000Z',
    }));

    mockState.sb = createPostgrestMaxRowsMock(
      { commander_abandoned_chip_bags: bags },
      { maxRows: 1000 },
    );

    const res = await invokeHandler(abandonedChipBagsHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_ID) },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.summary.total_bags).toBe(2250);
    expect(res.body.data.summary.sealed_in_vault_count).toBe(2250);
    expect(res.body.data.summary.sealed_total_cents).toBe(2250000);
    expect(res.body.data.bags).toHaveLength(2250);
  });

  it('aggregates 1,250 tournament staking splits and 1,250 cashed entries across PostgREST pages in tournaments/[id]/staking-splits', async () => {
    const entries = Array.from({ length: 1250 }, (_, idx) => ({
      id: `55555555-5555-4555-8555-${String(idx + 1).padStart(12, '0')}`,
      tournament_id: TOURNAMENT_ID,
      player_id: `66666666-6666-4666-8666-${String(idx + 1).padStart(12, '0')}`,
      player_name: `Player #${idx + 1}`,
      status: 'cashed',
      finish_position: idx + 1,
      payout_amount: 1000,
      bounty_winnings: 0,
      rebuy_count: 0,
      addon_taken: false,
      metadata: {},
      created_at: '2026-12-28T14:00:00.000Z',
    }));
    const splits = entries.map((e, idx) => ({
      id: `77777777-7777-4777-8777-${String(idx + 1).padStart(12, '0')}`,
      venue_id: VENUE_ID,
      tournament_id: TOURNAMENT_ID,
      entry_id: e.id,
      seller_name: e.player_name,
      backer_name: `Backer #${idx + 1}`,
      backer_tin_last4: '1234',
      share_bps: 2500,
      markup: 1.0,
      status: 'active',
      created_at: '2026-12-28T14:15:00.000Z',
    }));

    mockState.sb = createPostgrestMaxRowsMock(
      {
        commander_tournaments: [{
          id: TOURNAMENT_ID,
          venue_id: VENUE_ID,
          name: 'Mega Million Multi-Flight',
          status: 'completed',
          buyin_amount: 500,
          buyin_fee: 50,
          current_level: 20,
          late_registration_levels: 8,
        }],
        commander_tournament_entries: entries,
        commander_tournament_staking_splits: splits,
      },
      { maxRows: 1000 },
    );

    const res = await invokeHandler(stakingSplitsHandler, {
      method: 'GET',
      query: { id: TOURNAMENT_ID },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.splits).toHaveLength(1250);
    expect(res.body.data.entry_worksheets).toHaveLength(1250);
  });

  it('aggregates 2,250 dealer rotations across 3 PostgREST pages in dealers/toke-fairness and close-day audit chain', async () => {
    const rotations = Array.from({ length: 2250 }, (_, idx) => ({
      id: `rot-${String(idx + 1).padStart(6, '0')}`,
      venue_id: VENUE_ID,
      dealer_id: idx % 2 === 0 ? 'dlr-01' : 'dlr-02',
      dealer_name: idx % 2 === 0 ? 'Alex Dealer' : 'Blair Dealer',
      table_number: (idx % 15) + 1,
      started_at: '2026-12-28T15:00:00.000Z',
      ended_at: '2026-12-28T15:30:00.000Z',
      duration_minutes: 30,
    }));

    const auditLogs = Array.from({ length: 2250 }, (_, idx) => ({
      id: `aud-${String(idx + 1).padStart(6, '0')}`,
      venue_id: VENUE_ID,
      chain_seq: idx + 1,
      entry_hash: `hash-${String(idx + 1).padStart(6, '0')}`,
      created_at: '2026-12-28T18:00:00.000Z',
    }));

    const freerollQuals = Array.from({ length: 1350 }, (_, idx) => ({
      id: `frq-${String(idx + 1).padStart(6, '0')}`,
      freeroll_id: 'fr-01',
      dealer_addon_paid: true,
      dealer_addon_amount: 20,
      voucher_claimed_amount: 0,
      updated_at: '2026-12-28T19:00:00.000Z',
    }));

    const sb = createPostgrestMaxRowsMock(
      {
        poker_venues: [{ id: VENUE_ID, name: 'Bellagio Room', state: 'NV', timezone: 'UTC' }],
        commander_venue_settings: [{ venue_id: VENUE_ID, desk_customization: {} }],
        commander_dealers: [
          { id: 'dlr-01', venue_id: VENUE_ID, name: 'Alex Dealer', is_active: true },
          { id: 'dlr-02', venue_id: VENUE_ID, name: 'Blair Dealer', is_active: true },
        ],
        commander_dealer_rotations: rotations,
        commander_toke_drop_seals: [
          {
            id: 'seal-01',
            venue_id: VENUE_ID,
            business_date: '2026-12-28',
            table_number: 1,
            counted_amount_cents: 450000,
            status: 'counted',
            created_at: '2026-12-28T22:00:00.000Z',
          },
        ],
        commander_audit_logs: auditLogs,
        commander_freerolls: [{ id: 'fr-01', venue_id: VENUE_ID, status: 'running', settings: { bonus_chips: { dealer_addon_fee: 20 } } }],
        commander_jackpot_ledger: [],
        commander_freeroll_qualifications: freerollQuals,
      },
      { maxRows: 1000 },
    );
    mockState.sb = sb;

    const fairnessRes = await invokeHandler(tokeFairnessHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_ID), business_date: '2026-12-28' },
    });
    expect(fairnessRes.statusCode).toBe(200);
    expect(fairnessRes.body.data.dealers).toHaveLength(2);
    expect(fairnessRes.body.data.total_downs).toBe(2250);
    const totalDowns = fairnessRes.body.data.dealers.reduce((s, d) => s + (Number(d.total_downs) || 0), 0);
    expect(totalDowns).toBe(2250);

    const anchor = await computeBusinessDayAuditChainAnchor(sb, {
      venueId: VENUE_ID,
      targetCloseDate: '2026-12-28',
      timeZone: 'UTC',
      rolloverHour: 0,
    });
    expect(anchor.entry_count).toBe(2250);
    expect(anchor.head_seq).toBe(2250);

    const frRecon = await fetchFreerollDayReconciliation(
      sb,
      VENUE_ID,
      '2026-12-28T00:00:00.000Z',
      '2026-12-29T00:00:00.000Z',
    );
    expect(frRecon.dealer_addons_count).toBe(1350);
    expect(frRecon.dealer_addons_collected_total).toBe(27000);
  });
});

// ============================================================================
// P11-02: Immutable logAudit Coverage & FinCEN 31 U.S.C. 5318(g)(2) SAR Isolation
// ============================================================================
describe('P11-02: Immutable logAudit Coverage Across Admin, Cage, Tax & Compliance Endpoints', () => {
  const P11_02_FILES = [
    'pages/api/admin/api-keys.js',
    'pages/api/admin/api-keys/[id].js',
    'pages/api/admin/webhooks.js',
    'pages/api/admin/webhooks/[id]/replay.js',
    'pages/api/admin/pin-setup.js',
    'pages/api/admin/pin-logout.js',
    'pages/api/cashier/cage-down.js',
    'pages/api/cashier/prepaid.js',
    'pages/api/cashier/chip-preorder.js',
    'pages/api/cashier/membership.js',
    'pages/api/cashier/station-check.js',
    'pages/api/tax/form-8027.js',
    'pages/api/compliance/orphan-media-sweep.js',
    'pages/api/reports/title31.js',
    'pages/api/reports/loss-prevention.js',
    'pages/api/reports/scan-reconciliation.js',
    'pages/api/reports/memberships-rewards.js',
    'pages/api/reports/scheduled-email.js',
    'pages/api/setup-stripe-products.js',
  ];

  it('wires structured logAudit across all 18 P11-02 endpoints plus setup-stripe-products.js', () => {
    for (const relPath of P11_02_FILES) {
      const src = readRepo(relPath);
      expect(src, `${relPath} must reference logAudit`).toMatch(/\blogAudit\s*\(/);
    }
  });

  it('strictly preserves 31 U.S.C. 5318(g)(2) FinCEN SAR No-Tipping-Off isolation in compliance/sar-vault.js', () => {
    const sarSrc = readRepo('pages/api/compliance/sar-vault.js');
    expect(sarSrc).not.toMatch(/\blogAudit\s*\(/);
    expect(sarSrc).not.toMatch(/from\s*\(\s*['"]commander_audit_logs?['"]\s*\)/);
  });

  it('emits valid AUDIT_DB_CATEGORIES logAudit entries on API key create/revoke, station check, Form 8027 CSV, scan-reconciliation CSV, and orphan-media-sweep', async () => {
    mockState.sb = createPostgrestMaxRowsMock({
      commander_api_keys: [{
        id: KEY_ID,
        venue_id: VENUE_ID,
        name: 'Partner Feed Key',
        key_prefix: 'cmd_live_abc',
        is_active: true,
      }],
      poker_venues: [{ id: VENUE_ID, name: 'Bellagio Room', logo_url: null, cover_photo_url: null }],
      commander_venue_settings: [{ venue_id: VENUE_ID, club_logo_url: null, desk_customization: {} }],
      commander_promotions: [],
      commander_dealer_toke_settlements: [],
      commander_dealer_rotations: [],
      commander_activity_log: [],
      commander_floor_calls: [],
    });

    // 1. POST /api/commander/admin/api-keys
    const createKeyRes = await invokeHandler(adminApiKeysHandler, {
      method: 'POST',
      body: { venue_id: VENUE_ID, name: 'Bravo Bridge Key', permissions: ['games:read'] },
    });
    expect(createKeyRes.statusCode).toBe(200);
    const keyCreateAudit = mockState.auditCalls.find((c) => c.action === 'create_api_key');
    expect(keyCreateAudit).toBeTruthy();
    expect(AUDIT_DB_CATEGORIES).toContain(keyCreateAudit.actionCategory);
    expect(JSON.stringify(keyCreateAudit)).not.toContain(createKeyRes.body.data.api_key);

    // 2. DELETE /api/commander/admin/api-keys/[id]
    const deleteKeyRes = await invokeHandler(adminApiKeyByIdHandler, {
      method: 'DELETE',
      query: { id: KEY_ID },
    });
    expect(deleteKeyRes.statusCode).toBe(200);
    const keyDeleteAudit = mockState.auditCalls.find((c) => c.action === 'revoke_api_key');
    expect(keyDeleteAudit).toBeTruthy();
    expect(AUDIT_DB_CATEGORIES).toContain(keyDeleteAudit.actionCategory);

    // 3. POST /api/commander/cashier/station-check
    const stationRes = await invokeHandler(stationCheckHandler, {
      method: 'POST',
      body: {
        venue_id: VENUE_ID,
        station: 'Cage Window 1',
        device: 'Mac Mini Cage',
        results: [
          { id: 'pin', status: 'pass', detail: 'OK' },
          { id: 'scan', status: 'pass', detail: 'OK' },
          { id: 'printer', status: 'pass', detail: 'OK' },
          { id: 'drawer', status: 'pass', detail: 'OK' },
          { id: 'display', status: 'pass', detail: 'OK' },
          { id: 'network', status: 'pass', detail: 'OK' },
        ],
      },
    });
    expect(stationRes.statusCode).toBe(201);
    const stationAudit = mockState.auditCalls.find((c) => c.action === 'record_cage_station_check');
    expect(stationAudit).toBeTruthy();
    expect(AUDIT_DB_CATEGORIES).toContain(stationAudit.actionCategory);

    // 4. GET /api/commander/tax/form-8027?format=csv
    const form8027Res = await invokeHandler(form8027Handler, {
      method: 'GET',
      query: { venue_id: String(VENUE_ID), year: '2026', format: 'csv' },
    });
    expect(form8027Res.statusCode).toBe(200);
    const form8027Audit = mockState.auditCalls.find((c) => c.action === 'export_irs_form_8027_csv');
    expect(form8027Audit).toBeTruthy();
    expect(form8027Audit.actionCategory).toBe('export');
    expect(AUDIT_DB_CATEGORIES).toContain(form8027Audit.actionCategory);

    // 5. GET /api/commander/reports/scan-reconciliation?format=csv
    const scanCsvRes = await invokeHandler(scanReconciliationHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_ID), format: 'csv' },
    });
    expect(scanCsvRes.statusCode).toBe(200);
    const scanAudit = mockState.auditCalls.find((c) => c.action === 'export_scan_reconciliation_csv');
    expect(scanAudit).toBeTruthy();
    expect(scanAudit.actionCategory).toBe('export');

    // 6. POST /api/commander/compliance/orphan-media-sweep
    const sweepRes = await invokeHandler(orphanMediaSweepHandler, {
      method: 'POST',
      body: { venue_id: VENUE_ID, dry_run: true },
    });
    expect(sweepRes.statusCode).toBe(200);
    const sweepAudit = mockState.auditCalls.find((c) => c.action === 'orphan_media_sweep_dry_run');
    expect(sweepAudit).toBeTruthy();
    expect(AUDIT_DB_CATEGORIES).toContain(sweepAudit.actionCategory);
  });
});

// ============================================================================
// P11-03: Universal Repo-Wide csvSafeCell Formula-Injection Seal + Admin commanderFetch
// ============================================================================
describe('P11-03: Universal Repo-Wide csvSafeCell Formula-Injection Seal + Admin commanderFetch', () => {
  const CSV_SEALED_FILES = [
    'pages/api/ai/churn-prediction.js',
    'pages/api/compliance/inspector-packet.js',
    'pages/api/floor/audit.js',
    'pages/api/freerolls/[id]/closeout-packet.js',
    'pages/api/freerolls/[id]/toke-report.js',
    'pages/api/incidents.js',
    'pages/api/promotions/w2g-queue.js',
    'pages/api/public/league-standings.js',
    'pages/api/reports/card-time-adjustments.js',
    'pages/api/reports/export.js',
    'pages/api/reports/group-summary.js',
    'pages/api/reports/loss-prevention.js',
    'pages/api/reports/memberships-rewards.js',
    'pages/api/reports/regulatory-audit-pack.js',
    'pages/api/staff/payroll.js',
    'pages/api/surveillance/bookmarks.js',
    'pages/api/tax/form-8027.js',
    'pages/api/tournaments/[id]/export.js',
    'pages/api/tournaments/series-poy.js',
    'src/lib/commander/reportExport.js',
    'src/lib/commander/freerollCompliancePack.js',
    'src/lib/commander/leaguePhase7.js',
    'src/lib/commander/groupScope.js',
    'src/lib/commander/seriesPointsEngine.js',
    'src/lib/commander/regulatoryEfilingExport.js',
    'pages/commander/activity.js',
    'pages/commander/analytics.js',
    'pages/commander/admin/index.js',
    'pages/commander/admin/leads.js',
  ];

  it('routes all 29 server routes, shared CSV engines, and client Blob CSV exporters through csvSafeCell', () => {
    for (const relPath of CSV_SEALED_FILES) {
      const src = readRepo(relPath);
      expect(src, `${relPath} must import csvSafeCell from csvSafe`).toMatch(
        /import\s*\{[^}]*\bcsvSafeCell\b[^}]*\}\s*from\s*['"][^'"]*csvSafe['"]/,
      );
    }
  });

  it('upgrades Admin PIN logout calls in pages/commander/admin/{index,leads,pilots}.js from bare fetch to commanderFetch', () => {
    for (const relPath of [
      'pages/commander/admin/index.js',
      'pages/commander/admin/leads.js',
      'pages/commander/admin/pilots.js',
    ]) {
      const src = readRepo(relPath);
      expect(src, `${relPath} must import commanderFetch`).toMatch(
        /import\s*\{[^}]*\bcommanderFetch\b[^}]*\}\s*from\s*['"][^'"]*commanderFetch['"]/,
      );
      expect(src, `${relPath} must use commanderFetch for pin-logout`).toContain(
        "commanderFetch('/api/commander/admin/pin-logout'",
      );
      expect(src, `${relPath} must have zero bare fetch('/api/commander/admin/pin-logout') calls`).not.toMatch(
        /(?<![A-Za-z])fetch\s*\(\s*['"]\/api\/commander\/admin\/pin-logout['"]/,
      );
    }
  });

  it('neutralizes =CMD|, +SUM, -2+3, @IMPORTXML, \\t, and \\r payloads while keeping negative finite numbers unquoted across newly hardened CSV builders', async () => {
    const payloads = [
      "=CMD|' /C calc'!A0",
      '+SUM(A1:A2)',
      '-2+3',
      '@IMPORTXML("https://evil.invalid","//a")',
      '\t=1+1',
      '\r@HYPERLINK("https://evil.invalid")',
    ];

    for (const p of payloads) {
      expect(csvSafeCell(p)).toMatch(/^"'/);
      expect(escapeReportExportCell(p)).toMatch(/^"'/);
      expect(escapeFreerollCell(p)).toMatch(/^"'/);
    }
    expect(csvSafeCell(-45.5)).toBe('-45.5');
    expect(escapeReportExportCell(-45.5)).toBe('-45.5');
    expect(escapeFreerollCell(-45.5)).toBe('-45.5');

    // 1. reportExport.buildCsvString
    const reportCsv = buildCsvString({
      headers: ['Patron', 'Variance'],
      rows: [["=CMD|' /C calc'!A0", -45.5]],
    });
    expect(reportCsv).toContain('"\'=CMD|\' /C calc\'!A0",-45.5');

    // 2. leaguePhase7.formatPublicStandingsCsv
    const leagueCsv = formatPublicStandingsCsv([
      { rank: 1, player_name: '+SUM(A1:A9)', points: 120, events_played: 5, cashes: 3, wins: 1, earnings: 2500 },
    ]);
    expect(leagueCsv).toContain('"\'+SUM(A1:A9)"');

    // 3. seriesPointsEngine.formatLeaderboardCsv
    const seriesCsv = formatLeaderboardCsv([
      { rank: 1, player_name: '@IMPORTXML("https://evil.invalid")', total_points: 440, events_played: 4, cashes: 2, wins: 1, final_tables: 2, total_earnings: 9000, best_finish: 1 },
    ]);
    expect(seriesCsv).toContain('"\'@IMPORTXML(""https://evil.invalid"")"');

    // 4. groupScope.buildGroupAccountingJournalCsv
    const groupCsv = buildGroupAccountingJournalCsv({
      venues: [
        {
          venue_id: VENUE_ID,
          venue_name: "=CMD|' /C calc'!A0",
          revenue: { time_revenue: 1000, tournament_fees: 500, membership_revenue: 250 },
          cage: { over_short: -12.75 },
          comps: { issued: 100 },
        },
      ],
    });
    expect(groupCsv).toContain('"\'=CMD|\' /C calc\'!A0"');

    // 5. freerollCompliancePack.buildDealerTokeReportCsv
    const tokeCsv = buildDealerTokeReportCsv({
      freeroll_name: '=1+1',
      dealers: [{ dealer_id: 'dlr-1', dealer_name: '+SHELL()', downs: 8, minutes_pitched: 160, weight_percent: 100, share_amount: 320 }],
    });
    expect(tokeCsv).toContain('"\'=1+1"');
    expect(tokeCsv).toContain('"\'+SHELL()"');

    // 6. Live API CSV: surveillance/bookmarks?format=csv
    mockState.sb = createPostgrestMaxRowsMock({
      commander_surveillance_bookmarks: [
        {
          id: 'bm-01',
          venue_id: VENUE_ID,
          event_type: 'security_incident',
          severity: 'high',
          table_number: 4,
          camera_channel: 'CAM-TBL-04',
          vms_provider: 'generic',
          calibrated_utc: '2026-12-28T20:00:00.000Z',
          clip_start_utc: '2026-12-28T19:59:00.000Z',
          clip_end_utc: '2026-12-28T20:01:00.000Z',
          vms_jump_url: 'https://nvr.local/clip/1',
          reference_id: "=CMD|' /C calc'!A0",
          notes: '@SUM(A1:A5)',
          created_by_name: '+EvilActor',
          created_at: '2026-12-28T20:00:05.000Z',
        },
      ],
    });
    const bmRes = await invokeHandler(surveillanceBookmarksHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_ID), format: 'csv' },
    });
    expect(bmRes.statusCode).toBe(200);
    expect(String(bmRes.rawBody)).toContain('"\'=CMD|\' /C calc\'!A0"');
    expect(String(bmRes.rawBody)).toContain('"\'@SUM(A1:A5)"');
    expect(String(bmRes.rawBody)).toContain('"\'+EvilActor"');

    // 7. Live API CSV: ai/churn-prediction?format=csv
    mockState.sb = createPostgrestMaxRowsMock({
      commander_self_exclusions: [],
      commander_members: [
        {
          id: '88888888-8888-4888-8888-888888888888',
          venue_id: VENUE_ID,
          first_name: "=CMD|' /C calc'!A0",
          last_name: 'Patron',
          phone: '+15551234567',
          email: 'patron@example.com',
        },
      ],
      commander_player_sessions: [],
      commander_table_sessions: [
        { id: 'ts-1', venue_id: VENUE_ID, member_id: '88888888-8888-4888-8888-888888888888', started_at: '2026-09-01T18:00:00.000Z', ended_at: '2026-09-01T22:00:00.000Z' },
        { id: 'ts-2', venue_id: VENUE_ID, member_id: '88888888-8888-4888-8888-888888888888', started_at: '2026-09-10T18:00:00.000Z', ended_at: '2026-09-10T22:00:00.000Z' },
        { id: 'ts-3', venue_id: VENUE_ID, member_id: '88888888-8888-4888-8888-888888888888', started_at: '2026-09-20T18:00:00.000Z', ended_at: '2026-09-20T22:00:00.000Z' },
      ],
      commander_churn_outreach_log: [],
    });
    const churnRes = await invokeHandler(churnPredictionHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_ID), format: 'csv' },
    });
    expect(churnRes.statusCode).toBe(200);
    expect(String(churnRes.rawBody)).toContain('"\'=CMD|\' /C calc\'!A0 Patron"');
  });
});

// ============================================================================
// P11-04: Dynamic [param] UUID_RE 400 Entry Validation & // @ts-check Wave 5
// ============================================================================
describe('P11-04: Dynamic [param] UUID_RE 400 Entry Validation & // @ts-check Wave 5 (>= 110 API Handlers)', () => {
  it.each(UUID_GUARDED_ROUTES)(
    'rejects malformed UUID on %s with HTTP 400 BEFORE querying PostgreSQL (.eq)',
    async (_label, paramName, loader, method = 'GET') => {
      const mod = await loader();
      mockState.eqCalls = [];

      const res = await invokeHandler(mod.default, {
        method,
        query: { [paramName]: "'; DROP TABLE commander_tournaments;--" },
        body: method === 'POST' ? { player_name: 'Test Player' } : undefined,
      });

      expect(res.statusCode).toBe(400);
      const idColumnQueries = mockState.eqCalls.filter(
        (c) => String(c.val).includes('DROP TABLE'),
      );
      expect(idColumnQueries).toHaveLength(0);
    },
  );

  it('enforces >= 110 // @ts-check API handlers at line 1 with zero @ts-ignore or @ts-nocheck pragmas', () => {
    const apiFiles = walkFiles(join(ROOT, 'pages', 'api'), ['.js', '.ts']);
    let tsCheckedCount = 0;
    const suppressionViolations = [];

    for (const fullPath of apiFiles) {
      const src = readFileSync(fullPath, 'utf8');
      if (src.startsWith('// @ts-check')) {
        tsCheckedCount += 1;
      }
      if (/@ts-ignore|@ts-nocheck/.test(src)) {
        suppressionViolations.push(fullPath.slice(ROOT.length + 1));
      }
    }

    expect(suppressionViolations).toEqual([]);
    expect(tsCheckedCount).toBeGreaterThanOrEqual(110);
  });
});

// ============================================================================
// P11-05: Owner/Super-Admin Stripe Catalog Provisioner Card & API Security
// ============================================================================
describe('P11-05: Owner/Super-Admin StripeCatalogProvisionerCard & setup-stripe-products Security', () => {
  const BANNED_HEX_RE = /#(1981EC|00D4FF|38BDF8|60A5FA|3B82F6|22D3EE|F59E0B|EAB308|FACC15)\b/i;
  const BANNED_DASH_RE = /[\u2013\u2014]/;

  it('builds StripeCatalogProvisionerCard with SatinPanel/SatinButton (minHeight: 44), commanderFetch, double-tap latch, role gate, and dynamic mount in SystemInfoDetails', () => {
    const cardSrc = readRepo('src/components/commander/system/StripeCatalogProvisionerCard.jsx');
    const detailsSrc = readRepo('src/components/commander/system/SystemInfoDetails.jsx');

    expect(cardSrc).toMatch(/import\s*\{[^}]*\bSatinPanel\b[^}]*\bSatinButton\b[^}]*\}/);
    expect(cardSrc).toMatch(/minHeight:\s*44/);
    expect(cardSrc).toContain("commanderFetch('/api/commander/setup-stripe-products'");
    expect(cardSrc).toContain('submittingRef.current = true');
    expect(cardSrc).toContain("ALLOWED_PROVISIONER_ROLES = new Set(['owner', 'admin'])");
    expect(cardSrc).not.toMatch(BANNED_HEX_RE);
    expect(cardSrc).not.toMatch(BANNED_DASH_RE);

    expect(detailsSrc).toMatch(/dynamic\s*\(\s*\(\)\s*=>\s*import\(['"]\.\/StripeCatalogProvisionerCard['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}\s*\)/);
    expect(detailsSrc).toContain('<StripeCatalogProvisionerCard');
    expect(detailsSrc).not.toMatch(BANNED_HEX_RE);
    expect(detailsSrc).not.toMatch(BANNED_DASH_RE);
  });

  it('enforces POST-only, owner/admin role gating, timingSafeEqual secret verification, and clean 503 when Stripe is unconfigured', async () => {
    const getRes = await invokeHandler(setupStripeProductsHandler, { method: 'GET' });
    expect(getRes.statusCode).toBe(405);

    // Non-owner/admin staff (e.g. manager) without setup secret is refused 403
    mockState.staff = { ...STAFF_OWNER, role: 'manager' };
    delete process.env.ADMIN_SETUP_SECRET;
    delete process.env.STRIPE_SECRET_KEY;

    const managerRes = await invokeHandler(setupStripeProductsHandler, { method: 'POST', body: {} });
    expect(managerRes.statusCode).toBe(403);

    // Owner staff when ADMIN_SETUP_SECRET is absent gets clean 503 ADMIN_SETUP_SECRET_UNCONFIGURED
    mockState.staff = { ...STAFF_OWNER, role: 'owner' };
    const missingSetupSecretRes = await invokeHandler(setupStripeProductsHandler, { method: 'POST', body: {} });
    expect(missingSetupSecretRes.statusCode).toBe(503);
    expect(missingSetupSecretRes.body.code).toBe('ADMIN_SETUP_SECRET_UNCONFIGURED');

    // Owner staff with valid setup secret when STRIPE_SECRET_KEY is absent gets clean 503 STRIPE_NOT_CONFIGURED + warning audit
    process.env.ADMIN_SETUP_SECRET = 'phase11-stripe-provisioner-secret';
    const wrongSecretRes = await invokeHandler(setupStripeProductsHandler, {
      method: 'POST',
      headers: { 'x-admin-setup-secret': 'wrong-secret' },
      body: {},
    });
    expect(wrongSecretRes.statusCode).toBe(401);

    const unconfiguredRes = await invokeHandler(setupStripeProductsHandler, {
      method: 'POST',
      headers: { 'x-admin-setup-secret': 'phase11-stripe-provisioner-secret' },
      body: {},
    });
    expect(unconfiguredRes.statusCode).toBe(503);
    expect(unconfiguredRes.body.code).toBe('STRIPE_UNCONFIGURED');
    expect(JSON.stringify(unconfiguredRes.body)).not.toContain('sk_live');
    const stripeAudit = mockState.auditCalls.find((c) => c.action === 'provision_stripe_catalog_unconfigured');
    expect(stripeAudit).toBeTruthy();
    expect(stripeAudit.status).toBe('warning');
  });
});
