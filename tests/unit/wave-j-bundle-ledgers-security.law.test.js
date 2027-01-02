/**
 * Wave J — Bundle Diet, Dedicated SQL Ledgers, Hot-Query Indexes & API Security Audit Law Suite (2026-12-02)
 *
 * Verifies every Wave J deliverable and pins permanent zero-regression laws:
 *  1. Lazy `next/dynamic(..., { ssr: false })` wiring of `CashierSecondaryModals`,
 *     `WaitlistSecondaryModals`, and `TablesSecondaryModals` in `pages/commander/cashier.js`,
 *     `pages/commander/waitlist/desk.js`, and `pages/commander/tables.js`
 *  2. Unit & wiring tests for `src/lib/commander/dedicatedLedgerAdapter.js`
 *     (`DEDICATED_LEDGER_TABLES`, `DEDICATED_TABLE_CONFIG`, `isMissingTableError`,
 *     graceful `42P01` / `PGRST205` fallback, successful read/insert/upsert/update paths,
 *     and wiring in `player-boxes.js`, `jackpot-ledger.js`, `satellite-tickets.js`, and `takeover.js`)
 *  3. Idempotency & guard checks on `supabase/migrations/20261202_commander_hot_query_indexes.sql`
 *  4. Repo-wide API security, rate-limit, Cache-Control & dead-route certification via
 *     `scripts/audit-api-security.mjs` (`auditAllApiRoutes`)
 *  5. Global `#SMARTERDESIGN` palette, zero-emoji, zero-raw-`json.data`, and zero-native-dialog
 *     hygiene across all Wave J files
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEDICATED_LEDGER_TABLES,
  DEDICATED_TABLE_CONFIG,
  toUuidOrNull,
  toVenueIdInt,
  toCents,
  fromCents,
  isMissingTableError,
  readDedicatedRows,
  insertDedicatedRow,
  updateDedicatedRow,
  upsertDedicatedRow,
} from '../../src/lib/commander/dedicatedLedgerAdapter.js';
import { auditAllApiRoutes } from '../../scripts/audit-api-security.mjs';
import { auditMigration } from '../../scripts/ci/check-explicit-table-access.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');
const read = (relPath) => readFileSync(join(ROOT, relPath), 'utf8');

const WAVE_J_NEW_FILES = [
  'src/lib/commander/dedicatedLedgerAdapter.js',
  'scripts/audit-api-security.mjs',
  'src/components/commander/cashier/CashierSecondaryModals.jsx',
  'src/components/commander/waitlist/WaitlistSecondaryModals.jsx',
  'src/components/commander/tables/TablesSecondaryModals.jsx',
];

const WAVE_J_LEDGER_API_FILES = [
  {
    file: 'pages/api/cashier/player-boxes.js',
    tableKey: 'player_boxes',
    expectedCalls: ['readDedicatedRows', 'insertDedicatedRow', 'updateDedicatedRow'],
  },
  {
    file: 'pages/api/promotions/jackpot-ledger.js',
    tableKey: 'jackpot_ledger',
    expectedCalls: ['readDedicatedRows'],
    expectedRpc: 'fn_commander_jackpot_ledger_mutate',
  },
  {
    file: 'pages/api/tournaments/[id]/satellite-tickets.js',
    tableKey: 'satellite_tickets',
    expectedCalls: ['readDedicatedRows', 'insertDedicatedRow'],
  },
  {
    file: 'pages/api/displays/takeover.js',
    tableKey: 'display_takeovers',
    expectedCalls: ['readDedicatedRows', 'insertDedicatedRow', 'updateDedicatedRow'],
  },
];

/**
 * Create a chainable, awaitable Supabase query mock capturing every method call.
 */
