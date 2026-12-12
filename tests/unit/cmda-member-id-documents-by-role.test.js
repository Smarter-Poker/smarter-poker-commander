/**
 * Route audit 2026-12-10, member list / detail / card scan: every column of a
 * member went to any staff session of the room, including date of birth, ID
 * type, number, state and expiry and the home address. The check-in kiosk (a
 * player-facing screen, a brush session in most rooms) searches that list,
 * and dealer and security tablets could ask the same routes. Those fields now
 * go only to the roles that work the Members and Cashier screens
 * (memberPrivacy.js), and a session that is not sent them cannot blank them.
 * Real handlers, real auth.js, in-memory database.
 * Pre-fix run: CMDA_PRE=1 with copies named __pre_* beside each route.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const pre = process.env.CMDA_PRE === '1';
const { default: listRoute } = await import(pre ? '../../pages/api/members/__pre_index.js' : '../../pages/api/members/index.js');
const { default: detailRoute } = await import(pre ? '../../pages/api/members/__pre_id.js' : '../../pages/api/members/[id].js');
const { default: scanRoute } = await import(pre ? '../../pages/api/members/__pre_scan.js' : '../../pages/api/members/scan.js');

const BRUSH = staffRow('brush-a', 12, 'brush');
const DEALER = staffRow('dealer-a', 12, 'dealer');
const SECURITY = staffRow('sec-a', 12, 'security');
const CASHIER = staffRow('cashier-a', 12, 'cashier');
const FLOOR = staffRow('floor-a', 12, 'floor');

const ID_FIELDS = [
  'date_of_birth', 'id_type', 'id_number', 'id_state', 'id_expiry', 'address',
  'id_front_storage_path', 'id_back_storage_path', 'id_images_captured_at',
];
const MEMBER = {
  id: 'm-1', venue_id: 12, first_name: 'Pat', last_name: 'Player', member_number: 'A100', qr_code: 'QR-A100',
  phone: '5550100', email: 'pat@example.test', membership_status: 'active', total_visits: 3, notes: null,
  date_of_birth: '1980-02-03', id_type: 'drivers_license', id_number: 'D1234567', id_state: 'IL', id_expiry: '2030-01-01',
  address: { street: '1 Main St', city: 'Oak Lawn', state: 'IL', zip: '60453' },
  id_front_storage_path: '12/m-1/front-11111111-1111-4111-8111-111111111111.jpg',
  id_back_storage_path: '12/m-1/back-22222222-2222-4222-8222-222222222222.jpg',
  id_images_captured_at: '2026-12-12T20:00:00.000Z',
};

beforeEach(() => {
  const db = harness.reset({
    commander_staff: [BRUSH, DEALER, SECURITY, CASHIER, FLOOR],
    commander_members: [{ ...MEMBER }],
    commander_self_exclusions: [],
  });
  // The list paginates with range() and reads a count; the base mock has neither.
  const from = db.client.from;
  db.client.from = (name) => {
    const b = from(name);
    b.range = () => b;
    return b;
  };
});

const list = async (row) => call(listRoute, { method: 'GET', headers: await staffHeader(row), query: { venue_id: '12', limit: '10' } });
const detail = async (row) => call(detailRoute, { method: 'GET', headers: await staffHeader(row), query: { id: 'm-1' } });
const scan = async (row) => call(scanRoute, { method: 'POST', headers: await staffHeader(row), body: { qr_code: 'QR-A100', venue_id: 12, record_visit: false } });
const stored = () => harness.db.tables.commander_members[0];
const hasNoIdDocs = (m) => ID_FIELDS.every((f) => !(f in m));

describe('member identity documents by role', () => {
  for (const [label, row] of [['brush (the kiosk session)', BRUSH], ['dealer', DEALER], ['security', SECURITY]]) {
    it(`restricted: a ${label} session gets no ID-document fields from list, detail or scan`, async () => {
      const l = await list(row);
      expect(l.statusCode).toBe(200);
      expect(l.body.data.members).toHaveLength(1);
      expect(hasNoIdDocs(l.body.data.members[0])).toBe(true);
      expect(JSON.stringify(l.body)).not.toContain('D1234567');
      expect(JSON.stringify(l.body)).not.toContain('front-11111111');
      expect(JSON.stringify(l.body)).not.toContain('back-22222222');

      const d = await detail(row);
      expect(d.statusCode).toBe(200);
      expect(hasNoIdDocs(d.body.data.member)).toBe(true);
      expect(JSON.stringify(d.body)).not.toContain('front-11111111');

      const s = await scan(row);
      expect(s.statusCode).toBe(200);
      expect(hasNoIdDocs(s.body.data.member)).toBe(true);
      expect(JSON.stringify(s.body)).not.toContain('front-11111111');
      expect(s.body.data.member.first_name).toBe('Pat');
      expect(s.body.data.member.member_number).toBe('A100');
    });
  }

  it('restricted: a session that is not sent the ID fields cannot blank them with a save (direct PUT is 403; override still preserves ID docs)', async () => {
    const directDenied = await call(detailRoute, {
      method: 'PUT', headers: await staffHeader(BRUSH), query: { id: 'm-1' },
      body: { notes: 'Checked In At Kiosk', date_of_birth: null, id_number: null, id_expiry: null },
    });
    expect(directDenied.statusCode).toBe(403);
    expect(stored().id_number).toBe('D1234567');
    expect(stored().date_of_birth).toBe('1980-02-03');

    const floorOverride = (await staffHeader(FLOOR))['x-staff-session'];
    const res = await call(detailRoute, {
      method: 'PUT',
      headers: { ...(await staffHeader(BRUSH)), 'x-staff-override': floorOverride },
      query: { id: 'm-1' },
      body: { notes: 'Checked In At Kiosk', date_of_birth: null, id_number: null, id_expiry: null },
    });
    expect(res.statusCode).toBe(200);
    expect(stored().notes).toBe('Checked In At Kiosk');
    expect(stored().id_number).toBe('D1234567');
    expect(stored().date_of_birth).toBe('1980-02-03');
    expect(hasNoIdDocs(res.body.data.member)).toBe(true);
  });

  for (const [label, row] of [['cashier', CASHIER], ['floor', FLOOR]]) {
    it(`allowed: a ${label} session still gets and edits the full record`, async () => {
      expect((await list(row)).body.data.members[0].id_number).toBe('D1234567');
      const detailMember = (await detail(row)).body.data.member;
      expect(detailMember.date_of_birth).toBe('1980-02-03');
      expect(detailMember.id_front_storage_path).toBe(MEMBER.id_front_storage_path);
      expect(detailMember.id_back_storage_path).toBe(MEMBER.id_back_storage_path);
      expect(detailMember.id_images_captured_at).toBe(MEMBER.id_images_captured_at);
      expect((await scan(row)).body.data.member.address.city).toBe('Oak Lawn');
      const res = await call(detailRoute, { method: 'PUT', headers: await staffHeader(row), query: { id: 'm-1' }, body: { id_state: 'WI' } });
      expect(res.statusCode).toBe(200);
      expect(stored().id_state).toBe('WI');
    });
  }
});
