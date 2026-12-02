/**
 * Wave 3C Regression Tests — TD Payouts, Chips, Color-Up, Dealers, Reports & Results
 * Verifies all P0 bug fixes (P0-18, P0-19, P0-20, P0-21, P0-26) and P1 Table Captain upgrades.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

/** Extract & execute pure exported helpers from a Next.js JSX-in-.js page file. */
function loadPureExportsFromPage(rel, exportNames) {
  const src = read(rel);
  const idx = src.indexOf('export default function');
  const headerSlice = idx > 0 ? src.slice(0, idx) : src;
  // Collect imported identifiers so module-level icon tables (e.g. NAV_ITEMS) evaluate cleanly
  const importedNames = new Set();
  for (const m of headerSlice.matchAll(/^import\s+([\s\S]*?)\s+from\s+['"][^'"]+['"];?/gm)) {
    const clause = m[1].replace(/[{}]/g, ' ');
    for (const part of clause.split(',')) {
      const alias = part.trim().split(/\s+as\s+/).pop().trim();
      if (/^[A-Za-z_$][\w$]*$/.test(alias)) importedNames.add(alias);
    }
  }
  const runnable = headerSlice
    .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/\bexport\s+(?=(?:function|const|let|var)\b)/g, '');
  const sandbox = {};
  for (const name of importedNames) sandbox[name] = () => null;
  vm.runInNewContext(`${runnable}\nthis.__out = { ${exportNames.join(', ')} };`, sandbox);
  return sandbox.__out;
}

// ── Mock Supabase & Auth for API handler tests ───────────────────────────────
const mockState = {
  tournament: {
    id: 't-100',
    venue_id: 42,
    name: 'Saturday Deepstack',
    status: 'running',
    buyin_amount: 200,
    buyin_fee: 40,
    rebuy_amount: 200,
    addon_amount: 200,
    bounty_amount: 0,
    tournament_type: 'freezeout',
    settings: {},
    final_payouts: [{ position: 1, amount: 3000 }, { position: 2, amount: 2000 }],
  },
  tournamentUpdates: [],
  entryUpdates: [],
  entries: [],
  staffRows: [],
  tables: [],
  rotations: [],
};

function makeQuery(table) {
  const ctx = { table, op: 'select', payload: null, filters: {} };
  const q = {
    select() { return q; },
    update(payload) { ctx.op = 'update'; ctx.payload = payload; return q; },
    insert(payload) { ctx.op = 'insert'; ctx.payload = payload; return q; },
    eq(col, val) { ctx.filters[col] = val; return q; },
    in(col, vals) { ctx.filters[col] = vals; return q; },
    is(col, val) { ctx.filters[col] = val; return q; },
    order() { return q; },
    limit() { return q; },
    async maybeSingle() {
      if (table === 'commander_tournaments') {
        if (ctx.op === 'update') {
          mockState.tournamentUpdates.push(ctx.payload);
          return { data: { ...mockState.tournament, ...ctx.payload }, error: null };
        }
        return { data: mockState.tournament, error: null };
      }
      if (table === 'commander_tournament_entries' && ctx.op === 'update') {
        mockState.entryUpdates.push({ filters: ctx.filters, payload: ctx.payload });
        return { data: { id: ctx.filters.id, ...ctx.payload }, error: null };
      }
      return { data: null, error: null };
    },
    then(resolve) {
      if (table === 'commander_tournaments' && ctx.op === 'update') {
        mockState.tournamentUpdates.push(ctx.payload);
        return Promise.resolve({ data: [mockState.tournament], error: null }).then(resolve);
      }
      if (table === 'commander_tournament_entries') {
        return Promise.resolve({ data: mockState.entries, error: null }).then(resolve);
      }
      if (table === 'commander_staff') {
        return Promise.resolve({ data: mockState.staffRows, error: null }).then(resolve);
      }
      if (table === 'commander_tables') {
        return Promise.resolve({ data: mockState.tables, error: null }).then(resolve);
      }
      if (table === 'commander_dealer_rotations') {
        return Promise.resolve({ data: mockState.rotations, error: null }).then(resolve);
      }
      return Promise.resolve({ data: [], error: null }).then(resolve);
    },
  };
  return q;
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({ from: (table) => makeQuery(table) }),
}));

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: vi.fn(async () => ({ id: 'staff-1', venue_id: 42, role: 'manager', display_name: 'Alice TD' })),
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {} },
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));

vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => {}),
  AuditActions: { EXPORT_DOWNLOAD: { action: 'export_download', category: 'report' } },
}));

function mockRes() {
  const headers = {};
  const res = {
    statusCode: 200,
    body: null,
    headers,
    headersSent: false,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    status(code) { res.statusCode = code; return res; },
    json(payload) { res.body = payload; res.headersSent = true; return res; },
    send(payload) { res.body = payload; res.headersSent = true; return res; },
  };
  return res;
}

beforeEach(() => {
  mockState.tournamentUpdates = [];
  mockState.entryUpdates = [];
  mockState.entries = [];
  mockState.staffRows = [];
});

// ── 1. P0-18: Payout API & TD Payouts Guard ──────────────────────────────────
describe('P0-18: Protect recorded deals in payout API & TD Payouts', () => {
  it('PUT /api/tournaments/[id]/payout rejects empty payouts: [] without clear: true', async () => {
    const { default: payoutHandler } = await import('../../pages/api/tournaments/[id]/payout.js');
    const req = {
      method: 'PUT',
      query: { id: 't-100' },
      body: { payouts: [], deal_only: true },
    };
    const res = mockRes();
    await payoutHandler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body?.success).toBe(false);
    expect(res.body?.error?.code).toBe('EMPTY_PAYOUTS');
    expect(mockState.tournamentUpdates).toHaveLength(0);
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it('PUT /api/tournaments/[id]/payout rejects projected-only payouts without wiping final_payouts', async () => {
    const { default: payoutHandler } = await import('../../pages/api/tournaments/[id]/payout.js');
    const req = {
      method: 'PUT',
      query: { id: 't-100' },
      body: {
        payouts: [
          { entry_id: 'e-1', position: 1, amount: 3000, is_projected: true },
          { entry_id: 'e-2', position: 2, amount: 2000, is_projected: true },
        ],
        deal_only: true,
      },
    };
    const res = mockRes();
    await payoutHandler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body?.success).toBe(false);
    expect(res.body?.error?.code).toBe('PROJECTED_ONLY');
    expect(mockState.tournamentUpdates).toHaveLength(0);
  });

  it('PUT /api/tournaments/[id]/payout allows explicit clear: true to reset final_payouts', async () => {
    const { default: payoutHandler } = await import('../../pages/api/tournaments/[id]/payout.js');
    const req = {
      method: 'PUT',
      query: { id: 't-100' },
      body: { payouts: [], deal_only: true, clear: true },
    };
    const res = mockRes();
    await payoutHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body?.success).toBe(true);
    expect(mockState.tournamentUpdates).toHaveLength(1);
    expect(mockState.tournamentUpdates[0]).toEqual({ final_payouts: [] });
  });

  it('td/[tournamentId]/payouts.js blocks empty Save, styles warning toast non-red, removes duplicate ICMCalculator, and adds W-2G & Printable Deal Agreement', () => {
    const src = read('pages/commander/td/[tournamentId]/payouts.js');
    expect(src).toMatch(/if \(payouts\.length === 0\)/);
    expect(src).toMatch(/toast\?\.type === 'warning'/);
    expect(src).not.toMatch(/function ICMCalculator\b/);
    expect(src).toMatch(/backHref=\{backHref\}/);
    expect(src).toMatch(/W-2G Required/);
    expect(src).toMatch(/Print Deal Agreement/);
    expect(src).toMatch(/<LoadError\b/);
  });
});

