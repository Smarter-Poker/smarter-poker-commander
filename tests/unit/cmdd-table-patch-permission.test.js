/**
 * Route audit 2026-12-10 (CMD-D), PATCH /api/tables/[id]: changing a table
 * (name, seat count, game, stakes, mode, status) answered any staff session.
 * Every screen that sends it (Tables, Floor, Open Game, a single table's
 * screen) is a Manage Games page, the rule DELETE on the same route and the
 * floor layout already use. Real handler, real auth.js, in-memory database.
 * Pre-fix run: CMDD_TABLE=<path to the copy of the route before this change>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: {} }));
import { resetWithExtras } from './helpers/cmdbHarness';

const { default: table } = await import(process.env.CMDD_TABLE || '../../pages/api/tables/[id].js');

const DEALER = staffRow('dealer-a', 12, 'dealer');
const BRUSH = staffRow('brush-a', 12, 'brush');
const SECURITY = staffRow('sec-a', 12, 'security');
const CASHIER = staffRow('cashier-a', 12, 'cashier');
const FLOOR = staffRow('floor-a', 12, 'floor');
const DUAL = staffRow('dual-a', 12, 'dualrate');
const MANAGER = staffRow('mgr-a', 12, 'manager');
const OWNER = staffRow('owner-a', 12, 'owner');
const DEALER_GRANTED = staffRow('dealer-g', 12, 'dealer', { permissions: { manage_games: true } });
const FLOOR_REVOKED = staffRow('floor-r', 12, 'floor', { permissions: { manage_games: false } });
const OTHER_ROOM_MANAGER = staffRow('mgr-b', 99, 'manager');

beforeEach(() => {
  resetWithExtras({
    commander_staff: [DEALER, BRUSH, SECURITY, CASHIER, FLOOR, DUAL, MANAGER, OWNER, DEALER_GRANTED, FLOOR_REVOKED, OTHER_ROOM_MANAGER],
    commander_tables: [{ id: 'tb-1', venue_id: 12, table_number: 1, table_name: 'Table 1', status: 'in_use', current_game_id: null, max_seats: 9, game_type: 'nlh', stakes: '1/3', mode: 'cash', table_purpose: 'cash_game', commander_games: [] }],
  });
});

const theTable = () => harness.db.tables.commander_tables[0];
const patch = async (row, body) => call(table, { method: 'PATCH', query: { id: 'tb-1' }, headers: await staffHeader(row), body });

describe('PATCH /api/tables/[id]', () => {
  for (const [label, row] of [['dealer', DEALER], ['cashier', CASHIER], ['brush', BRUSH], ['security', SECURITY], ['floor with Manage Games switched off', FLOOR_REVOKED]]) {
    it(`restricted: a ${label} session cannot change a table`, async () => {
      const res = await patch(row, { table_name: 'Renamed', stakes: '100/200', max_seats: 2, status: 'available' });
      expect(res.statusCode).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
      expect(theTable()).toMatchObject({ table_name: 'Table 1', stakes: '1/3', max_seats: 9, status: 'in_use' });
      expect(harness.db.writes.filter((w) => w.table === 'commander_tables')).toHaveLength(0);
    });
  }

  for (const [label, row] of [['floor', FLOOR], ['dual rate', DUAL], ['manager', MANAGER], ['owner', OWNER], ['dealer granted Manage Games', DEALER_GRANTED]]) {
    it(`allowed: a ${label} session changes a table as before`, async () => {
      const res = await patch(row, { table_name: 'Feature Table', stakes: '2/5' });
      expect(res.statusCode).toBe(200);
      expect(theTable()).toMatchObject({ table_name: 'Feature Table', stakes: '2/5' });
    });
  }

  it('allowed: closing a table (the Tables and Floor pages send this) still works for the floor', async () => {
    const res = await patch(FLOOR, { status: 'available', game_type: null, stakes: null, mode: 'inactive' });
    expect(res.statusCode).toBe(200);
    expect(theTable().status).toBe('available');
  });

  it('unchanged: another room is still refused', async () => {
    const res = await patch(OTHER_ROOM_MANAGER, { table_name: 'Theirs' });
    expect(res.statusCode).toBe(403);
    expect(theTable().table_name).toBe('Table 1');
  });

  it('unchanged: reading a table still answers every staff session of the room', async () => {
    const res = await call(table, { method: 'GET', query: { id: 'tb-1' }, headers: await staffHeader(DEALER) });
    expect(res.statusCode).toBe(200);
  });
});