function createMockSupabase(terminalResult, { throwError = null } = {}) {
  const calls = [];
  const builder = {
    select: vi.fn((...args) => {
      calls.push(['select', ...args]);
      return builder;
    }),
    insert: vi.fn((...args) => {
      calls.push(['insert', ...args]);
      return builder;
    }),
    upsert: vi.fn((...args) => {
      calls.push(['upsert', ...args]);
      return builder;
    }),
    update: vi.fn((...args) => {
      calls.push(['update', ...args]);
      return builder;
    }),
    eq: vi.fn((...args) => {
      calls.push(['eq', ...args]);
      return builder;
    }),
    is: vi.fn((...args) => {
      calls.push(['is', ...args]);
      return builder;
    }),
    gte: vi.fn((...args) => {
      calls.push(['gte', ...args]);
      return builder;
    }),
    order: vi.fn((...args) => {
      calls.push(['order', ...args]);
      return builder;
    }),
    limit: vi.fn((...args) => {
      calls.push(['limit', ...args]);
      return builder;
    }),
    maybeSingle: vi.fn((...args) => {
      calls.push(['maybeSingle', ...args]);
      return builder;
    }),
    then: (resolve, reject) => {
      if (throwError) {
        return Promise.reject(throwError).then(resolve, reject);
      }
      return Promise.resolve(terminalResult).then(resolve, reject);
    },
  };

  const supabase = {
    from: vi.fn((table) => {
      calls.push(['from', table]);
      return builder;
    }),
  };

  return { supabase, builder, calls };
}