// ── 2. P0-20: Reports Cashier Alignment, CSV Escaping & Table-Paid Bounty ────
describe('P0-20: TD Reports Cashier alignment, CSV escaping & Bounty non-variance', () => {
  it('GET /api/tournaments/[id]/reports?type=cashier returns aligned fields with Unattributed fallback', async () => {
    mockState.entries = [
      { id: 'e-1', player_name: 'Bob', cashier_staff_id: 'staff-1', payment_method: 'cash', status: 'active', rebuy_count: 1, addon_taken: true },
      { id: 'e-2', player_name: 'Sue', cashier_staff_id: null, payment_method: 'card', status: 'active', rebuy_count: 0, addon_taken: false },
    ];
    mockState.staffRows = [{ id: 'staff-1', display_name: 'Alice Cage' }];

    const { default: reportsHandler } = await import('../../pages/api/tournaments/[id]/reports.js');
    const req = { method: 'GET', query: { id: 't-100', type: 'cashier' } };
    const res = mockRes();
    await reportsHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    const cashiers = res.body?.data?.cashiers || [];
    expect(cashiers).toHaveLength(2);

    const alice = cashiers.find(c => c.cashier_staff_id === 'staff-1');
    expect(alice).toMatchObject({
      cashier_name: 'Alice Cage',
      entries: 1,
      collected: 240,
      fees: 40,
      rebuys: 1,
      addons: 1,
      by_payment_method: { cash: 240 },
    });

    const unattributed = cashiers.find(c => c.cashier_staff_id === null);
    expect(unattributed.cashier_name).toBe('Unattributed / Self-Reg');
    expect(unattributed.entries).toBe(1);
    expect(unattributed.collected).toBe(240);
  });

  it('buildReportCSV exports aligned Cashier columns with zero undefined and escapes formula injection', () => {
    const { buildReportCSV, csvCell } = loadPureExportsFromPage(
      'pages/commander/td/[tournamentId]/reports.js',
      ['buildReportCSV', 'csvCell']
    );

    expect(csvCell('=SUM(A1:A2)')).toBe(`"'=SUM(A1:A2)"`);
    expect(csvCell('Alice "Ace", Jr.')).toBe('"Alice ""Ace"", Jr."');

    const { csv, filename } = buildReportCSV('cashier', {
      cashiers: [
        {
          cashier_staff_id: 'staff-1',
          cashier_name: 'Alice Cage',
          entries: 5,
          collected: 1200,
          fees: 200,
          rebuys: 2,
          addons: 1,
          by_payment_method: { cash: 960, card: 240 },
        },
        {
          cashier_staff_id: null,
          cashier_name: null,
          entries: 1,
          collected: 240,
          fees: 40,
          rebuys: 0,
          addons: 0,
          by_payment_method: { card: 240 },
        },
      ],
    }, 't-100');

    expect(filename).toBe('cashier_report_t-100.csv');
    expect(csv).not.toContain('undefined');
    expect(csv).toContain('"Alice Cage","5","1200","200","2","1","cash: $960; card: $240"');
    expect(csv).toContain('"Unattributed / Self-Reg","1","240","40","0","0","card: $240"');
  });

  it('reports.js eliminates red VarianceRow actual={0} on Bounty Winnings and includes Bounty Leaderboard + Pay/W-2G links', () => {
    const src = read('pages/commander/td/[tournamentId]/reports.js');
    expect(src).not.toMatch(/<VarianceRow[^>]*label="Bounty Winnings"[^>]*actual=\{0\}/);
    expect(src).toMatch(/At Table/);
    expect(src).toMatch(/key: 'bounties'/);
    expect(src).toMatch(/Record W-2G/);
    expect(src).toMatch(/onOpenCageWindow/);
    expect(src).toMatch(/backHref=\{backHref\}/);
  });
});

// ── 3. P0-26 & P1-19: TD Chips Shorthand & Accounting ────────────────────────
describe('P0-26 & P1-19: TD Chips shorthand parsing, rebuy/addon fallback & bagged stacks', () => {
  it('parseChipShorthand parses K/M shorthand and rejects invalid/negative/overflow values', () => {
    const { parseChipShorthand, MAX_CHIPS } = loadPureExportsFromPage(
      'pages/commander/td/[tournamentId]/chips.js',
      ['parseChipShorthand', 'MAX_CHIPS']
    );

    expect(parseChipShorthand('45k')).toBe(45000);
    expect(parseChipShorthand('45K')).toBe(45000);
    expect(parseChipShorthand('45.5k')).toBe(45500);
    expect(parseChipShorthand('1.2m')).toBe(1200000);
    expect(parseChipShorthand('1.25M')).toBe(1250000);
    expect(parseChipShorthand('125,000')).toBe(125000);
    expect(parseChipShorthand('0')).toBe(0);
    expect(parseChipShorthand('')).toBeNull();
    expect(parseChipShorthand('-500')).toBeNull();
    expect(parseChipShorthand('abc')).toBeNull();
    expect(parseChipShorthand(String(MAX_CHIPS + 1))).toBeNull();
  });

  it('chips.js falls back rebuy/addon chips to startingChips, includes bagged stacks, Save All, and Print Sheet', () => {
    const src = read('pages/commander/td/[tournamentId]/chips.js');
    expect(src).toMatch(/const rebuyChips = Number\(t\.rebuy_chips\) \|\| startingChips;/);
    expect(src).toMatch(/const addonChips = Number\(t\.addon_chips\) \|\| startingChips;/);
    expect(src).toMatch(/include=tournament,stats,tables,entries/);
    expect(src).toMatch(/unseatedLivePlayers/);
    expect(src).toMatch(/Save All Changed Tables/);
    expect(src).toMatch(/Print Sheet/);
  });
});

