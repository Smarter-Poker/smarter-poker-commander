/**
 * Club Commander Tables & Floor Wave 2 — Lane 5 Verification Suite
 *
 * Covers all 6 Lane 5 deliverables end-to-end with real API handlers,
 * real HMAC-signed staff sessions (w2cHarness), and source/UI contract checks:
 *  1. Table Maintenance & Equipment Log (`pages/api/tables/maintenance.js`, `TableMaintenanceModal.jsx`)
 *  2. `/commander/tables` First-Load Bundle Split (`TablesSecondaryDrawers.jsx`, `pages/commander/tables.js`)
 *  3. Open Cash Game Presets & Layout Templates (`pages/api/floor/presets.js`, `pages/commander/open-game.js`)
 *  4. Floor Map Touch/Undo/Redo/Templates/Realtime & Pit Boss Wallboard (`pages/commander/floor.js`, `pages/commander/displays/floor-wallboard.js`)
 *  5. Table History Dispute CSV & Print Export (`src/components/commander/tables/TableHistoryPanel.jsx`)
 *  6. Floor Shift Report Per-Dealer Breakdown & 4-Weekday Trends (`pages/api/reports/floor-shift.js`, `src/components/commander/reports/FloorShiftReport.jsx`)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

const {
  default: maintenanceHandler,
  MAINTENANCE_CATEGORIES,
  MAX_MAINTENANCE_HISTORY,
} = await import('../../pages/api/tables/maintenance.js');
const {
  default: presetsHandler,
  MAX_OPEN_GAME_PRESETS,
  MAX_FLOOR_LAYOUT_TEMPLATES,
  deriveRecentGameConfigs,
} = await import('../../pages/api/floor/presets.js');
const {
  default: floorShiftHandler,
  computeDealerBreakdown,
  buildTrendComparison,
} = await import('../../pages/api/reports/floor-shift.js');
const {
  buildTableHistoryFilename,
  buildTableHistoryCsv,
  filterHistoryEvents,
} = await import('../../src/components/commander/tables/TableHistoryPanel.jsx');
const {
  buildExtendedFloorReportSections,
  formatTrendDelta,
} = await import('../../src/components/commander/reports/FloorShiftReport.jsx');
const {
  getOpenMaintenanceTables,
} = await import('../../src/components/commander/tables/TablesSecondaryDrawers.jsx');
const {
  MAINTENANCE_CATEGORY_OPTIONS,
  formatMaintenanceCategory,
} = await import('../../src/components/commander/tables/TableMaintenanceModal.jsx');

const ROOT = join(__dirname, '..', '..');
const readSrc = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const T_OPEN = '11111111-1111-4111-8111-111111111111';
const T_ACTIVE = '22222222-2222-4222-8222-222222222222';
const T_SEATED = '33333333-3333-4333-8333-333333333333';
const T_OTHER = '99999999-9999-4999-8999-999999999999';

const STAFF = {
  manager: staffRow('mgr-1', 12, 'manager', { display_name: 'Manager Pat' }),
  floor: staffRow('flr-1', 12, 'floor', { display_name: 'Floor Sam' }),
  dualrate: staffRow('dr-1', 12, 'dualrate', { display_name: 'Dual Dana' }),
  dealer: staffRow('dlr-1', 12, 'dealer', { display_name: 'Dealer Ray' }),
  otherMgr: staffRow('mgr-99', 99, 'manager', { display_name: 'Other Boss' }),
};

function installDeskPatchRpc(db, { forceConflict = false } = {}) {
  let seq = 1;
  db.rpcHandlers.fn_commander_desk_patch = (args) => {
    if (forceConflict) return { data: { ok: false, reason: 'desk_changed' }, error: null };
    const rows = (db.tables.commander_venue_settings = db.tables.commander_venue_settings || []);
    let row = rows.find((r) => String(r.venue_id) === String(args.p_venue_id));
    if (!row) {
      row = { venue_id: args.p_venue_id, desk_customization: {}, updated_at: '2026-12-10T00:00:00.000Z' };
      rows.push(row);
    }
    if (args.p_expected_updated_at && row.updated_at && row.updated_at !== args.p_expected_updated_at) {
      return { data: { ok: false, reason: 'desk_changed' }, error: null };
    }
    const path = Array.isArray(args.p_path) ? args.p_path : [args.p_path];
    const nextDesk = { ...(row.desk_customization || {}) };
    if (path.length === 1) {
      nextDesk[path[0]] = args.p_value;
    } else if (path.length === 2) {
      nextDesk[path[0]] = { ...(nextDesk[path[0]] || {}), [path[1]]: args.p_value };
    }
    row.desk_customization = nextDesk;
    row.updated_at = `2026-12-10T01:00:0${seq++}.000Z`;
    return { data: { ok: true, updated_at: row.updated_at }, error: null };
  };
}

function seedBase() {
  const db = harness.reset({
    commander_staff: Object.values(STAFF),
    poker_venues: [
      { id: 12, name: 'Test Poker Club', timezone: 'America/Chicago' },
      { id: 99, name: 'Rival Club', timezone: 'America/Chicago' },
    ],
    commander_venue_settings: [
      { venue_id: 12, desk_customization: {}, updated_at: '2026-12-10T00:00:00.000Z' },
      { venue_id: 99, desk_customization: {}, updated_at: '2026-12-10T00:00:00.000Z' },
    ],
    commander_tables: [
      {
        id: T_OPEN,
        venue_id: 12,
        table_number: 2,
        table_name: 'Main Pit 2',
        status: 'available',
        current_game_id: null,
        features: { rule_tags: ['Bomb Pot'] },
      },
      {
        id: T_ACTIVE,
        venue_id: 12,
        table_number: 4,
        table_name: 'Feature Table',
        status: 'in_use',
        current_game_id: 'g-live',
        features: {},
      },
      {
        id: T_SEATED,
        venue_id: 12,
        table_number: 5,
        table_name: 'Table 5',
        status: 'available',
        current_game_id: null,
        features: {},
      },
      {
        id: T_OTHER,
        venue_id: 99,
        table_number: 1,
        table_name: 'Rival 1',
        status: 'available',
        current_game_id: null,
        features: {},
      },
    ],
    commander_games: [
      { id: 'g-live', venue_id: 12, table_id: T_ACTIVE, game_type: 'nlh', stakes: '$2/$5', min_buyin: 200, max_buyin: 1000, max_players: 9, is_must_move: false, status: 'running', created_at: '2026-12-10T15:00:00.000Z', started_at: '2026-12-10T15:00:00.000Z' },
      { id: 'g-old-1', venue_id: 12, table_id: T_OPEN, game_type: 'plo', stakes: '$1/$2', min_buyin: 100, max_buyin: 500, max_players: 8, is_must_move: false, status: 'closed', created_at: '2026-12-10T14:00:00.000Z', started_at: '2026-12-10T14:00:00.000Z', closed_at: '2026-12-10T16:00:00.000Z' },
      { id: 'g-dup', venue_id: 12, table_id: T_OPEN, game_type: 'NLH', stakes: '2/5', min_buyin: 200, max_buyin: 800, max_players: 9, is_must_move: false, status: 'closed', created_at: '2026-12-10T13:00:00.000Z', started_at: '2026-12-10T13:00:00.000Z', closed_at: '2026-12-10T14:30:00.000Z' },
    ],
    commander_table_seats: [
      { venue_id: 12, table_number: 5, seat_number: 3, status: 'occupied', player_name: 'Alex' },
    ],
    commander_table_sessions: [],
    commander_audit_logs: [],
    commander_floor_calls: [],
    commander_dealer_rotations: [],
    commander_activity_log: [],
  });
  installDeskPatchRpc(db);
  return db;
}

beforeEach(seedBase);

describe('1. Table Maintenance & Equipment Log API (/api/tables/maintenance)', () => {
  it('opens a maintenance issue preserving existing features, logs audit, lists on GET, and resolves back to available with bounded history', async () => {
    expect(Object.keys(MAINTENANCE_CATEGORIES)).toEqual([
      'shuffler_jam', 'felt_damage', 'tablet_mount', 'power_usb', 'chip_tray', 'lighting', 'other',
    ]);

    // Pre-seed 10 history entries to verify max-10 bound on resolve
    harness.db.tables.commander_tables[0].features.maintenance_history = Array.from({ length: 10 }, (_, idx) => ({
      category: 'other',
      note: `Prior Issue ${idx + 1}`,
      resolved_at: `2026-12-01T10:0${idx}:00.000Z`,
    }));

    // Floor staff opens maintenance
    const openRes = await call(maintenanceHandler, {
      method: 'POST',
      headers: await staffHeader(STAFF.floor),
      body: { table_id: T_OPEN, category: 'shuffler_jam', note: 'Deckmate Door Jammed' },
    });
    expect(openRes.statusCode).toBe(200);
    expect(openRes.body.success).toBe(true);
    expect(openRes.body.data.table.status).toBe('maintenance');
    expect(openRes.body.data.table.features.rule_tags).toEqual(['Bomb Pot']);
    expect(openRes.body.data.issue).toMatchObject({
      category: 'shuffler_jam',
      category_label: 'Shuffler Jam',
      note: 'Deckmate Door Jammed',
      reported_by: STAFF.floor.id,
      reported_by_name: 'Floor Sam',
      resolved_at: null,
    });

    // Audit log recorded table_maintenance_opened
    expect(harness.db.tables.commander_audit_logs.some((a) => a.action === 'table_maintenance_opened' && a.target_id === T_OPEN)).toBe(true);

    // GET lists open issue and recent maintenance audit event
    const getRes = await call(maintenanceHandler, {
      method: 'GET',
      headers: await staffHeader(STAFF.dealer),
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.open_issues).toHaveLength(1);
    expect(getRes.body.data.open_issues[0].table_id).toBe(T_OPEN);
    expect(getRes.body.data.recent_events).toHaveLength(1);

    // Dualrate resolves issue
    const resolveRes = await call(maintenanceHandler, {
      method: 'PATCH',
      headers: await staffHeader(STAFF.dualrate),
      body: { table_id: T_OPEN, action: 'resolve', resolution_note: 'Swapped Shuffler Unit' },
    });
    expect(resolveRes.statusCode).toBe(200);
    expect(resolveRes.body.data.table.status).toBe('available');
    expect(resolveRes.body.data.table.features.maintenance_issue).toBeNull();
    expect(resolveRes.body.data.table.features.rule_tags).toEqual(['Bomb Pot']);
    expect(resolveRes.body.data.maintenance_history).toHaveLength(MAX_MAINTENANCE_HISTORY);
    expect(resolveRes.body.data.maintenance_history[0]).toMatchObject({
      category: 'shuffler_jam',
      resolution_note: 'Swapped Shuffler Unit',
      resolved_by: STAFF.dualrate.id,
    });
    expect(harness.db.tables.commander_audit_logs.some((a) => a.action === 'table_maintenance_resolved')).toBe(true);
  });

  it('refuses with 409 when table has an active game OR occupied seats, and enforces role + cross-venue guards', async () => {
    // Active game -> 409
    const activeRes = await call(maintenanceHandler, {
      method: 'POST',
      headers: await staffHeader(STAFF.manager),
      body: { table_id: T_ACTIVE, category: 'felt_damage', note: 'Tear' },
    });
    expect(activeRes.statusCode).toBe(409);

    // Occupied seat (even when status is available) -> 409
    const seatedRes = await call(maintenanceHandler, {
      method: 'POST',
      headers: await staffHeader(STAFF.manager),
      body: { table_id: T_SEATED, category: 'lighting', note: 'Bulb Out' },
    });
    expect(seatedRes.statusCode).toBe(409);

    // Dealer cannot write -> 403
    const dealerRes = await call(maintenanceHandler, {
      method: 'POST',
      headers: await staffHeader(STAFF.dealer),
      body: { table_id: T_OPEN, category: 'other', note: 'Nope' },
    });
    expect(dealerRes.statusCode).toBe(403);

    // Cross-venue table -> 403
    const crossRes = await call(maintenanceHandler, {
      method: 'POST',
      headers: await staffHeader(STAFF.manager),
      body: { table_id: T_OTHER, category: 'other', note: 'Cross' },
    });
    expect(crossRes.statusCode).toBe(403);

    // Invalid category -> 400
    const badCat = await call(maintenanceHandler, {
      method: 'POST',
      headers: await staffHeader(STAFF.manager),
      body: { table_id: T_OPEN, category: 'bad_cat', note: 'Invalid' },
    });
    expect(badCat.statusCode).toBe(400);
  });
});

describe('2. /commander/tables Bundle Split & TablesSecondaryDrawers', () => {
  it('lazily loads TablesSecondaryDrawers via next/dynamic({ ssr: false }) and removes eager ConfirmModal/TestDataFilter imports', () => {
    const tablesSrc = readSrc('pages/commander/tables.js');
    expect(tablesSrc).toMatch(/const TablesSecondaryDrawers = dynamic\(\(\) => import\('\.\.\/\.\.\/src\/components\/commander\/tables\/TablesSecondaryDrawers'\), \{ ssr: false \}\)/);
    expect(tablesSrc).not.toMatch(/^import .*ConfirmModal/m);
    expect(tablesSrc).not.toMatch(/^import .*TestDataFilter/m);
    expect(tablesSrc).not.toMatch(/^import .*TableMaintenanceModal/m);
    expect(tablesSrc).toContain('<TablesSecondaryDrawers');
    expect(tablesSrc).toContain('Maintenance Log');

    const drawersSrc = readSrc('src/components/commander/tables/TablesSecondaryDrawers.jsx');
    expect(drawersSrc).toContain("window.addEventListener('online'");
    expect(drawersSrc).toContain('Open Maintenance');
    expect(drawersSrc).toContain('TableMaintenanceModal');
    expect(drawersSrc).toContain('TableHistoryPanel');
  });

  it('getOpenMaintenanceTables identifies tables with maintenance status or unresolved maintenance_issue', () => {
    const hits = getOpenMaintenanceTables([
      { id: 'a', status: 'available', features: {} },
      { id: 'b', status: 'maintenance', features: {} },
      { id: 'c', status: 'available', features: { maintenance_issue: { category: 'chip_tray', resolved_at: null } } },
      { id: 'd', status: 'available', features: { maintenance_issue: { category: 'chip_tray', resolved_at: '2026-12-10T10:00:00Z' } } },
    ]);
    expect(hits.map((t) => t.id)).toEqual(['b', 'c']);
  });
});

describe('3. Floor & Open-Game Presets API (/api/floor/presets) & open-game.js', () => {
  it('saves, reads (with deduplicated recent games), updates, and deletes open_game_presets and floor_layout_templates via patchDeskKeyIfUnchanged', async () => {
    // POST open_game preset
    const createGamePreset = await call(presetsHandler, {
      method: 'POST',
      headers: await staffHeader(STAFF.floor),
      body: {
        kind: 'open_game',
        name: 'Friday $2/$5 Deep',
        game_type: 'nlh',
        stakes: '$2/$5',
        min_buyin: 300,
        max_buyin: 1500,
        max_players: 9,
        is_must_move: true,
      },
    });
    expect(createGamePreset.statusCode).toBe(201);
    const presetId = createGamePreset.body.data.item.id;
    expect(createGamePreset.body.data.item).toMatchObject({
      name: 'Friday $2/$5 Deep',
      game_type: 'NLH',
      stakes: '$2/$5',
      min_buyin: 300,
      max_buyin: 1500,
      max_players: 9,
      is_must_move: true,
    });

    // POST floor_layout template
    const createTpl = await call(presetsHandler, {
      method: 'POST',
      headers: await staffHeader(STAFF.manager),
      body: {
        kind: 'floor_layout',
        name: 'Weekend Cash Layout',
        description: 'Standard 12-Table Setup',
        positions: [
          { table_id: T_OPEN, table_number: 2, position_x: 120.4, position_y: 240.6, rotation: 90 },
        ],
      },
    });
    expect(createTpl.statusCode).toBe(201);
    const tplId = createTpl.body.data.item.id;
    expect(createTpl.body.data.item.positions[0]).toEqual({
      table_id: T_OPEN,
      table_number: 2,
      position_x: 120,
      position_y: 241,
      rotation: 90,
    });

    // GET all returns both lists + deduplicated recent games (NLH 2/5 deduped with NLH $2/$5)
    const getRes = await call(presetsHandler, {
      method: 'GET',
      query: { kind: 'all' },
      headers: await staffHeader(STAFF.dealer),
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.open_game_presets).toHaveLength(1);
    expect(getRes.body.data.floor_layout_templates).toHaveLength(1);
    expect(getRes.body.data.recent_games.map((g) => `${g.game_type}:${g.stakes}`)).toEqual([
      'NLH:$2/$5',
      'PLO:$1/$2',
    ]);

    // DELETE open_game preset
    const delRes = await call(presetsHandler, {
      method: 'DELETE',
      query: { kind: 'open_game', id: presetId },
      headers: await staffHeader(STAFF.floor),
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.body.data.open_game_presets).toHaveLength(0);

    // DELETE floor_layout template
    const delTpl = await call(presetsHandler, {
      method: 'DELETE',
      query: { kind: 'floor_layout', id: tplId },
      headers: await staffHeader(STAFF.manager),
    });
    expect(delTpl.statusCode).toBe(200);
    expect(delTpl.body.data.floor_layout_templates).toHaveLength(0);
  });

  it('enforces caps (20 open_game, 12 floor_layout), rejects invalid coordinates, returns 409 on desk conflict, and blocks unauthorized writes', async () => {
    expect(MAX_OPEN_GAME_PRESETS).toBe(20);
    expect(MAX_FLOOR_LAYOUT_TEMPLATES).toBe(12);

    // Invalid coordinates -> 400
    const badCoords = await call(presetsHandler, {
      method: 'POST',
      headers: await staffHeader(STAFF.manager),
      body: {
        kind: 'floor_layout',
        name: 'Bad Coords',
        positions: [{ table_id: T_OPEN, position_x: -50, position_y: 100 }],
      },
    });
    expect(badCoords.statusCode).toBe(400);

    // Dealer cannot write -> 403
    const dealerWrite = await call(presetsHandler, {
      method: 'POST',
      headers: await staffHeader(STAFF.dealer),
      body: { kind: 'open_game', name: 'Test', game_type: 'NLH', stakes: '$1/$2' },
    });
    expect(dealerWrite.statusCode).toBe(403);

    // Conflict from concurrent desk patch -> 409
    installDeskPatchRpc(harness.db, { forceConflict: true });
    const conflictRes = await call(presetsHandler, {
      method: 'POST',
      headers: await staffHeader(STAFF.manager),
      body: { kind: 'open_game', name: 'Race', game_type: 'NLH', stakes: '$1/$2' },
    });
    expect(conflictRes.statusCode).toBe(409);

    // deriveRecentGameConfigs caps at 6 unique configs
    const manyGames = Array.from({ length: 10 }, (_, i) => ({
      game_type: 'NLH',
      stakes: `$${i + 1}/$${i + 2}`,
      max_players: 9,
      created_at: `2026-12-10T1${i}:00:00Z`,
    }));
    expect(deriveRecentGameConfigs(manyGames)).toHaveLength(6);

    // Open Game page keeps fail-closed LoadError and wires Quick-Open Presets + Save As Preset
    const openGameSrc = readSrc('pages/commander/open-game.js');
    expect(openGameSrc).toContain('/api/commander/floor/presets?kind=open_game');
    expect(openGameSrc).toContain('Quick-Open Presets');
    expect(openGameSrc).toContain('Save As Preset');
    expect(openGameSrc).toContain('<LoadError message={loadError}');
  });
});

describe('4. Floor Map Touch/Undo/Redo/Templates & Pit Boss Wallboard', () => {
  it('wires 30-step undo/redo, native pinch-to-zoom & two-finger pan, layout templates, realtime sync, maintenance badge, and wallboard link on Floor Map', () => {
    const floorSrc = readSrc('pages/commander/floor.js');
    expect(floorSrc).toContain('export const MAX_UNDO_STEPS = 30;');
    expect(floorSrc).toContain('export const MIN_FLOOR_ZOOM = 0.1;');
    expect(floorSrc).toContain('export const MAX_FLOOR_ZOOM = 1.5;');
    expect(floorSrc).toContain('export function clampPinchZoom(');
    expect(floorSrc).toContain('onTouchStart={handleCanvasTouchStart}');
    expect(floorSrc).toContain('onTouchMove={handleCanvasTouchMove}');
    expect(floorSrc).toContain('onTouchEnd={handleCanvasTouchEnd}');
    expect(floorSrc).toContain('handleUndo');
    expect(floorSrc).toContain('handleRedo');
    expect(floorSrc).toContain("k === 'z' && !e.shiftKey");
    expect(floorSrc).toContain('/api/commander/floor/presets?kind=floor_layout');
    expect(floorSrc).toContain('Save Current Layout As Template');
    expect(floorSrc).toContain('/commander/displays/floor-wallboard');
    expect(floorSrc).toContain('data-maintenance-badge=""');
    expect(floorSrc).toContain("entities: ['tables', 'games', 'floor_calls', 'dealers', 'waitlist']");
    expect(MAINTENANCE_CATEGORY_OPTIONS).toHaveLength(7);
    expect(formatMaintenanceCategory('power_usb')).toBe('Power / USB');
  });

  it('wires Pit Boss Floor Wallboard with zero-chrome display pattern, live attention/tables/rotation/waitlist feeds, realtime sync, auto-cycle, and fullscreen', () => {
    const wbSrc = readSrc('pages/commander/displays/floor-wallboard.js');
    expect(wbSrc).toContain('export function buildWallboardModel(');
    expect(wbSrc).toContain('/api/commander/floor/attention?handoff=1&venue_id=');
    expect(wbSrc).toContain('/api/commander/tables?venue_id=');
    expect(wbSrc).toContain('/api/commander/dealers/rotation?venue_id=');
    expect(wbSrc).toContain('/api/commander/waitlist?venue_id=');
    expect(wbSrc).toContain('useCommanderSync(venueId');
    expect(wbSrc).toContain('if (!isPreview) return content;');
    expect(wbSrc).toContain('PIT BOSS COMMAND WALLBOARD');
    expect(wbSrc).toContain('Back To Floor Map');
    expect(wbSrc).toContain('PUSH DUE');
    expect(wbSrc).toContain('Waitlist Depth By Stakes');
    expect(wbSrc).toContain('Auto-Cycle');
    expect(wbSrc).toContain('toggleFullscreen');
    expect(wbSrc).not.toMatch(/<button[\s>]/);
  });
});

describe('5. Table History Dispute CSV & Print Export (TableHistoryPanel)', () => {
  it('generates RFC-4180 CSV neutralizing spreadsheet formula injection and builds clean dispute filenames', () => {
    expect(buildTableHistoryFilename(4, '2026-12-10', '2026-12-10')).toBe('table-4-history-2026-12-10.csv');
    expect(buildTableHistoryFilename(4, '2026-12-08', '2026-12-10')).toBe('table-4-history-2026-12-08-to-2026-12-10.csv');

    const events = [
      { at: '2026-12-10T14:20:00.000Z', kind: 'call_created', title: '=HYPERLINK("http://evil")', detail: '+cmd, "quoted"', actor: '@admin' },
      { at: '2026-12-10T14:30:00.000Z', kind: 'table_maintenance_opened', title: '-1+1 Shuffler Jam', detail: 'Deckmate', actor: 'Floor Sam' },
    ];
    expect(filterHistoryEvents(events, 'Maintenance')).toHaveLength(1);
    const csv = buildTableHistoryCsv(events, { timeZone: 'America/Chicago', multiDay: false });
    expect(csv).toContain('"\'=HYPERLINK(""http://evil"")"');
    expect(csv).toContain('"\'+cmd, ""quoted"""');
    expect(csv).toContain('"\'@admin"');
    expect(csv).toContain('"\'-1+1 Shuffler Jam"');
  });
});

describe('6. Floor Shift Report: Per-Dealer Breakdown & 4-Weekday Trends', () => {
  it('computes accurate per-dealer breakdown and compares selected shift against trailing 4 same-weekday shifts without inventing missing baselines', async () => {
    // Seed current Thursday 2026-12-10 and two prior Thursdays (2026-12-03, 2026-11-26)
    const cur = (hhmm) => `2026-12-10T${hhmm}:00.000Z`;
    const wk1 = (hhmm) => `2026-12-03T${hhmm}:00.000Z`;
    const wk2 = (hhmm) => `2026-11-26T${hhmm}:00.000Z`;

    harness.db.tables.commander_floor_calls = [
      { id: 'c-now', venue_id: 12, table_number: 4, reason: 'chip_fill', status: 'resolved', created_at: cur('14:00'), responded_at: cur('14:01'), resolved_at: cur('14:05') }, // 60s claim, 300s resolve
      { id: 'c-w1', venue_id: 12, table_number: 4, reason: 'chip_fill', status: 'resolved', created_at: wk1('14:00'), responded_at: wk1('14:02'), resolved_at: wk1('14:08') }, // 120s claim, 480s resolve
      { id: 'c-w2', venue_id: 12, table_number: 4, reason: 'dispute', status: 'resolved', created_at: wk2('14:00'), responded_at: wk2('14:03'), resolved_at: wk2('14:10') },   // 180s claim, 600s resolve
    ];
    harness.db.tables.commander_dealer_rotations = [
      { id: 'r1', venue_id: 12, dealer_id: 'd-gil', dealer_name: 'Gil', table_id: T_ACTIVE, table_number: 4, started_at: cur('14:00'), ended_at: cur('14:30'), break_after: true },
      { id: 'r2', venue_id: 12, dealer_id: 'd-hal', dealer_name: 'Hal', table_id: T_ACTIVE, table_number: 4, started_at: cur('14:30'), ended_at: cur('15:15'), break_after: false },
      { id: 'r3', venue_id: 12, dealer_id: 'd-gil', dealer_name: 'Gil', table_id: T_ACTIVE, table_number: 4, started_at: cur('15:15'), ended_at: cur('15:45'), break_after: false }, // 45m gap -> late push!
      // Prior week 1: 1 on-time push (100%)
      { id: 'rw1-a', venue_id: 12, dealer_id: 'd-gil', dealer_name: 'Gil', table_id: T_ACTIVE, table_number: 4, started_at: wk1('14:00'), ended_at: wk1('14:30') },
      { id: 'rw1-b', venue_id: 12, dealer_id: 'd-hal', dealer_name: 'Hal', table_id: T_ACTIVE, table_number: 4, started_at: wk1('14:30'), ended_at: wk1('15:00') },
    ];
    harness.db.tables.commander_table_sessions = [
      { id: 's-now-1', venue_id: 12, table_number: 4, started_at: cur('14:00'), ended_at: cur('15:00') },
      { id: 's-now-2', venue_id: 12, table_number: 4, started_at: cur('14:00'), ended_at: cur('15:00') },
      { id: 's-w1-1', venue_id: 12, table_number: 4, started_at: wk1('14:00'), ended_at: wk1('15:00') },
    ];
    harness.db.tables.commander_games = [
      { id: 'g-now', venue_id: 12, table_id: T_ACTIVE, created_at: cur('14:00'), started_at: cur('14:00'), closed_at: cur('16:00') },
      { id: 'g-w1', venue_id: 12, table_id: T_ACTIVE, created_at: wk1('14:00'), started_at: wk1('14:00'), closed_at: wk1('16:00') },
    ];

    const res = await call(floorShiftHandler, {
      method: 'GET',
      query: { venue_id: '12', date: '2026-12-10' },
      headers: await staffHeader(STAFF.manager),
    });
    expect(res.statusCode).toBe(200);
    const d = res.body.data;

    // Dealer breakdown
    expect(d.dealer_breakdown).toHaveLength(2);
    const gil = d.dealer_breakdown.find((x) => x.dealer_name === 'Gil');
    const hal = d.dealer_breakdown.find((x) => x.dealer_name === 'Hal');
    expect(gil).toMatchObject({
      dealer_id: 'd-gil',
      downs_dealt: 2,
      total_minutes: 60,
      avg_down_minutes: 30,
      late_pushes: 1,
      break_count: 1,
    });
    expect(hal).toMatchObject({
      dealer_id: 'd-hal',
      downs_dealt: 1,
      total_minutes: 45,
      avg_down_minutes: 45,
      late_pushes: 0,
      break_count: 0,
    });

    // Trend comparison (2 prior Thursdays have call data, 0 prior Thursdays have must-move data)
    expect(d.trend_comparison.weekday).toBe('Thursday');
    expect(d.trend_comparison.comparison_label).toBe('4-Thursday Average');
    expect(d.trend_comparison.prior_dates).toEqual(['2026-12-03', '2026-11-26', '2026-11-19', '2026-11-12']);
    expect(d.trend_comparison.prior_shifts_with_data).toBe(2);
    expect(d.trend_comparison.metrics.call_claim_avg_sec).toMatchObject({
      current: 60,
      baseline_avg: 150, // mean(120, 180)
      delta: -90,
      sample_shifts: 2,
    });
    expect(d.trend_comparison.metrics.call_resolve_avg_sec).toMatchObject({
      current: 300,
      baseline_avg: 540, // mean(480, 600)
      delta: -240,
      sample_shifts: 2,
    });
    expect(d.trend_comparison.metrics.on_time_push_pct).toMatchObject({
      current: 50,
      baseline_avg: 100,
      delta: -50,
      sample_shifts: 1,
    });
    // Zero prior must-move fills -> MUST stay null, never invented!
    expect(d.trend_comparison.metrics.must_move_avg_sec).toEqual({
      current: null,
      baseline_avg: null,
      delta: null,
      sample_shifts: 0,
    });
    expect(d.trend_comparison.metrics.peak_occupied_seats).toMatchObject({
      current: 2,
      baseline_avg: 1,
      delta: 1,
      sample_shifts: 1,
    });

    // CSV/Print sections include Per-Dealer Breakdown and Shift-Over-Shift Trends
    const sections = buildExtendedFloorReportSections(d);
    expect(sections.some((s) => s.title === 'Per-Dealer Breakdown' && s.rows.length === 2)).toBe(true);
    expect(sections.some((s) => s.title.startsWith('Shift-Over-Shift Trends'))).toBe(true);
    expect(formatTrendDelta(null, 'sec')).toBe('No Prior Data');
    expect(formatTrendDelta(-90, 'sec')).toBe('-1m 30s');
  });

  it('pure helpers return null baselines honestly when prior shifts have zero data', () => {
    const emptyTrend = buildTrendComparison({
      weekday: 'Friday',
      currentMetrics: { call_claim_avg_sec: 45, call_resolve_avg_sec: null, on_time_push_pct: 100, must_move_avg_sec: null, peak_occupied_seats: 12 },
      priorShiftMetrics: [],
      priorDates: ['2026-12-04', '2026-11-27', '2026-11-20', '2026-11-13'],
    });
    expect(emptyTrend.prior_shifts_with_data).toBe(0);
    expect(emptyTrend.metrics.call_claim_avg_sec).toEqual({ current: 45, baseline_avg: null, delta: null, sample_shifts: 0 });
    expect(computeDealerBreakdown({ rotations: [], start: '2026-12-10T06:00:00Z', end: '2026-12-11T06:00:00Z' })).toEqual([]);
  });
});