describe('Wave J.1 — Lazy next/dynamic({ ssr: false }) Secondary Modal Bundle Diet', () => {
  const BUNDLE_WIRING = [
    {
      page: 'pages/commander/cashier.js',
      component: 'CashierSecondaryModals',
      modalFile: 'src/components/commander/cashier/CashierSecondaryModals.jsx',
      importFragment: 'components/commander/cashier/CashierSecondaryModals',
    },
    {
      page: 'pages/commander/waitlist/desk.js',
      component: 'WaitlistSecondaryModals',
      modalFile: 'src/components/commander/waitlist/WaitlistSecondaryModals.jsx',
      importFragment: 'components/commander/waitlist/WaitlistSecondaryModals',
    },
    {
      page: 'pages/commander/tables.js',
      component: 'TablesSecondaryModals',
      modalFile: 'src/components/commander/tables/TablesSecondaryModals.jsx',
      importFragment: 'components/commander/tables/TablesSecondaryModals',
    },
  ];

  it('cashier.js, waitlist/desk.js, and tables.js lazy-load their SecondaryModals via next/dynamic(..., { ssr: false }) without eager imports', () => {
    for (const { page, component, modalFile, importFragment } of BUNDLE_WIRING) {
      expect(existsSync(join(ROOT, modalFile)), `${modalFile} must exist`).toBe(true);
      const modalSrc = read(modalFile);
      expect(modalSrc, `${modalFile} must export default ${component}`).toMatch(
        new RegExp(`export\\s+default\\s+function\\s+${component}\\b`)
      );

      const pageSrc = read(page);
      expect(pageSrc, `${page} must import dynamic from next/dynamic`).toMatch(
        /import\s+dynamic\s+from\s+['"]next\/dynamic['"]/
      );

      const escapedFragment = importFragment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const dynamicRe = new RegExp(
        `const\\s+${component}\\s*=\\s*dynamic\\(\\s*\\(\\)\\s*=>\\s*import\\(\\s*(?:/\\* webpackChunkName: "[\\w-]+" \\*/\\s*)?['"][^'"]*${escapedFragment}['"]\\s*\\)\\s*,\\s*\\{\\s*ssr:\\s*false\\s*\\}\\s*\\)`
      );
      expect(pageSrc, `${page} must wire ${component} via dynamic(..., { ssr: false })`).toMatch(dynamicRe);

      // Guard against accidental eager static import of the secondary modal bundle
      const eagerImportRe = new RegExp(`^\\s*import\\s+[^;\\n]*${component}[^;\\n]*from\\s+['"]`, 'm');
      expect(pageSrc, `${page} must not eagerly static-import ${component}`).not.toMatch(eagerImportRe);

      // Must actually render the lazy-loaded component
      expect(pageSrc, `${page} must render <${component}`).toContain(`<${component}`);
    }
  });
});

describe('Wave J.2 — Dedicated SQL Ledger Dual-Write Adapter & API Wiring', () => {
  const VALID_UUID = '11111111-2222-4333-8444-555555555555';

  it('maps all 4 table keys to canonical public commander_* SQL table names with explicit column allowlists', () => {
    expect(DEDICATED_LEDGER_TABLES).toEqual({
      player_boxes: 'commander_player_boxes',
      jackpot_ledger: 'commander_jackpot_ledger',
      satellite_tickets: 'commander_satellite_tickets',
      display_takeovers: 'commander_display_takeovers',
    });

    for (const [key, tableName] of Object.entries(DEDICATED_LEDGER_TABLES)) {
      const cfg = DEDICATED_TABLE_CONFIG[key];
      expect(cfg, `config missing for ${key}`).toBeDefined();
      expect(cfg.table).toBe(tableName);
      expect(cfg.columns).toContain('id');
      expect(cfg.columns).toContain('venue_id');
      expect(cfg.columns).toContain(cfg.defaultOrder.column);
    }
  });

  it('normalizes UUIDs, venue IDs, currency cents, and detects missing-table Postgres/PostgREST errors', () => {
    expect(toUuidOrNull(`  ${VALID_UUID}  `)).toBe(VALID_UUID);
    expect(toUuidOrNull('not-a-uuid')).toBeNull();
    expect(toUuidOrNull(null)).toBeNull();

    expect(toVenueIdInt('42')).toBe(42);
    expect(toVenueIdInt(7)).toBe(7);
    expect(toVenueIdInt('venue-abc')).toBe('venue-abc');

    expect(toCents(19.99)).toBe(1999);
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents('bad')).toBe(0);

    expect(fromCents(1999)).toBe(19.99);
    expect(fromCents(NaN)).toBe(0);

    expect(isMissingTableError({ code: '42P01' })).toBe(true);
    expect(isMissingTableError({ code: 'pgrst205' })).toBe(true);
    expect(isMissingTableError({ message: 'relation "public.commander_player_boxes" does not exist' })).toBe(true);
    expect(isMissingTableError({ message: 'Could not find the table in the schema cache' })).toBe(true);
    expect(isMissingTableError({ code: '23505', message: 'duplicate key value' })).toBe(false);
    expect(isMissingTableError(null)).toBe(false);
  });

  it('falls back cleanly with { available: false, fallback: true } on 42P01 and PGRST205 across read, insert, upsert, and update without throwing', async () => {
    const missingErrors = [
      { code: '42P01', message: 'relation "public.commander_player_boxes" does not exist' },
      { code: 'PGRST205', message: 'Could not find the table in schema cache' },
    ];

    for (const err of missingErrors) {
      const { supabase: readSb } = createMockSupabase({ data: null, error: err });
      const readRes = await readDedicatedRows(readSb, 'player_boxes', 42);
      expect(readRes).toEqual({ available: false, fallback: true, rows: [], error: null });

      const { supabase: insertSb } = createMockSupabase({ data: null, error: err });
      const insertRes = await insertDedicatedRow(insertSb, 'jackpot_ledger', {
        venue_id: 42,
        pool_key: 'primary_bbj',
        entry_type: 'drop',
        amount_cents: 5000,
      });
      expect(insertRes).toEqual({ available: false, fallback: true, row: null, error: null });

      const { supabase: upsertSb } = createMockSupabase({ data: null, error: err });
      const upsertRes = await upsertDedicatedRow(
        upsertSb,
        'satellite_tickets',
        { venue_id: 42, holder_name: 'Alice', ticket_value_cents: 10000, status: 'issued' },
        'id'
      );
      expect(upsertRes).toEqual({ available: false, fallback: true, row: null, error: null });

      const { supabase: updateSb } = createMockSupabase({ data: null, error: err });
      const updateRes = await updateDedicatedRow(updateSb, 'display_takeovers', VALID_UUID, 42, {
        priority: 'high',
      });
      expect(updateRes).toEqual({ available: false, fallback: true, matched: false, row: null, error: null });
    }

    // Thrown 42P01 exception also degrades cleanly without throwing
    const { supabase: throwSb } = createMockSupabase(null, {
      throwError: Object.assign(new Error('undefined_table'), { code: '42P01' }),
    });
    await expect(readDedicatedRows(throwSb, 'display_takeovers', 10)).resolves.toEqual({
      available: false,
      fallback: true,
      rows: [],
      error: null,
    });

    // Invalid table key or missing supabase client degrades safely
    await expect(readDedicatedRows(null, 'player_boxes', 1)).resolves.toEqual({
      available: false,
      fallback: true,
      rows: [],
      error: null,
    });
    await expect(insertDedicatedRow(createMockSupabase({}).supabase, 'unknown_table', { venue_id: 1 })).resolves.toEqual({
      available: false,
      fallback: true,
      row: null,
      error: null,
    });
    await expect(updateDedicatedRow(createMockSupabase({}).supabase, 'player_boxes', 'not-a-uuid', 1, { status: 'closed' })).resolves.toEqual({
      available: false,
      fallback: true,
      matched: false,
      row: null,
      error: null,
    });
  });

  it('executes successful readDedicatedRows with venue scoping, allowed filters, gte, order, and clamped limit', async () => {
    const sampleRows = [
      { id: VALID_UUID, venue_id: 42, box_number: 'B-01', holder_name: 'Jane Doe', deposit_balance_cents: 25000, status: 'active' },
    ];
    const { supabase, builder } = createMockSupabase({ data: sampleRows, error: null });

    const res = await readDedicatedRows(supabase, 'player_boxes', '42', {
      filters: { status: 'active', member_id: null, forbidden_col: 'ignored' },
      gte: { deposit_balance_cents: 1000, forbidden_gte: 99 },
      orderBy: { column: 'opened_at', ascending: true },
      limit: 99999,
    });

    expect(res).toEqual({ available: true, fallback: false, rows: sampleRows, error: null });
    expect(supabase.from).toHaveBeenCalledWith('commander_player_boxes');
    expect(builder.eq).toHaveBeenCalledWith('venue_id', 42);
    expect(builder.eq).toHaveBeenCalledWith('status', 'active');
    expect(builder.is).toHaveBeenCalledWith('member_id', null);
    expect(builder.eq).not.toHaveBeenCalledWith('forbidden_col', expect.anything());
    expect(builder.gte).toHaveBeenCalledWith('deposit_balance_cents', 1000);
    expect(builder.gte).not.toHaveBeenCalledWith('forbidden_gte', expect.anything());
    expect(builder.order).toHaveBeenCalledWith('opened_at', { ascending: true });
    expect(builder.limit).toHaveBeenCalledWith(2000);
  });

  it('executes successful insertDedicatedRow and upsertDedicatedRow while stripping unallowed columns', async () => {
    const insertedRow = {
      id: VALID_UUID,
      venue_id: 12,
      pool_key: 'primary_bbj',
      entry_type: 'drop',
      amount_cents: 2000,
      balance_after_cents: 52000,
    };
    const { supabase, builder } = createMockSupabase({ data: insertedRow, error: null });

    const res = await insertDedicatedRow(supabase, 'jackpot_ledger', {
      venue_id: '12',
      pool_key: 'primary_bbj',
      entry_type: 'drop',
      amount_cents: 2000,
      balance_after_cents: 52000,
      malicious_col: 'DROP TABLE',
    });

    expect(res).toEqual({ available: true, fallback: false, row: insertedRow, error: null });
    expect(supabase.from).toHaveBeenCalledWith('commander_jackpot_ledger');
    expect(builder.insert).toHaveBeenCalledWith({
      venue_id: 12,
      pool_key: 'primary_bbj',
      entry_type: 'drop',
      amount_cents: 2000,
      balance_after_cents: 52000,
    });
    expect(builder.select).toHaveBeenCalledOnce();
    expect(builder.maybeSingle).toHaveBeenCalledOnce();

    const upsertedRow = { id: VALID_UUID, venue_id: 12, holder_name: 'Bob', ticket_value_cents: 50000, status: 'issued' };
    const { supabase: upsertSb, builder: upsertBuilder } = createMockSupabase({ data: upsertedRow, error: null });
    const upsertRes = await upsertDedicatedRow(
      upsertSb,
      'satellite_tickets',
      { id: VALID_UUID, venue_id: '12', holder_name: 'Bob', ticket_value_cents: 50000, status: 'issued', extra: true },
      'id'
    );
    expect(upsertRes).toEqual({ available: true, fallback: false, row: upsertedRow, error: null });
    expect(upsertSb.from).toHaveBeenCalledWith('commander_satellite_tickets');
    expect(upsertBuilder.upsert).toHaveBeenCalledWith(
      { id: VALID_UUID, venue_id: 12, holder_name: 'Bob', ticket_value_cents: 50000, status: 'issued' },
      { onConflict: 'id' }
    );
  });

  it('executes successful updateDedicatedRow, strips immutable id/venue_id from patch, and reports matched=false on empty match', async () => {
    const updated = { id: VALID_UUID, venue_id: 9, deposit_balance_cents: 15000, status: 'active' };
    const { supabase, builder } = createMockSupabase({ data: updated, error: null });

    const res = await updateDedicatedRow(supabase, 'player_boxes', VALID_UUID, '9', {
      id: '99999999-9999-4999-8999-999999999999',
      venue_id: 999,
      deposit_balance_cents: 15000,
      status: 'active',
      unknown_field: 'ignored',
    });

    expect(res).toEqual({ available: true, fallback: false, matched: true, row: updated, error: null });
    expect(supabase.from).toHaveBeenCalledWith('commander_player_boxes');
    expect(builder.update).toHaveBeenCalledWith({ deposit_balance_cents: 15000, status: 'active' });
    expect(builder.eq).toHaveBeenCalledWith('id', VALID_UUID);
    expect(builder.eq).toHaveBeenCalledWith('venue_id', 9);

    const { supabase: noMatchSb } = createMockSupabase({ data: null, error: null });
    const noMatchRes = await updateDedicatedRow(noMatchSb, 'display_takeovers', VALID_UUID, 9, {
      title: 'Updated Takeover',
    });
    expect(noMatchRes).toEqual({ available: true, fallback: false, matched: false, row: null, error: null });
  });

  it('surfaces non-missing DB errors cleanly in fallback envelope without throwing', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const dbErr = { code: '57014', message: 'statement timeout' };
      const { supabase } = createMockSupabase({ data: null, error: dbErr });
      const res = await readDedicatedRows(supabase, 'jackpot_ledger', 42);
      expect(res).toEqual({ available: false, fallback: true, rows: [], error: dbErr });
      expect(warnSpy).toHaveBeenCalledOnce();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('player-boxes.js, jackpot-ledger.js, satellite-tickets.js, and takeover.js all wire dedicatedLedgerAdapter', () => {
    for (const { file, tableKey, expectedCalls, expectedRpc } of WAVE_J_LEDGER_API_FILES) {
      expect(existsSync(join(ROOT, file)), `${file} must exist`).toBe(true);
      const src = read(file);
      expect(src, `${file} must import dedicatedLedgerAdapter`).toContain('dedicatedLedgerAdapter');
      expect(src, `${file} must reference table key '${tableKey}'`).toContain(`'${tableKey}'`);
      for (const fnName of expectedCalls) {
        expect(src, `${file} must call ${fnName}`).toContain(`${fnName}(`);
      }
      if (expectedRpc) {
        expect(src, `${file} must call ${expectedRpc}`).toContain(expectedRpc);
      }
    }
  });
});

describe('Wave J.3 — Hot-Query Composite Indexes Migration Idempotency', () => {
  const MIGRATION_PATH = 'supabase/migrations/20261202_commander_hot_query_indexes.sql';
  const EXPECTED_INDEXES = [
    { table: 'commander_waitlist', index: 'idx_commander_waitlist_venue_status_created' },
    { table: 'commander_games', index: 'idx_commander_games_venue_status_table_number' },
    { table: 'commander_games', index: 'idx_commander_games_venue_status_table_id' },
    { table: 'commander_floor_calls', index: 'idx_commander_floor_calls_venue_status_created' },
    { table: 'commander_audit_logs', index: 'idx_commander_audit_logs_venue_created_desc' },
    { table: 'commander_tournament_entries', index: 'idx_commander_tournament_entries_tourney_status_table' },
  ];

  it('uses CREATE INDEX IF NOT EXISTS, guards every block with information_schema.tables, has zero CREATE TABLE, and passes auditMigration', () => {
    expect(existsSync(join(ROOT, MIGRATION_PATH)), `${MIGRATION_PATH} missing`).toBe(true);
    const sql = read(MIGRATION_PATH);

    // Strip SQL line comments before scanning DDL statements
    const sqlNoComments = sql.replace(/--[^\n]*/g, '');

    expect(auditMigration(sql), 'explicit table access audit must report 0 findings').toEqual([]);
    expect(sqlNoComments, 'index-only migration must contain ZERO CREATE TABLE statements').not.toMatch(
      /\bCREATE\s+TABLE\b/i
    );
    expect(sqlNoComments, 'every CREATE INDEX must include IF NOT EXISTS').not.toMatch(
      /\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?!IF\s+NOT\s+EXISTS\b)/i
    );

    const doBlocks = sqlNoComments.match(/\bDO\s+\$\$[\s\S]*?END\s+\$\$/gi) || [];
    expect(doBlocks.length).toBeGreaterThanOrEqual(5);
    for (const block of doBlocks) {
      expect(block, 'each DO block must guard on information_schema.tables').toMatch(/information_schema\.tables/i);
      expect(block, 'each DO block must guard on information_schema.columns').toMatch(/information_schema\.columns/i);
    }

    for (const { table, index } of EXPECTED_INDEXES) {
      expect(sqlNoComments, `missing idempotent index ${index} on public.${table}`).toMatch(
        new RegExp(`CREATE\\s+INDEX\\s+IF\\s+NOT\\s+EXISTS\\s+${index}\\s+ON\\s+public\\.${table}\\b`, 'i')
      );
    }
  });
});