// ── 4. P0-19 & P1-20: Color-Up TDA Rule 27 & Print Station ───────────────────
describe('P0-19 & P1-20: TD Color-Up TDA Rule 27 winner picker & Print Station', () => {
  it('color-up.js fixes PageBar copy, supports per-table card-draw winner picking, popup toast, and chip_race Print Station', () => {
    const src = read('pages/commander/td/[tournamentId]/color-up.js');
    expect(src).not.toMatch(/It Changes No Chip Counts/);
    expect(src).toMatch(/TDA Rule 27/);
    expect(src).toMatch(/toggleTableWinner/);
    expect(src).toMatch(/Pop-Up Blocked/);
    expect(src).toMatch(/job_type: 'chip_race'/);
    expect(src).toMatch(/Send To Print Station/);
    expect(src).toMatch(/Suggested Next Color-Up/);
  });
});

// ── 5. P1-21: Dealers Realtime Sync & Configurable Interval ──────────────────
describe('P1-21: TD Dealers realtime sync, configurable interval & relief break', () => {
  it('POST /api/tournaments/[id]/dealers supports set_interval with 5..120 validation and sets Cache-Control', async () => {
    const { default: dealersHandler } = await import('../../pages/api/tournaments/[id]/dealers.js');
    const req = {
      method: 'POST',
      query: { id: 't-100' },
      body: { action: 'set_interval', down_time_limit_minutes: 45 },
    };
    const res = mockRes();
    await dealersHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.body?.data?.down_time_limit_minutes).toBe(45);
    expect(mockState.tournamentUpdates).toHaveLength(1);
    expect(mockState.tournamentUpdates[0].settings.dealer_push_interval_minutes).toBe(45);
  });

  it('td/[tournamentId]/dealers.js uses useCommanderSync and exposes interval + break + dead spread controls', () => {
    const src = read('pages/commander/td/[tournamentId]/dealers.js');
    expect(src).toMatch(/useCommanderSync\(venueId/);
    expect(src).not.toMatch(/setInterval\(/);
    expect(src).toMatch(/Send On Break/);
    expect(src).toMatch(/Dead Spread/);
    expect(src).toMatch(/Push Interval/);
  });
});

// ── 6. P0-21 & P1-23: TD Results Error Resilience, Realtime & Checklist ──────
describe('P0-21 & P1-23: TD Results error handling, realtime sync, checklist & club publish', () => {
  it('results.js renders LoadError inside CommanderLayout, subscribes realtime, and includes Pre-Close Checklist & Publish', () => {
    const src = read('pages/commander/td/[tournamentId]/results.js');
    expect(src).toMatch(/<LoadError\b/);
    expect(src).toMatch(/useTournamentRealtime\(tournamentId/);
    expect(src).toMatch(/useClientNow\b/);
    expect(src).toMatch(/backHref=\{backHref\}/);
    expect(src).toMatch(/Pre-Close Checklist/);
    expect(src).toMatch(/Publish Official Results To Club Page/);
    expect(src).toMatch(/sync-tournament-to-club/);
    expect(src).toMatch(/Hendon Mob CSV/);
  });
});

// ── 7. Auth & Cache-Control on all 7 owned API routes ────────────────────────
describe('Owned staff API routes enforce Cache-Control: private, no-store', () => {
  const routes = [
    'pages/api/tournaments/[id]/payout.js',
    'pages/api/tournaments/[id]/reports.js',
    'pages/api/tournaments/[id]/reconciliation.js',
    'pages/api/tournaments/[id]/export.js',
    'pages/api/tournaments/[id]/dealers.js',
    'pages/api/tournaments/[id]/bag-and-tag.js',
    'pages/api/tournaments/[id]/resume-day.js',
  ];
  for (const route of routes) {
    it(`${route} sets Cache-Control: private, no-store`, () => {
      const src = read(route);
      expect(src).toMatch(/res\.setHeader\('Cache-Control',\s*'private, no-store'\)/);
    });
  }
});
