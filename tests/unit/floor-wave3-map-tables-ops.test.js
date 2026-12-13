/**
 * Club Commander Tables & Floor Wave 3 - Lane 4 Verification Suite
 *
 * Covers all 6 Lane 4 deliverables with real API handlers, real HMAC-signed
 * staff sessions, pure math/helper proofs, XSS/CSV injection checks, and
 * UI/bundle-budget source contracts:
 *  1. Floor Map Annotations API (landmarks & pit zones) + Multi-Select Align/Distribute
 *  2. Seat-to-Waitlist Bridge + Cash Table Balance Recommendations
 *  3. One-Tap Open Game From Waitlist + Auto-Notify Switch
 *  4. Emergency Offline / Paper-Backup Pit Sheet Snapshot & XSS-Safe Print HTML
 *  5. Unified Room-Wide Floor Audit Trail API + Formula-Safe RFC 4180 CSV Export
 *  6. Shared Floor Quick Jump Bar (Cmd+K / Ctrl+K) + Write Recovery Wiring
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
  default: presetsHandler,
  MAX_FLOOR_LANDMARKS,
  MAX_FLOOR_ZONES,
  ALLOWED_LANDMARK_KINDS,
  normalizeFloorMapAnnotations,
} = await import('../../pages/api/floor/presets.js');

const {
  default: floorAuditHandler,
  FLOOR_AUDIT_ACTION_TYPES,
  MAX_FLOOR_AUDIT_LIMIT,
  classifyFloorAuditAction,
  buildFloorAuditCsv,
} = await import('../../pages/api/floor/audit.js');

const {
  pitSheetStorageKey,
  buildPitSheetSnapshot,
  savePitSheetSnapshot,
  loadPitSheetSnapshot,
  buildPrintablePitSheetHtml,
} = await import('../../src/lib/commander/pitSheetSnapshot.js');

const {
  computeMultiSelectAlignment,
  filterTablesByZone,
} = await import('../../src/components/commander/floor/FloorMapEditPanels.jsx');

const {
  computeCashImbalanceRecommendations,
} = await import('../../src/components/commander/tables/SeatWaitlistBridgeModal.jsx');

const {
  isEditableTarget,
  parseTableJumpNumber,
  buildQuickJumpActions,
} = await import('../../src/components/commander/floor/FloorQuickJumpBar.jsx');

const ROOT = join(__dirname, '..', '..');
const readSrc = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const STAFF_MGR_ID = '11111111-1111-4111-8111-111111111111';
const STAFF_FLR_ID = '22222222-2222-4222-8222-222222222222';
const STAFF_DR_ID = '33333333-3333-4333-8333-333333333333';
const STAFF_BRUSH_ID = '44444444-4444-4444-8444-444444444444';
const STAFF_DLR_ID = '55555555-5555-4555-8555-555555555555';
const STAFF_OTHER_ID = '99999999-9999-4999-8999-999999999999';

const STAFF = {
  manager: staffRow(STAFF_MGR_ID, 12, 'manager', { display_name: 'Manager Pat' }),
  floor: staffRow(STAFF_FLR_ID, 12, 'floor', { display_name: 'Floor Sam' }),
  dualrate: staffRow(STAFF_DR_ID, 12, 'dualrate', { display_name: 'Dual Dana' }),
  brush: staffRow(STAFF_BRUSH_ID, 12, 'brush', { display_name: 'Brush Ben' }),
  dealer: staffRow(STAFF_DLR_ID, 12, 'dealer', { display_name: 'Dealer Ray' }),
  otherMgr: staffRow(STAFF_OTHER_ID, 99, 'manager', { display_name: 'Rival Boss' }),
};

function installDeskPatchRpc(db, { forceConflict = false } = {}) {
  let seq = 1;
  db.rpcHandlers.fn_commander_desk_patch = (args) => {
    if (forceConflict) return { data: { ok: false, reason: 'desk_changed' }, error: null };
    const rows = (db.tables.commander_venue_settings = db.tables.commander_venue_settings || []);
    let row = rows.find((r) => String(r.venue_id) === String(args.p_venue_id));
    if (!row) {
      row = { venue_id: args.p_venue_id, desk_customization: {}, updated_at: '2026-12-12T00:00:00.000Z' };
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
    row.updated_at = `2026-12-12T01:00:0${seq++}.000Z`;
    return { data: { ok: true, updated_at: row.updated_at }, error: null };
  };
}

function seedBase() {
  const nowIso = new Date().toISOString();
  const db = harness.reset({
    commander_staff: Object.values(STAFF),
    poker_venues: [
      { id: 12, name: 'Test Poker Club', timezone: 'America/Chicago' },
      { id: 99, name: 'Rival Club', timezone: 'America/Chicago' },
    ],
    commander_venue_settings: [
      { venue_id: 12, desk_customization: {}, updated_at: '2026-12-12T00:00:00.000Z' },
      { venue_id: 99, desk_customization: {}, updated_at: '2026-12-12T00:00:00.000Z' },
    ],
    commander_games: [],
    commander_audit_logs: [
      {
        id: 'aud-1',
        venue_id: 12,
        action: 'dealer_swap',
        action_category: 'dealer',
        actor_name: 'Floor Sam',
        actor_type: 'staff',
        staff_id: STAFF_FLR_ID,
        target_type: 'commander_tables',
        target_id: 'table-4',
        target_name: 'Table 4 Dealer Swap',
        status: 'success',
        metadata: { table_number: 4, reason: '=HYPERLINK("http://evil")' },
        created_at: nowIso,
      },
      {
        id: 'aud-2',
        venue_id: 12,
        action: 'table_maintenance_opened',
        action_category: 'table',
        actor_name: 'Manager Pat',
        actor_type: 'staff',
        staff_id: STAFF_MGR_ID,
        target_type: 'commander_tables',
        target_id: 'table-7',
        target_name: '+cmd Shuffler Jam',
        status: 'success',
        metadata: { table_number: 7, note: '-1+1 Deckmate Door' },
        created_at: nowIso,
      },
      {
        id: 'aud-other',
        venue_id: 99,
        action: 'dealer_swap',
        action_category: 'dealer',
        actor_name: 'Rival Boss',
        actor_type: 'staff',
        staff_id: STAFF_OTHER_ID,
        target_name: 'Rival Table 1',
        status: 'success',
        metadata: { table_number: 1 },
        created_at: nowIso,
      },
    ],
    commander_activity_log: [
      {
        id: 'act-1',
        venue_id: 12,
        event_type: 'must_move_transfer',
        message: 'Transferred Player To Table 4',
        detail: '@admin Must-Move Seat 2',
        actor_id: STAFF_DR_ID,
        actor_name: 'Dual Dana',
        table_number: 4,
        metadata: { from_table: 8, to_table: 4, seat_number: 2 },
        created_at: nowIso,
      },
    ],
  });
  installDeskPatchRpc(db);
  return db;
}

beforeEach(seedBase);

describe('1. Floor Map Annotations API (/api/floor/presets) & Alignment/Zones Engine', () => {
  it('saves and retrieves sanitized landmarks and pit zones via PATCH/GET and enforces bounds & permissions', async () => {
    expect(MAX_FLOOR_LANDMARKS).toBe(24);
    expect(MAX_FLOOR_ZONES).toBe(12);
    expect(ALLOWED_LANDMARK_KINDS).toEqual(['cage', 'brush', 'entrance', 'stage', 'bar', 'restrooms']);

    const patchRes = await call(presetsHandler, {
      method: 'PATCH',
      headers: await staffHeader(STAFF.floor),
      body: {
        kind: 'map_annotations',
        landmarks: [
          { id: 'lm-1', kind: 'cage', label: 'Main <script>Cage</script>', x: 100.4, y: 220.6 },
          { id: 'lm-2', kind: 'brush', label: 'Brush Desk', x: 340, y: 40 },
        ],
        zones: [
          { id: 'z-1', name: 'High Limit', color: '#0C55C0', table_numbers: [8, 4, 8, 2] },
          { id: 'z-2', name: 'Main Pit', color: '#FF00FF', table_numbers: [1, 3, 5] },
        ],
      },
    });

    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.body.success).toBe(true);
    const ann = patchRes.body.data.floor_map_annotations;
    expect(ann.landmarks).toHaveLength(2);
    expect(ann.landmarks[0]).toMatchObject({ id: 'lm-1', kind: 'cage', x: 100, y: 221 });
    expect(ann.landmarks[0].label).not.toContain('<');
    expect(ann.zones).toHaveLength(2);
    expect(ann.zones[0].table_numbers).toEqual([2, 4, 8]);
    // Disallowed non-SmarterDesign color normalized to Royal Blue #1054AE
    expect(ann.zones[1].color).toBe('#1054AE');

    // GET kind=map_annotations & kind=all both return floor_map_annotations
    const getAnn = await call(presetsHandler, {
      method: 'GET',
      query: { kind: 'map_annotations' },
      headers: await staffHeader(STAFF.dealer),
    });
    expect(getAnn.statusCode).toBe(200);
    expect(getAnn.body.data.floor_map_annotations.landmarks).toHaveLength(2);
    expect(getAnn.body.data.floor_map_annotations.zones).toHaveLength(2);
    expect(getAnn.body.data.limits.max_floor_landmarks).toBe(24);
    expect(getAnn.body.data.limits.max_floor_zones).toBe(12);

    // Rejects invalid landmark kind, NaN/negative coordinates, >24 landmarks, >12 zones
    const badKind = await call(presetsHandler, {
      method: 'PATCH',
      headers: await staffHeader(STAFF.manager),
      body: { kind: 'map_annotations', landmarks: [{ kind: 'pool', label: 'Pool', x: 10, y: 10 }] },
    });
    expect(badKind.statusCode).toBe(400);

    const badCoord = await call(presetsHandler, {
      method: 'PATCH',
      headers: await staffHeader(STAFF.manager),
      body: { kind: 'map_annotations', landmarks: [{ kind: 'bar', label: 'Bar', x: -10, y: 50 }] },
    });
    expect(badCoord.statusCode).toBe(400);

    const tooManyLandmarks = await call(presetsHandler, {
      method: 'PATCH',
      headers: await staffHeader(STAFF.manager),
      body: {
        kind: 'map_annotations',
        landmarks: Array.from({ length: 25 }, (_, i) => ({ kind: 'cage', label: `L${i}`, x: i * 10, y: 20 })),
      },
    });
    expect(tooManyLandmarks.statusCode).toBe(400);

    const tooManyZones = await call(presetsHandler, {
      method: 'PATCH',
      headers: await staffHeader(STAFF.manager),
      body: {
        kind: 'map_annotations',
        zones: Array.from({ length: 13 }, (_, i) => ({ name: `Zone ${i}`, table_numbers: [i + 1] })),
      },
    });
    expect(tooManyZones.statusCode).toBe(400);

    // Granular floor permission override blocks floor role when edit_floor_layout is revoked
    harness.db.tables.commander_venue_settings[0].desk_customization.floor_role_permissions = {
      floor: { edit_floor_layout: false },
    };
    const revokedFloor = await call(presetsHandler, {
      method: 'PATCH',
      headers: await staffHeader(STAFF.floor),
      body: { kind: 'map_annotations', landmarks: [] },
    });
    expect(revokedFloor.statusCode).toBe(403);

    // Manager is never locked out
    const mgrOk = await call(presetsHandler, {
      method: 'PATCH',
      headers: await staffHeader(STAFF.manager),
      body: { kind: 'map_annotations', landmarks: [] },
    });
    expect(mgrOk.statusCode).toBe(200);

    // Conflict from concurrent desk patch -> 409
    installDeskPatchRpc(harness.db, { forceConflict: true });
    const conflictRes = await call(presetsHandler, {
      method: 'PATCH',
      headers: await staffHeader(STAFF.manager),
      body: { kind: 'map_annotations', zones: [] },
    });
    expect(conflictRes.statusCode).toBe(409);

    expect(normalizeFloorMapAnnotations(null)).toEqual({ landmarks: [], zones: [] });
  });

  it('computes all 6 multi-select align & distribute operations accurately and filters tables by pit zone', () => {
    const positions = {
      t1: { x: 100, y: 60 },
      t2: { x: 250, y: 140 },
      t3: { x: 500, y: 220 },
    };
    const ids = ['t1', 't2', 't3'];

    const left = computeMultiSelectAlignment('align_left', ids, positions);
    expect(left.nextPositions.t1.x).toBe(100);
    expect(left.nextPositions.t2.x).toBe(100);
    expect(left.nextPositions.t3.x).toBe(100);
    expect(left.changedIds).toEqual(['t2', 't3']);

    const top = computeMultiSelectAlignment('align_top', ids, positions);
    expect(top.nextPositions.t1.y).toBe(60);
    expect(top.nextPositions.t2.y).toBe(60);
    expect(top.nextPositions.t3.y).toBe(60);

    const row = computeMultiSelectAlignment('align_row', ids, positions, { snapToGrid: true, gridPx: 20 });
    expect(row.nextPositions.t1.y).toBe(140);
    expect(row.nextPositions.t2.y).toBe(140);
    expect(row.nextPositions.t3.y).toBe(140);

    const col = computeMultiSelectAlignment('align_column', ids, positions, { snapToGrid: true, gridPx: 20 });
    expect(col.nextPositions.t1.x).toBe(280);
    expect(col.nextPositions.t2.x).toBe(280);
    expect(col.nextPositions.t3.x).toBe(280);

    const distH = computeMultiSelectAlignment('distribute_horizontal', ids, positions);
    expect(distH.nextPositions.t1.x).toBe(100);
    expect(distH.nextPositions.t2.x).toBe(300);
    expect(distH.nextPositions.t3.x).toBe(500);

    const distV = computeMultiSelectAlignment('distribute_vertical', ids, positions);
    expect(distV.nextPositions.t1.y).toBe(60);
    expect(distV.nextPositions.t2.y).toBe(140);
    expect(distV.nextPositions.t3.y).toBe(220);

    // Fewer than 2 tables -> no-op
    expect(computeMultiSelectAlignment('align_left', ['t1'], positions).changedIds).toEqual([]);

    // Pit zone filtering
    const tables = [
      { id: 'a', table_number: 1 },
      { id: 'b', table_number: 2 },
      { id: 'c', table_number: 3 },
    ];
    const zones = [{ id: 'z-hl', name: 'High Limit', table_numbers: [2, 3] }];
    expect(filterTablesByZone(tables, zones, 'all')).toHaveLength(3);
    expect(filterTablesByZone(tables, zones, 'z-hl').map((t) => t.table_number)).toEqual([2, 3]);
    expect(filterTablesByZone(tables, zones, 'unassigned').map((t) => t.table_number)).toEqual([1]);
  });
});

describe('2. Seat-to-Waitlist Bridge & Cash Table Balance', () => {
  it('detects same-stakes non-must-move cash imbalance (>= 2) and ignores must-move feeders and tournament tables', () => {
    const tables = [
      { id: 't1', table_number: 1, max_seats: 9, mode: 'cash' },
      { id: 't2', table_number: 2, max_seats: 9, mode: 'cash' },
      { id: 't3', table_number: 3, max_seats: 9, mode: 'cash' },
      { id: 't4', table_number: 4, max_seats: 9, mode: 'tournament' },
    ];
    const games = [
      { id: 'g1', table_id: 't1', game_type: 'nlh', stakes: '$1/$3', status: 'running', is_must_move: false, max_players: 9, current_players: 8 },
      { id: 'g2', table_id: 't2', game_type: 'nlh', stakes: '$1/$3', status: 'running', is_must_move: false, max_players: 9, current_players: 5 },
      { id: 'g3', table_id: 't3', game_type: 'nlh', stakes: '$1/$3', status: 'running', is_must_move: true, max_players: 9, current_players: 2 },
      { id: 'g4', table_id: 't4', game_type: 'nlh', stakes: '$1/$3', status: 'running', is_must_move: false, max_players: 9, current_players: 1 },
    ];
    const sessions = {
      1: Array.from({ length: 8 }, (_, i) => ({ seat_number: i + 1, player_name: `P${i + 1}` })),
      2: Array.from({ length: 5 }, (_, i) => ({ seat_number: i + 1, player_name: `Q${i + 1}` })),
    };

    const recs = computeCashImbalanceRecommendations({ tables, games, sessions });
    expect(recs).toHaveLength(1);
    expect(recs[0]).toMatchObject({
      type: 'cash_balance',
      from_table: 1,
      to_table: 2,
      to_seat: 6,
      donor_count: 8,
      receiver_count: 5,
      spread: 3,
    });

    // Balanced tables (spread = 1) return no recommendations
    const balanced = computeCashImbalanceRecommendations({
      tables: tables.slice(0, 2),
      games: [
        { id: 'g1', table_id: 't1', game_type: 'nlh', stakes: '$1/$3', status: 'running', is_must_move: false, max_players: 9, current_players: 7 },
        { id: 'g2', table_id: 't2', game_type: 'nlh', stakes: '$1/$3', status: 'running', is_must_move: false, max_players: 9, current_players: 6 },
      ],
      sessions: {},
    });
    expect(balanced).toEqual([]);
  });
});

describe('3. Offline Pit Sheet Snapshot & XSS-Safe Print HTML', () => {
  it('saves/loads bounded venue-scoped snapshot offline and escapes all XSS payloads in printable HTML', () => {
    const store = new Map();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k),
      },
    });

    expect(pitSheetStorageKey(12)).toBe('commander_pit_sheet_v1_12');

    const snapshot = buildPitSheetSnapshot({
      venueId: 12,
      venueName: 'Club <script>alert("xss")</script> Room',
      tables: [
        { id: 't1', table_number: 1, table_name: 'Feature <b>1</b>', status: 'in_use', max_seats: 9 },
      ],
      games: [
        { id: 'g1', table_id: 't1', game_type: 'nlh', stakes: '$2/$5', status: 'running', is_must_move: false, current_players: 1, max_players: 9 },
      ],
      sessions: {
        1: [{ seat_number: 3, player_name: '<img src=x onerror=alert(1)>', status: 'active' }],
      },
      dealerMap: { 1: 'Dealer "Ace"' },
      floorCalls: [{ table_number: 1, reason: 'chip_fill', priority: 'normal', status: 'pending', description: '<svg onload=alert(1)>' }],
      mustMoveChains: [{ from_table: 4, to_table: 1, game_label: 'NLH $2/$5', next_player: 'Sam' }],
      waitlist: [{ position: 1, player_name: 'Wait <script>1</script>', game_type: 'NLH', stakes: '$2/$5', status: 'waiting' }],
      capturedAt: '2026-12-12T15:00:00.000Z',
    });

    const saved = savePitSheetSnapshot(12, snapshot);
    expect(saved.ok).toBe(true);
    expect(saved.key).toBe('commander_pit_sheet_v1_12');

    const loaded = loadPitSheetSnapshot(12);
    expect(loaded).not.toBeNull();
    expect(loaded.tables).toHaveLength(1);
    expect(loaded.capturedAt).toBe('2026-12-12T15:00:00.000Z');

    const html = buildPrintablePitSheetHtml(loaded, { venueName: 'Club <script>alert("xss")</script> Room', offline: true });
    expect(html).toContain('Emergency Floor Pit Sheet');
    expect(html).toContain('Offline Cached Snapshot');
    expect(html).toContain('Table 4');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<svg onload');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');

    vi.unstubAllGlobals();
  });
});

describe('4. Unified Room-Wide Floor Audit Trail API (/api/floor/audit) + CSV Export', () => {
  it('merges audit & activity logs, applies staff/table/action filters, enforces roles, and neutralizes CSV formula injection', async () => {
    expect(MAX_FLOOR_AUDIT_LIMIT).toBe(200);
    expect(FLOOR_AUDIT_ACTION_TYPES).toContain('dealer_swap');
    expect(FLOOR_AUDIT_ACTION_TYPES).toContain('table_maintenance');
    expect(classifyFloorAuditAction('dealer_undo_push')).toBe('dealer_undo_push');
    expect(classifyFloorAuditAction('tablet_revoked')).toBe('tablet_revoked');

    // Dealer & Brush are forbidden -> 403
    const dealerRes = await call(floorAuditHandler, {
      method: 'GET',
      headers: await staffHeader(STAFF.dealer),
    });
    expect(dealerRes.statusCode).toBe(403);

    const brushRes = await call(floorAuditHandler, {
      method: 'GET',
      headers: await staffHeader(STAFF.brush),
    });
    expect(brushRes.statusCode).toBe(403);

    // Cross-venue blocked -> 403
    const crossRes = await call(floorAuditHandler, {
      method: 'GET',
      query: { venue_id: '99' },
      headers: await staffHeader(STAFF.manager),
    });
    expect(crossRes.statusCode).toBe(403);

    // Validation errors -> 400
    const badUuid = await call(floorAuditHandler, {
      method: 'GET',
      query: { staff_id: 'not-a-uuid' },
      headers: await staffHeader(STAFF.manager),
    });
    expect(badUuid.statusCode).toBe(400);

    const badAction = await call(floorAuditHandler, {
      method: 'GET',
      query: { action_type: 'drop_table_evil' },
      headers: await staffHeader(STAFF.manager),
    });
    expect(badAction.statusCode).toBe(400);

    // Floor supervisor gets all 3 venue-12 records (never venue-99!)
    const allRes = await call(floorAuditHandler, {
      method: 'GET',
      headers: await staffHeader(STAFF.floor),
    });
    expect(allRes.statusCode).toBe(200);
    expect(allRes.body.data.entries).toHaveLength(3);
    expect(allRes.body.data.entries.every((e) => e.actor_name !== 'Rival Boss')).toBe(true);

    // Table 4 filter returns dealer_swap + must_move_transfer (2 entries)
    const tableRes = await call(floorAuditHandler, {
      method: 'GET',
      query: { table_number: '4' },
      headers: await staffHeader(STAFF.manager),
    });
    expect(tableRes.statusCode).toBe(200);
    expect(tableRes.body.data.entries).toHaveLength(2);

    // Staff + action_type filter
    const filteredRes = await call(floorAuditHandler, {
      method: 'GET',
      query: { staff_id: STAFF_MGR_ID, action_type: 'table_maintenance' },
      headers: await staffHeader(STAFF.manager),
    });
    expect(filteredRes.statusCode).toBe(200);
    expect(filteredRes.body.data.entries).toHaveLength(1);
    expect(filteredRes.body.data.entries[0].table_number).toBe(7);

    // CSV export neutralizes spreadsheet formula injection (=, +, -, @)
    const csvRes = await call(floorAuditHandler, {
      method: 'GET',
      query: { format: 'csv' },
      headers: await staffHeader(STAFF.manager),
    });
    expect(csvRes.statusCode).toBe(200);
    expect(String(csvRes.headers['content-type'] || '')).toContain('text/csv');
    const csvBody = String(csvRes.body || '');
    expect(csvBody).toContain('"\'+cmd Shuffler Jam"');
    expect(csvBody).toContain('"\'@admin Must-Move Seat 2"');
    expect(buildFloorAuditCsv([{ created_at: '2026-12-12T00:00:00Z', action_label: 'Test', raw_action: '=SUM(A1)', table_number: 1, actor_name: '-Admin', summary: '+Evil', details: '@Risk', source: 'audit' }]))
      .toContain('"\'=SUM(A1)"');
  });
});

describe('5. Quick Jump Bar, Open-Game Waitlist Blast & Page Guardrail Contracts', () => {
  it('parses table jump numbers, generates all 5 table links + quick actions, and never hijacks editable inputs', () => {
    expect(parseTableJumpNumber('12')).toBe(12);
    expect(parseTableJumpNumber('T12')).toBe(12);
    expect(parseTableJumpNumber('table 7')).toBe(7);
    expect(parseTableJumpNumber('wallboard')).toBeNull();

    const tableActions = buildQuickJumpActions('12', { tables: [{ id: 'tbl-12', table_number: 12 }] });
    expect(tableActions.slice(0, 5).map((a) => a.href)).toEqual([
      '/commander/floor?tableId=tbl-12',
      '/commander/table-assignments?tableId=tbl-12',
      '/commander/tablet/12',
      '/commander/floor-calls?table=12',
      '/commander/table/tbl-12?tab=history',
    ]);
    expect(tableActions.some((a) => a.label === 'Pit Boss Wallboard')).toBe(true);
    expect(tableActions.some((a) => a.label === 'Print Pit Sheet')).toBe(true);
    expect(tableActions.some((a) => a.label === 'Floor Audit Log')).toBe(true);
    expect(tableActions.some((a) => a.label === 'Open Cash Game')).toBe(true);
    expect(tableActions.some((a) => a.label === 'Dealer Rotation')).toBe(true);
    expect(tableActions.some((a) => a.label === 'Must-Move')).toBe(true);

    expect(isEditableTarget({ tagName: 'INPUT' })).toBe(true);
    expect(isEditableTarget({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isEditableTarget({ tagName: 'SELECT' })).toBe(true);
    expect(isEditableTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(isEditableTarget({ tagName: 'DIV', isContentEditable: false })).toBe(false);
  });

  it('verifies lazy dynamic imports, useFloorWriteRecovery, Quick Jump, Open-Game Waitlist Blast, and zero em dashes across all owned files', () => {
    const tablesSrc = readSrc('pages/commander/tables.js');
    expect(tablesSrc).toMatch(/import\('\.\.\/\.\.\/src\/components\/commander\/tables\/SeatWaitlistBridgeModal'\)/);
    expect(tablesSrc).toContain('TablesWave3OpsDeck');
    expect(tablesSrc).toContain('Fill Open Seat');
    expect(tablesSrc).toContain('Print Pit Sheet');
    expect(tablesSrc).not.toMatch(/^import .*floorReconnectRecovery/m);

    const bridgeLazySrc = readSrc('src/components/commander/tables/SeatWaitlistBridgeModal.jsx');
    expect(bridgeLazySrc).toMatch(/dynamic\(\(\) => import\('\.\.\/floor\/FloorAuditPanel'\), \{ ssr: false \}\)/);
    expect(bridgeLazySrc).toMatch(/dynamic\(\(\) => import\('\.\.\/floor\/FloorQuickJumpBar'\), \{ ssr: false \}\)/);
    expect(bridgeLazySrc).toContain('useFloorWriteRecovery');

    const floorSrc = readSrc('pages/commander/floor.js');
    expect(floorSrc).toMatch(/FloorMapEditPanels = dynamic/);
    expect(floorSrc).toMatch(/FloorAuditPanel = dynamic/);
    expect(floorSrc).toMatch(/FloorQuickJumpBar = dynamic/);
    expect(floorSrc).toMatch(/SeatWaitlistBridgeModal = dynamic/);
    expect(floorSrc).toContain('pushUndoSnapshot');
    expect(floorSrc).toContain('Print Pit Sheet');
    expect(floorSrc).toContain('Floor Audit Log');
    expect(floorSrc).toContain('useFloorWriteRecovery');
    expect(floorSrc).toContain('data-floor-landmark=');

    const openGameSrc = readSrc('pages/commander/open-game.js');
    expect(openGameSrc).toContain('from_waitlist');
    expect(openGameSrc).toContain('role="switch"');
    expect(openGameSrc).toContain('Notify Top {notifyTopCount} Waitlist Players On Open');
    expect(openGameSrc).toContain('useFloorWriteRecovery');
    expect(openGameSrc).toContain('<FloorQuickJumpBar');

    const assignSrc = readSrc('pages/commander/table-assignments.js');
    expect(assignSrc).toContain('/api/commander/floor/presets?kind=map_annotations');
    expect(assignSrc).toContain('useFloorWriteRecovery');
    expect(assignSrc).toContain('<FloorQuickJumpBar');

    const bridgeSrc = readSrc('src/components/commander/tables/SeatWaitlistBridgeModal.jsx');
    expect(bridgeSrc).toContain('/api/commander/waitlist/${encodeURIComponent(entry.id)}/call');
    expect(bridgeSrc).toContain("'/api/commander/waitlist/seat'");
    expect(bridgeSrc).toContain('from_waitlist');

    // No em dashes in any new/updated Lane 4 UI/API files
    const ownedFiles = [
      'pages/api/floor/presets.js',
      'pages/api/floor/audit.js',
      'src/lib/commander/pitSheetSnapshot.js',
      'src/components/commander/floor/FloorMapEditPanels.jsx',
      'src/components/commander/floor/FloorAuditPanel.jsx',
      'src/components/commander/floor/FloorQuickJumpBar.jsx',
      'src/components/commander/tables/SeatWaitlistBridgeModal.jsx',
    ];
    for (const rel of ownedFiles) {
      expect(readSrc(rel), `No em dash in ${rel}`).not.toContain('\u2014');
    }
  });
});