describe('Wave J.4 — Repo-Wide API Security, Rate-Limit, Cache-Control & Dead-Route Audit', () => {
  // Explicit allowlist of every intentionally unauthenticated API route in `pages/api/**`.
  // Every route here MUST carry a standalone `// Auth: PUBLIC` marker line, and NO route
  // outside this allowlist may remain unauthenticated (whether GET or mutating).
  const EXPLICIT_PUBLIC_ROUTE_ALLOWLIST = new Set([
    'pages/api/admin/pin-logout.js',
    'pages/api/ai/wait-time/[venueId].js',
    'pages/api/desk-display/device.js',
    'pages/api/desktop-release.js',
    'pages/api/displays/reconnect.js',
    'pages/api/download.js',
    'pages/api/freerolls/[id]/sponsor-metric.js',
    'pages/api/games/live.js',
    'pages/api/leaderboards/active.js',
    'pages/api/leads.js',
    'pages/api/leagues/active.js',
    'pages/api/og/freeroll-card/[id].js',
    'pages/api/onboarding/request.js',
    'pages/api/promotions/active.js',
    'pages/api/public/calendar-feed.js',
    'pages/api/public/embed-feed.js',
    'pages/api/public/league-calendar.js',
    'pages/api/public/league-career.js',
    'pages/api/public/league-rankings.js',
    'pages/api/public/league-sponsor-track.js',
    'pages/api/public/league-standings.js',
    'pages/api/public/member-prefill.js',
    'pages/api/public/stream-table.js',
    'pages/api/public/venue-live-snapshot.js',
    'pages/api/public/venue-offerings.js',
    'pages/api/tournaments/[id]/break-alert.js',
    'pages/api/venues/index.js',
    'pages/api/waitlist/eta.js',
    'pages/api/demo/jaqk-launch.js',
    'pages/api/demo/jaqk-onboarding-lead.js',
    'pages/api/demo/jaqk-status.js',
  ]);

  it('auditAllApiRoutes executes cleanly across the repo, audits >= 300 API routes, and reports zero unguarded or undocumented public routes', () => {
    const report = auditAllApiRoutes(ROOT);

    expect(report).toBeDefined();
    expect(report.summary.totalApis).toBeGreaterThanOrEqual(300);
    expect(report.summary.unguardedCount, `unguarded routes: ${report.findings.unguardedRoutes.join(', ')}`).toBe(0);
    expect(report.findings.unguardedRoutes).toEqual([]);
    expect(report.summary.publicDocumentedCount).toBe(0);

    // Every unauthenticated public route MUST carry an explicit `// Auth: PUBLIC` marker
    // AND be registered in EXPLICIT_PUBLIC_ROUTE_ALLOWLIST.
    const unexpectedPublic = [];
    const unmarkedPublic = [];
    for (const pub of report.findings.publicRoutes) {
      if (!pub.explicitMarker) unmarkedPublic.push(pub.file);
      if (!EXPLICIT_PUBLIC_ROUTE_ALLOWLIST.has(pub.file)) unexpectedPublic.push(pub.file);
    }
    expect(unmarkedPublic, `public routes missing explicit // Auth: PUBLIC marker: ${unmarkedPublic.join(', ')}`).toEqual([]);
    expect(unexpectedPublic, `unlisted public routes not in EXPLICIT_PUBLIC_ROUTE_ALLOWLIST: ${unexpectedPublic.join(', ')}`).toEqual([]);

    // Every allowlisted route present on disk must be classified public_explicit (prevents stale entries).
    const foundPublicFiles = new Set(report.findings.publicRoutes.map((p) => p.file));
    for (const allowedFile of EXPLICIT_PUBLIC_ROUTE_ALLOWLIST) {
      if (existsSync(join(ROOT, allowedFile))) {
        expect(foundPublicFiles.has(allowedFile), `allowlisted public route ${allowedFile} should be classified public_explicit`).toBe(true);
      }
    }

    expect(
      report.summary.rateLimitMissingCount,
      `routes missing rate limit: ${report.findings.rateLimitMissingRoutes.join(', ')}`
    ).toBe(0);
    expect(report.findings.rateLimitMissingRoutes).toEqual([]);
    expect(report.summary.rateLimitedNonExemptPct).toBe(100);
    expect(
      report.summary.cacheControlMissingAuthOrMutatingCount,
      `auth/mutating routes missing Cache-Control: ${report.findings.cacheControlMissingAuthOrMutatingRoutes.join(', ')}`
    ).toBe(0);
    expect(report.findings.cacheControlMissingAuthOrMutatingRoutes).toEqual([]);
    expect(
      report.summary.unreferencedStubPagesCount,
      `unreferenced stub Commander pages: ${report.findings.unreferencedStubPages.join(', ')}`
    ).toBe(0);
    expect(report.findings.unreferencedStubPages).toEqual([]);
  }, 30000);

  it('catches unguarded GET and POST routes even when prose comments mention unauthenticated or public data', () => {
    const synthRoot = mkdtempSync(join(tmpdir(), 'audit-api-sec-synth-'));
    try {
      const apiDir = join(synthRoot, 'pages', 'api');
      mkdirSync(apiDir, { recursive: true });

      // 1. Unguarded GET with prose comments trying to spoof the old heuristic -> MUST be caught as unguarded!
      writeFileSync(
        join(apiDir, 'leaky-get.js'),
        [
          '// TODO: reject unauthenticated callers before shipping public data',
          'export default async function handler(req, res) {',
          '  if (req.method !== "GET") return res.status(405).end();',
          '  return res.status(200).json({ ok: true });',
          '}',
        ].join('\n'),
        'utf8'
      );

      // 2. Unguarded POST with loose "no auth required" prose comment -> MUST be caught as unguarded!
      writeFileSync(
        join(apiDir, 'leaky-post.js'),
        [
          '// no auth required in dev',
          'export default async function handler(req, res) {',
          '  if (req.method !== "POST") return res.status(405).end();',
          '  return res.status(200).json({ ok: true });',
          '}',
        ].join('\n'),
        'utf8'
      );

      // 3. Explicit // Auth: PUBLIC marker -> classified public_explicit
      writeFileSync(
        join(apiDir, 'explicit-public.js'),
        [
          '// Auth: PUBLIC - catalog endpoint',
          'export default async function handler(req, res) {',
          '  if (req.method !== "GET") return res.status(405).end();',
          '  return res.status(200).json({ ok: true });',
          '}',
        ].join('\n'),
        'utf8'
      );

      // 4. Route guarded by guardStaffOrTvRead -> classified guarded + implicit Cache-Control covered
      writeFileSync(
        join(apiDir, 'tv-guarded.js'),
        [
          'export default async function handler(req, res) {',
          '  const staff = await guardStaffOrTvRead(req, res, sb);',
          '  if (!staff) return;',
          '  return res.status(200).json({ ok: true });',
          '}',
        ].join('\n'),
        'utf8'
      );

      const synthReport = auditAllApiRoutes(synthRoot);
      expect(synthReport.summary.unguardedCount).toBe(2);
      expect(synthReport.findings.unguardedRoutes).toEqual([
        'pages/api/leaky-get.js',
        'pages/api/leaky-post.js',
      ]);
      expect(synthReport.summary.publicDocumentedCount).toBe(0);
      expect(synthReport.summary.publicExplicitCount).toBe(1);
      expect(synthReport.summary.guardedCount).toBe(1);

      const tvRoute = synthReport.routes.find((r) => r.file === 'pages/api/tv-guarded.js');
      expect(tvRoute?.auth.category).toBe('guarded');
      expect(tvRoute?.auth.guards).toContain('guardStaffOrTvRead');
      expect(tvRoute?.cacheControl.covered).toBe(true);
    } finally {
      rmSync(synthRoot, { recursive: true, force: true });
    }
  });
});

