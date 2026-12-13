/**
 * Route audit 2026-12-10 + 2026-12-13 ID Security Suite, member list / detail / card scan:
 *   - Brush, dealer, and security sessions receive NO identity-document fields
 *     (including date of birth, ID fields, home address, Storage paths, waiver
 *     signer/signature, and ID exceptions) and cannot blank them on save.
 *   - Cashier sessions retain intake capture rights (date of birth, address,
 *     ID type/state/expiry, waiver status, and populating a missing id_number
 *     during Scan / Update ID), receive ONLY masked/boolean ID status
 *     (`id_number_masked`, `has_id_on_file`, `has_id_front`, `has_id_back`),
 *     NEVER receive raw `id_number` or Storage object paths, and CANNOT clear
 *     or overwrite an already-saved `id_number`.
 *   - Owners & Supervisors (`ID_DOCUMENT_VIEW_ROLES`) retain full access.
 * Real handlers, real auth.js, in-memory database.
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
const OWNER = staffRow('owner-a', 12, 'owner');

const ID_FIELDS = [
  'date_of_birth', 'id_type', 'id_number', 'id_state', 'id_expiry', 'address',
  'id_front_storage_path', 'id_back_storage_path', 'id_images_captured_at',
  'waiver_signature_storage_path', 'waiver_signer_name', 'id_exception_reason', 'id_exception_approved_by',
];
const SUPERVISOR_ONLY_FIELDS = [
  'id_number', 'id_front_storage_path', 'id_back_storage_path', 'waiver_signature_storage_path',
];

const MEMBER = {
  id: 'm-1', venue_id: 12, first_name: 'Pat', last_name: 'Player', member_number: 'A100', qr_code: 'QR-A100',
  phone: '5550100', email: 'pat@example.test', membership_status: 'active', total_visits: 3, notes: null,
  date_of_birth: '1980-02-03', id_type: 'drivers_license', id_number: 'D1234567', id_state: 'IL', id_expiry: '2030-01-01',
  address: { street: '1 Main St', city: 'Oak Lawn', state: 'IL', zip: '60453' },
  id_front_storage_path: '12/m-1/front-11111111-1111-4111-8111-111111111111.jpg',
  id_back_storage_path: '12/m-1/back-22222222-2222-4222-8222-222222222222.jpg',
  id_images_captured_at: '2026-12-12T20:00:00.000Z',
  waiver_signed_at: '2026-12-12T20:00:00.000Z',
  waiver_version: 'v1',
  waiver_signer_name: 'Pat Player',
  waiver_signature_storage_path: '12/m-1/waiver-33333333-3333-4333-8333-333333333333.png',
  id_exception_reason: null,
  id_exception_approved_by: null,
};

const MEMBER_NO_ID = {
  ...MEMBER,
  id: 'm-2',
  first_name: 'New',
  last_name: 'Player',
  member_number: 'A101',
  qr_code: 'QR-A101',
  id_number: null,
  id_front_storage_path: null,
  id_back_storage_path: null,
  waiver_signature_storage_path: null,
};

beforeEach(() => {
  const db = harness.reset({
    commander_staff: [BRUSH, DEALER, SECURITY, CASHIER, FLOOR, OWNER],
    commander_members: [{ ...MEMBER }, { ...MEMBER_NO_ID }],
    commander_self_exclusions: [],
  });
  const from = db.client.from;
  db.client.from = (name) => {
    const b = from(name);
    b.range = () => b;
    return b;
  };
});

const list = async (row) => call(listRoute, { method: 'GET', headers: await staffHeader(row), query: { venue_id: '12', limit: '10' } });
const detail = async (row, id = 'm-1') => call(detailRoute, { method: 'GET', headers: await staffHeader(row), query: { id } });
const scan = async (row) => call(scanRoute, { method: 'POST', headers: await staffHeader(row), body: { qr_code: 'QR-A100', venue_id: 12, record_visit: false } });
const stored = (id = 'm-1') => harness.db.tables.commander_members.find((m) => m.id === id);
const hasNoIdDocs = (m) => ID_FIELDS.every((f) => !(f in m));
const hasNoSupervisorIdSecrets = (m) => SUPERVISOR_ONLY_FIELDS.every((f) => !(f in m));

describe('member identity documents by role', () => {
  for (const [label, row] of [['brush (the kiosk session)', BRUSH], ['dealer', DEALER], ['security', SECURITY]]) {
    it(`restricted: a ${label} session gets no ID-document fields from list, detail or scan`, async () => {
      const l = await list(row);
      expect(l.statusCode).toBe(200);
      const mList = l.body.data.members.find((m) => m.id === 'm-1');
      expect(hasNoIdDocs(mList)).toBe(true);
      expect(JSON.stringify(l.body)).not.toContain('D1234567');
      expect(JSON.stringify(l.body)).not.toContain('front-11111111');
      expect(JSON.stringify(l.body)).not.toContain('back-22222222');
      expect(JSON.stringify(l.body)).not.toContain('waiver-33333333');

      const d = await detail(row);
      expect(d.statusCode).toBe(200);
      expect(hasNoIdDocs(d.body.data.member)).toBe(true);
      expect(JSON.stringify(d.body)).not.toContain('front-11111111');
      expect(JSON.stringify(d.body)).not.toContain('waiver-33333333');

      const s = await scan(row);
      expect(s.statusCode).toBe(200);
      expect(hasNoIdDocs(s.body.data.member)).toBe(true);
      expect(JSON.stringify(s.body)).not.toContain('front-11111111');
      expect(s.body.data.member.first_name).toBe('Pat');
      expect(s.body.data.member.member_number).toBe('A100');
    });
  }

  it('restricted: a lower-role session cannot blank ID fields (direct PUT is 403; override still preserves ID docs)', async () => {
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

  it('restricted (cashier): never receives raw id_number or Storage object paths, receives masked status, can populate missing id_number via PATCH, and cannot blank or overwrite an existing id_number', async () => {
    const l = await list(CASHIER);
    expect(l.statusCode).toBe(200);
    const listRow = l.body.data.members.find((m) => m.id === 'm-1');
    expect(hasNoSupervisorIdSecrets(listRow)).toBe(true);
    expect(JSON.stringify(l.body)).not.toContain('D1234567');
    expect(JSON.stringify(l.body)).not.toContain('front-11111111');
    expect(JSON.stringify(l.body)).not.toContain('waiver-33333333');
    expect(listRow.id_number_masked).toBe('••••4567');
    expect(listRow.has_id_on_file).toBe(true);
    expect(listRow.has_id_front).toBe(true);
    expect(listRow.has_id_back).toBe(true);
    expect(listRow.id_state).toBe('IL');
    expect(listRow.id_expiry).toBe('2030-01-01');
    expect(listRow.date_of_birth).toBe('1980-02-03');
    expect(listRow.waiver_signed_at).toBe('2026-12-12T20:00:00.000Z');

    const d = await detail(CASHIER);
    expect(d.statusCode).toBe(200);
    expect(hasNoSupervisorIdSecrets(d.body.data.member)).toBe(true);
    expect(d.body.data.member.id_number_masked).toBe('••••4567');
    expect(d.body.data.member.has_id_front).toBe(true);
    expect(d.body.data.member.has_id_back).toBe(true);
    expect(d.body.data.member.id_images_captured_at).toBe(MEMBER.id_images_captured_at);

    const s = await scan(CASHIER);
    expect(s.statusCode).toBe(200);
    expect(hasNoSupervisorIdSecrets(s.body.data.member)).toBe(true);
    expect(s.body.data.member.address.city).toBe('Oak Lawn');
    expect(s.body.data.member.id_number_masked).toBe('••••4567');

    // Cashier can update non-secret ID metadata even if form submits blank id_number (never erases existing!)
    const updateState = await call(detailRoute, {
      method: 'PATCH',
      headers: await staffHeader(CASHIER),
      query: { id: 'm-1' },
      body: { id_state: 'WI', id_number: '' },
    });
    expect(updateState.statusCode).toBe(200);
    expect(stored('m-1').id_state).toBe('WI');
    expect(stored('m-1').id_number).toBe('D1234567');
    expect(hasNoSupervisorIdSecrets(updateState.body.data.member)).toBe(true);

    // Cashier CANNOT clear an already-saved id_number
    const blankOnly = await call(detailRoute, {
      method: 'PATCH',
      headers: await staffHeader(CASHIER),
      query: { id: 'm-1' },
      body: { id_number: null },
    });
    expect(blankOnly.statusCode).toBe(403);
    expect(stored('m-1').id_number).toBe('D1234567');

    // Cashier CANNOT overwrite an already-saved id_number
    const overwrite = await call(detailRoute, {
      method: 'PATCH',
      headers: await staffHeader(CASHIER),
      query: { id: 'm-1' },
      body: { id_number: 'D9999999' },
    });
    expect(overwrite.statusCode).toBe(403);
    expect(stored('m-1').id_number).toBe('D1234567');

    // Cashier CAN populate a missing id_number during Scan / Update ID via PATCH
    const populateMissing = await call(detailRoute, {
      method: 'PATCH',
      headers: await staffHeader(CASHIER),
      query: { id: 'm-2' },
      body: { id_number: 'TX-887766', id_state: 'TX', id_expiry: '2031-06-01' },
    });
    expect(populateMissing.statusCode).toBe(200);
    expect(stored('m-2').id_number).toBe('TX-887766');
    expect(stored('m-2').id_state).toBe('TX');
    expect(populateMissing.body.data.member.id_number).toBeUndefined();
    expect(populateMissing.body.data.member.id_number_masked).toBe('••••7766');
    expect(populateMissing.body.data.member.has_id_on_file).toBe(true);
  });

  for (const [label, row] of [['floor', FLOOR], ['owner', OWNER]]) {
    it(`allowed: a ${label} session gets full ID documents + status flags and can edit/overwrite id_number`, async () => {
      const listRow = (await list(row)).body.data.members.find((m) => m.id === 'm-1');
      expect(listRow.id_number).toBe('D1234567');
      expect(listRow.id_number_masked).toBe('••••4567');
      expect(listRow.has_id_front).toBe(true);
      expect(listRow.has_id_back).toBe(true);
      expect(listRow.has_id_on_file).toBe(true);

      const detailMember = (await detail(row)).body.data.member;
      expect(detailMember.date_of_birth).toBe('1980-02-03');
      expect(detailMember.id_front_storage_path).toBe(MEMBER.id_front_storage_path);
      expect(detailMember.id_back_storage_path).toBe(MEMBER.id_back_storage_path);
      expect(detailMember.waiver_signature_storage_path).toBe(MEMBER.waiver_signature_storage_path);
      expect(detailMember.id_images_captured_at).toBe(MEMBER.id_images_captured_at);
      expect((await scan(row)).body.data.member.address.city).toBe('Oak Lawn');

      const res = await call(detailRoute, {
        method: 'PUT',
        headers: await staffHeader(row),
        query: { id: 'm-1' },
        body: { id_state: 'WI', id_number: 'D7654321' },
      });
      expect(res.statusCode).toBe(200);
      expect(stored('m-1').id_state).toBe('WI');
      expect(stored('m-1').id_number).toBe('D7654321');
    });
  }
});
