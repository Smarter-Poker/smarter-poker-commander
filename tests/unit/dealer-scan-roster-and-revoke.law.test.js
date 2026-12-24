/**
 * LAW (2026-12-22): a verified employee can always scan in as dealer.
 *
 * Two failures at Club JAQK, both on `dealer/scan-in` and `tables/dealer-scan`:
 *
 *  1. "This Dealer Badge Was Revoked Or Reissued" for an employee who is active
 *     and whose badge was never revoked. Each endpoint carried its own check
 *     that compared the scanned text with the staff badge code whenever the
 *     scanned text started with `STAFF-`. A club number such as
 *     `STAFF-MM7LKZLF` resolves to the employee through the club card path, is
 *     never equal to the badge code, and was refused every time. Printing a new
 *     card could not help. Revocation is decided in ONE place,
 *     `resolveStaffByQrScan`.
 *
 *  2. "Dealer Record Not Found In Active Roster" for floor staff, managers and
 *     owners. The scan accepts those roles, but only staff rows saved through
 *     the staff API ever received a `commander_dealers` row, so seeded and
 *     older staff had none. The staff list is the authority; the roster row is
 *     derived and is now created on scan by one shared helper.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const readRepo = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const VENUE = 1996;
const STAFF_DAN = '3e4aad30-66a3-485e-a8b0-674e825084df';
const STAFF_LISA = 'eee533bc-e48c-44c7-a0d9-58e59faa4d8f';
const STAFF_PAT = 'a8fca6c0-aaa2-478c-a739-5e56af5d013f';
const STAFF_FRED = 'deadbeef-aaa2-478c-a739-5e56af5d013f';
const STAFF_RITA = 'abcdef12-aaa2-478c-a739-5e56af5d013f';
const MEMBER_DAN = '91fcef16-fb23-4b12-a771-4f1e9b769e03';

function unescapeIlike(pattern) {
  return String(pattern).replace(/\\([%_\\])/g, '$1');
}

function makeDb(seed) {
  const tables = {};
  for (const [name, rows] of Object.entries(seed)) tables[name] = rows.map((r) => ({ ...r }));
  const writes = [];
  let nextId = 1;

  const matches = (row, filters) => filters.every(([op, col, val]) => {
    const cell = row[col];
    if (op === 'eq') return String(cell) === String(val);
    if (op === 'neq') return String(cell) !== String(val);
    if (op === 'in') return (val || []).map(String).includes(String(cell));
    if (op === 'is') return val === null ? cell === null || cell === undefined : cell === val;
    if (op === 'notnull') return cell !== null && cell !== undefined;
    if (op === 'never') return false;
    if (op === 'ilike') {
      const raw = String(val);
      if (raw.startsWith('%') && raw.endsWith('%')) {
        return String(cell || '').toLowerCase().includes(unescapeIlike(raw.slice(1, -1)).toLowerCase());
      }
      return String(cell ?? '').toLowerCase() === unescapeIlike(raw).toLowerCase() && cell != null;
    }
    return true;
  });

  const from = (table) => {
    const state = { op: 'select', filters: [], payload: null };
    const run = (single) => {
      const rows = tables[table] || (tables[table] = []);
      if (state.op === 'insert') {
        const row = { id: `gen-${nextId++}`, ...state.payload };
        rows.push(row);
        writes.push({ table, op: 'insert', payload: state.payload });
        return { data: single ? row : [row], error: null };
      }
      const hit = rows.filter((r) => matches(r, state.filters));
      if (state.op === 'update') {
        for (const r of hit) Object.assign(r, state.payload);
        writes.push({ table, op: 'update', payload: state.payload, count: hit.length });
        return { data: single ? hit[0] || null : hit, error: null };
      }
      return { data: single ? hit[0] || null : hit, error: null };
    };
    const chain = {
      select() { return chain; },
      insert(payload) { state.op = 'insert'; state.payload = payload; return chain; },
      update(payload) { state.op = 'update'; state.payload = payload; return chain; },
      eq(c, v) { state.filters.push(['eq', c, v]); return chain; },
      neq(c, v) { state.filters.push(['neq', c, v]); return chain; },
      in(c, v) { state.filters.push(['in', c, v]); return chain; },
      is(c, v) { state.filters.push(['is', c, v]); return chain; },
      ilike(c, v) { state.filters.push(['ilike', c, v]); return chain; },
      not(c) { state.filters.push(['notnull', c]); return chain; },
      overlaps() { state.filters.push(['never']); return chain; },
      order() { return chain; },
      limit() { return chain; },
      maybeSingle() { return Promise.resolve(run(true)); },
      single() { return Promise.resolve(run(true)); },
      then(resolve, reject) { return Promise.resolve(run(false)).then(resolve, reject); },
    };
    return chain;
  };

  return { tables, writes, client: { from } };
}

function seed(extra = {}) {
  return {
    commander_tables: [
      { id: 'tbl-3', venue_id: VENUE, table_number: 3, status: 'in_use', game_type: 'nlh', stakes: '1/3', mode: 'cash', table_purpose: 'cash', tournament_id: null },
    ],
    commander_staff: [
      { id: STAFF_DAN, venue_id: VENUE, user_id: 'u-dan-staff', linked_user_id: null, member_id: null, display_name: 'DAN BEKAVAC', role: 'owner', is_active: true, email: null, phone: null, qr_code: 'STAFF-1996-3e4aad30', photo_url: null },
      { id: STAFF_LISA, venue_id: VENUE, user_id: 'u-lisa-staff', linked_user_id: null, member_id: null, display_name: 'Lisa Chen', role: 'floor', is_active: true, email: null, phone: null, qr_code: 'STAFF-1996-eee533bc', photo_url: null },
      { id: STAFF_PAT, venue_id: VENUE, user_id: null, linked_user_id: null, member_id: null, display_name: 'Pat Cashier', role: 'cashier', is_active: true, email: null, phone: null, qr_code: 'STAFF-1996-a8fca6c0', photo_url: null },
      { id: STAFF_FRED, venue_id: VENUE, user_id: null, linked_user_id: null, member_id: null, display_name: 'Fired Fred', role: 'dealer', is_active: false, email: null, phone: null, qr_code: 'STAFF-1996-deadbeef', photo_url: null },
      { id: STAFF_RITA, venue_id: VENUE, user_id: null, linked_user_id: null, member_id: null, display_name: 'Reissued Rita', role: 'dealer', is_active: true, email: null, phone: null, qr_code: 'STAFF-1996-ABCDEF12-V2', photo_url: null },
    ],
    commander_members: [
      { id: MEMBER_DAN, venue_id: VENUE, user_id: 'u-dan-member', first_name: 'DAN', last_name: 'BEKAVAC', member_type: 'player', membership_status: 'active', member_number: 'STAFF-MM7LKZLF', qr_code: '81cec068-8840-4297-9ff9-7960b959b842', email: null, phone: null, notes: null, previous_qr_codes: null },
    ],
    commander_dealers: [
      { id: 'dlr-sarah', venue_id: VENUE, user_id: 'u-sarah', name: 'Sarah Chen', employee_id: 'DLR-101', is_active: true, current_status: 'available' },
    ],
    commander_dealer_rotations: [],
    commander_games: [],
    ...extra,
  };
}

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    headersSent: false,
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(d) { this.body = d; this.headersSent = true; return this; },
  };
}

const ENDPOINTS = [
  { name: 'dealer/scan-in', path: '../../pages/api/dealer/scan-in.js' },
  { name: 'tables/dealer-scan', path: '../../pages/api/tables/dealer-scan.js' },
];

describe('LAW: a verified employee can always scan in as dealer', () => {
  let db;
  const handlers = {};

  async function scan(endpoint, body) {
    const req = {
      method: 'POST',
      headers: { 'x-forwarded-for': '127.0.0.1' },
      socket: { remoteAddress: '127.0.0.1' },
      body: { venue_id: VENUE, table_number: 3, ...body },
    };
    const res = makeRes();
    await handlers[endpoint](req, res);
    return res;
  }

  async function load(seedRows) {
    vi.resetModules();
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    db = makeDb(seedRows);
    vi.doMock('../../src/lib/supabaseServerClient', () => ({ createClient: () => db.client }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {} } }));
    vi.doMock('../../src/lib/commander/tableTabletAuth', () => ({
      resolveTableTabletCaller: async () => ({ ok: true, venueId: VENUE, access: 'staff', tableNumber: 3 }),
      denyWrongDeviceTable: () => false,
      broadcastTableSync: vi.fn(),
      isTournamentTableRow: () => false,
      extractEntryVerificationFields: () => ({ pending_verification: false }),
    }));
    vi.doMock('../../src/lib/commander/venueTimeZone', () => ({
      fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 6 }),
    }));
    for (const ep of ENDPOINTS) {
      ({ default: handlers[ep.name] } = await import(ep.path));
    }
  }

  beforeEach(async () => {
    await load(seed());
  });

  for (const ep of ENDPOINTS) {
    describe(ep.name, () => {
      it('accepts a club number that starts with STAFF- and never calls it a revoked badge', async () => {
        const res = await scan(ep.name, { qr_code: 'STAFF-MM7LKZLF' });
        expect(res.body?.code).not.toBe('BADGE_REVOKED');
        expect(res.statusCode).toBe(200);
        expect(res.body?.success).toBe(true);
        const rot = db.tables.commander_dealer_rotations.find((r) => r.table_number === 3 && !r.ended_at);
        expect(rot?.dealer_name).toBe('DAN BEKAVAC');
        const row = db.tables.commander_dealers.find((d) => d.employee_id === STAFF_DAN);
        expect(row?.is_active).toBe(true);
        expect(rot.dealer_id).toBe(row.id);
      });

      it('accepts the same employee by club card code and by staff badge', async () => {
        const byCard = await scan(ep.name, { qr_code: '81cec068-8840-4297-9ff9-7960b959b842' });
        expect(byCard.statusCode).toBe(200);
        const byBadge = await scan(ep.name, { qr_code: 'STAFF-1996-3e4aad30' });
        expect(byBadge.statusCode).toBe(200);
        // One roster row for one person, however they scanned.
        expect(db.tables.commander_dealers.filter((d) => d.employee_id === STAFF_DAN).length).toBe(1);
      });

      it('enrolls active floor staff with no roster row and scans them in', async () => {
        expect(db.tables.commander_dealers.some((d) => d.name === 'Lisa Chen')).toBe(false);
        const res = await scan(ep.name, { qr_code: 'STAFF-1996-eee533bc' });
        expect(res.statusCode).toBe(200);
        expect(res.body?.code).toBeUndefined();
        const row = db.tables.commander_dealers.find((d) => d.name === 'Lisa Chen');
        expect(row).toMatchObject({ venue_id: VENUE, employee_id: STAFF_LISA, user_id: 'u-lisa-staff', is_active: true });
        // Not matched onto another dealer who shares a last name.
        expect(row.id).not.toBe('dlr-sarah');
        expect(db.tables.commander_dealer_rotations.find((r) => !r.ended_at)?.dealer_id).toBe(row.id);
      });

      it('reactivates an inactive roster row for an active employee and ties it to the staff id', async () => {
        await load(seed({
          commander_dealers: [
            { id: 'dlr-lisa-old', venue_id: VENUE, user_id: null, name: 'Lisa Chen', employee_id: null, is_active: false, current_status: 'available' },
          ],
        }));
        const res = await scan(ep.name, { qr_code: 'STAFF-1996-eee533bc' });
        expect(res.statusCode).toBe(200);
        expect(db.tables.commander_dealers.length).toBe(1);
        expect(db.tables.commander_dealers[0]).toMatchObject({ id: 'dlr-lisa-old', is_active: true, employee_id: STAFF_LISA });
      });

      it('still refuses a reissued badge and a deactivated employee, and lets a cashier deal', async () => {
        const reissued = await scan(ep.name, { qr_code: 'STAFF-1996-ABCDEF12' });
        expect(reissued.statusCode).toBe(403);
        expect(reissued.body?.code).toBe('BADGE_REVOKED');

        const fired = await scan(ep.name, { qr_code: 'STAFF-1996-deadbeef' });
        expect(fired.statusCode).toBe(403);
        expect(fired.body?.code).toBe('STAFF_INACTIVE');

        const cashier = await scan(ep.name, { qr_code: 'STAFF-1996-a8fca6c0' });
        // Owner ruling 2026-12-22: any staff member can scan in and deal.
        expect(cashier.statusCode).toBe(200);
        expect(cashier.body?.success).toBe(true);
        expect(cashier.body?.code).toBeUndefined();
      });
    });
  }

  it('dry_run verifies an unrostered employee without writing anything', async () => {
    const res = await scan('dealer/scan-in', { qr_code: 'STAFF-1996-eee533bc', dry_run: true });
    expect(res.statusCode).toBe(200);
    expect(res.body?.data).toMatchObject({ dry_run: true, verified: true });
    expect(res.body?.data?.dealer).toMatchObject({ id: null, name: 'Lisa Chen', will_enroll: true });
    expect(db.writes).toEqual([]);
  });

  it('source law: one roster helper, one revocation authority', () => {
    for (const rel of ['pages/api/dealer/scan-in.js', 'pages/api/tables/dealer-scan.js']) {
      const src = readRepo(rel);
      expect(src, rel).not.toContain('badge_revoked');
      expect(src, rel).not.toContain('currentBadgeNorm');
      expect(src, rel).not.toContain('scannedNorm');
      expect(src, rel).toMatch(/import \{ ensureDealerRosterEntryForScan \} from '..\/..\/..\/src\/lib\/commander\/dealerRosterSync'/);
      expect(src, rel).toContain('ensureDealerRosterEntryForScan(');
      // No private roster matching or private commander_dealers insert in an endpoint.
      expect(src, rel).not.toContain('matchActiveDealerRow');
      expect(src, rel).not.toMatch(/from\('commander_dealers'\)\s*\.insert/);
    }
    const helper = readRepo('src/lib/commander/dealerRosterSync.js');
    expect(helper).toContain('export async function ensureDealerRosterEntryForScan');
    const resolver = readRepo('src/lib/commander/staffQrResolver.js');
    expect(resolver).toContain("code: 'BADGE_REVOKED'");
  });
});

describe('owner ruling 2026-12-22: any staff member can scan in and deal', () => {
  it('every role a staff account can hold is allowed to deal', async () => {
    const { isDealerEligibleRole: eligible } = await import('../../src/lib/commander/staffQrResolver');
    // The full commander_staff_role_check list, plus the legacy admin member type.
    for (const role of ['owner', 'manager', 'dualrate', 'floor', 'brush', 'cashier', 'dealer', 'security', 'admin']) {
      expect(eligible(role), role).toBe(true);
    }
    expect(eligible('player')).toBe(false);
    expect(eligible('')).toBe(false);
  });
});
