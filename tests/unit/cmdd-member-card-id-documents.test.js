/**
 * Route audit 2026-12-10 (CMD-D), GET /api/members/card: the print station's
 * card route returned the whole member row to any staff session of the room:
 * date of birth, ID type, number, state and expiry, home address. The member
 * list, detail and scan routes stopped sending those to brush, dealer and
 * security sessions earlier the same day (memberPrivacy.js); this route was
 * missed. The card prints none of them.
 * Real handler, real auth.js, in-memory database.
 * Pre-fix run: CMDD_CARD=<path to the copy of the route before this change>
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

const ID_FIELDS = { date_of_birth: '1980-02-03', id_type: 'drivers_license', id_number: 'D123-4567-8901', id_state: 'IL', id_expiry: '2030-01-01', address: '10 Private Lane' };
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
    commander_members: [{ id: MEMBER_ID, venue_id: 12, first_name: 'Pat', last_name: 'Player', member_number: 'TEST-00001', qr_code: 'CMD-12-abc', membership_tier: 'gold', photo_url: null, ...ID_FIELDS }],
  });
});

const read = async (row) => call(card, { method: 'GET', query: { memberId: MEMBER_ID }, headers: await staffHeader(row) });

describe('GET /api/members/card', () => {
  for (const [label, row] of [['brush', BRUSH], ['dealer', DEALER], ['security', SECURITY]]) {
    it(`restricted: a ${label} session is not sent identity documents or the home address`, async () => {
      const res = await read(row);
      expect(res.statusCode).toBe(200);
      for (const field of Object.keys(ID_FIELDS)) expect(res.body.data.member[field]).toBeUndefined();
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

  for (const [label, row] of [['cashier', CASHIER], ['floor', FLOOR], ['manager', MANAGER]]) {
    it(`allowed: a ${label} session still receives the whole record`, async () => {
      const res = await read(row);
      expect(res.statusCode).toBe(200);
      expect(res.body.data.member).toMatchObject(ID_FIELDS);
    });
  }

  it('unchanged: another room is refused', async () => {
    const res = await read(OTHER_ROOM);
    expect(res.statusCode).toBe(403);
  });
});