describe('Wave J.5 — Global #SMARTERDESIGN Palette & Hygiene Laws', () => {
  const PROHIBITED_HEX = new RegExp(
    '#(?:' + ['F59E0B', 'F97316', 'A855F7', '1877F2'].join('|') + ')\\b',
    'gi'
  );
  const RAW_JSON_DATA = /\bjson\.data(?:\?\.|\.)[A-Za-z_]/g;
  const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu;
  const NATIVE_DIALOG_RE = /(?<![.\w])(?:alert|confirm|prompt)\(|\bwindow\.(?:alert|confirm|prompt)\(/g;

  it('all new Wave J files exist and contain ZERO prohibited #SMARTERDESIGN hex colors', () => {
    const hits = [];
    for (const file of WAVE_J_NEW_FILES) {
      expect(existsSync(join(ROOT, file)), `${file} missing`).toBe(true);
      const m = read(file).match(PROHIBITED_HEX);
      if (m) hits.push(`${file}: ${[...new Set(m)].join(', ')}`);
    }
    expect(hits).toEqual([]);
  });

  it('all new Wave J files contain ZERO raw json.data field accesses', () => {
    const hits = [];
    for (const file of WAVE_J_NEW_FILES) {
      const m = read(file).match(RAW_JSON_DATA);
      if (m) hits.push(`${file}: ${m.join(', ')}`);
    }
    expect(hits).toEqual([]);
  });

  it('all new Wave J files contain ZERO emoji characters and ZERO native alert/confirm/prompt calls', () => {
    const emojiHits = [];
    const dialogHits = [];
    for (const file of WAVE_J_NEW_FILES) {
      const src = read(file);
      const em = src.match(EMOJI_RE);
      if (em) emojiHits.push(`${file}: ${em.join(' ')}`);
      const dg = src.match(NATIVE_DIALOG_RE);
      if (dg) dialogHits.push(`${file}: ${dg.join(', ')}`);
    }
    expect(emojiHits).toEqual([]);
    expect(dialogHits).toEqual([]);
  });
});
