/**
 * Route audit 2026-12-10 (CMD-D) + 2026-12-13 ID Security Suite, GET /api/members/card:
 *   - Brush, dealer, and security sessions receive NO identity documents or home address.
 *   - Cashier sessions receive safe masked status (`id_number_masked`, `has_id_on_file`)
 *     and intake metadata, NEVER raw `id_number` or Storage object paths.
 *   - Owners & Supervisors (floor, manager, owner) receive the full record.
 * Real handler, real auth.js, in-memory database.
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

const { default: card } = await import(process.env.CMDD_CARD || '../../pages/api/members/card.js');

const ID_FIELDS = {
  date_of_birth: '1980-02-03',
  id_type: 'drivers_license',
  id_number: 'D123-4567-8901',
  id_state: 'IL',
  id_expiry: '2030-01-01',
  address: '10 Private Lane',
};
const BRUSH = staffRow('brush-a', 12, 'brush');
const DEALER = staffRow('dealer-a', 12, 'dealer');
const SECURITY = staffRow('sec-a', 12, 'security');
const CASHIER = staffRow('cashier-a', 12, 'cashier');
const FLOOR = staffRow('floor-a', 12, 'floor');
const MANAGER = staffRow('mgr-a', 12, 'manager');
const OTHER_ROOM = staffRow('mgr-b', 99, 'manager');

const MEMBER_ID = '11111111-1111-4111-8111-111111111111';

beforeEach(() => {
  resetWithExtras({
    commander_staff: [BRUSH, DEALER, SECURITY, CASHIER, FLOOR, MANAGER, OTHER_ROOM],
    commander_members: [{
      id: MEMBER_ID,
      venue_id: 12,
      first_name: 'Pat',
      last_name: 'Player',
      member_number: 'TEST-00001',
      qr_code: 'CMD-12-abc',
      membership_tier: 'gold',
      photo_url: null,
      id_front_storage_path: `12/${MEMBER_ID}/front-11111111-1111-4111-8111-111111111111.jpg`,
      ...ID_FIELDS,
    }],
  });
});

const read = async (row) => call(card, { method: 'GET', query: { memberId: MEMBER_ID }, headers: await staffHeader(row) });

describe('GET /api/members/card', () => {
  for (const [label, row] of [['brush', BRUSH], ['dealer', DEALER], ['security', SECURITY]]) {
    it(`restricted: a ${label} session is not sent identity documents or the home address`, async () => {
      const res = await read(row);
      expect(res.statusCode).toBe(200);
      for (const field of Object.keys(ID_FIELDS)) expect(res.body.data.member[field]).toBeUndefined();
      expect(res.body.data.member.id_front_storage_path).toBeUndefined();
      const text = JSON.stringify(res.body);
      expect(text).not.toContain('D123-4567-8901');
      expect(text).not.toContain('10 Private Lane');
      expect(text).not.toContain('1980-02-03');
    });

    it(`allowed: a ${label} session still gets everything the card prints`, async () => {
      const res = await read(row);
      expect(res.body.data.member).toMatchObject({ id: MEMBER_ID, first_name: 'Pat', last_name: 'Player', member_number: 'TEST-00001', qr_code: 'CMD-12-abc', membership_tier: 'gold' });
      expect(res.body.data.qrCodeUrl).toMatch(/^data:image\/svg\+xml/);
    });
  }

  it('restricted (cashier): receives card data + masked ID status without raw id_number or storage paths', async () => {
    const res = await read(CASHIER);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.member.id_number).toBeUndefined();
    expect(res.body.data.member.id_front_storage_path).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('D123-4567-8901');
    expect(res.body.data.member.id_number_masked).toBe('••••8901');
    expect(res.body.data.member.has_id_on_file).toBe(true);
    expect(res.body.data.member.has_id_front).toBe(true);
    expect(res.body.data.member.id_state).toBe('IL');
    expect(res.body.data.member.id_expiry).toBe('2030-01-01');
    expect(res.body.data.qrCodeUrl).toMatch(/^data:image\/svg\+xml/);
  });

  for (const [label, row] of [['floor', FLOOR], ['manager', MANAGER]]) {
    it(`allowed: a ${label} session still receives the whole record`, async () => {
      const res = await read(row);
      expect(res.statusCode).toBe(200);
      expect(res.body.data.member).toMatchObject({
        ...ID_FIELDS,
        id_number_masked: '••••8901',
        has_id_on_file: true,
        has_id_front: true,
      });
    });
  }

  it('unchanged: another room is refused', async () => {
    const res = await read(OTHER_ROOM);
    expect(res.statusCode).toBe(403);
  });
});
