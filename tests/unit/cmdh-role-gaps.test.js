/**
 * Route audit 2026-12-10 (CMD-H): writes that answered any staff session while
 * the screens that send them are limited to some roles.
 *  - POST /api/freerolls: the Leagues page (owner, manager, admin, dual rate,
 *    floor) is the only sender; a dealer could create a room freeroll with any
 *    prize pool.
 *  - POST /api/high-hands: a dealer tablet files an unverified alert with no
 *    prize; recording a verified hand or a prize is the floor's call.
 *  - POST and PATCH /api/marketplace/equipment: the Marketplace page is owner
 *    and manager only; any staff session could publish a listing every room
 *    sees and cancel the room's rental orders.
 * Pre-fix run: CMDH_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdh, routePath } from './helpers/cmdhHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: freerolls } = await import(routePath('pages/api/freerolls/index.js'));
const { default: highHands } = await import(routePath('pages/api/high-hands/index.js'));
const { default: equipment } = await import(routePath('pages/api/marketplace/equipment.js'));

const S = {
  dealer: staffRow('dealer-a', 12, 'dealer'),
  cashier: staffRow('cash-a', 12, 'cashier'),
  brush: staffRow('brush-a', 12, 'brush'),
  floor: staffRow('floor-a', 12, 'floor'),
  manager: staffRow('mgr-a', 12, 'manager'),
};

beforeEach(() => {
  resetCmdh({
    commander_staff: Object.values(S),
    poker_venues: [{ id: 12, name: 'Room 12', timezone: 'America/Chicago' }],
    commander_freerolls: [],
    commander_high_hands: [],
    commander_equipment_rentals: [],
    commander_equipment_rental_orders: [{ id: 'order-1', venue_id: 12, status: 'pending' }],
  });
});

describe('POST /api/freerolls needs a Leagues role', () => {
  const create = async (who) => call(freerolls, { method: 'POST', headers: await staffHeader(S[who]), body: { name: 'Sunday Freeroll', prize_pool: 500 } });
  for (const who of ['dealer', 'cashier', 'brush']) {
    it(`restricted: a ${who} session cannot create a freeroll`, async () => {
      const res = await create(who);
      expect(res.statusCode).toBe(403);
      expect(harness.db.tables.commander_freerolls).toHaveLength(0);
    });
  }
  it('allowed: a floor session creates one', async () => {
    const res = await create('floor');
    expect(res.statusCode).toBe(201);
    expect(harness.db.tables.commander_freerolls).toHaveLength(1);
  });
  it('restricted: a prize pool of 1e12 is refused even for a manager', async () => {
    const res = await call(freerolls, { method: 'POST', headers: await staffHeader(S.manager), body: { name: 'Huge', prize_pool: 1e12 } });
    expect(res.statusCode).toBe(400);
  });
});

describe('POST /api/high-hands: verified hands and prizes are the floor\'s call', () => {
  const file = async (who, extra = {}) => call(highHands, {
    method: 'POST',
    headers: await staffHeader(S[who]),
    body: { venue_id: 12, player_name: 'Pat', hand_description: 'Quad Nines', hand_rank: 8, table_number: 4, ...extra },
  });
  it('restricted: a dealer cannot record an already-verified hand', async () => {
    const res = await file('dealer', { auto_verify: true });
    expect(res.statusCode).toBe(403);
    expect(harness.db.tables.commander_high_hands).toHaveLength(0);
  });
  it('restricted: a dealer cannot set a prize', async () => {
    const res = await file('dealer', { prize_amount: 5000 });
    expect(res.statusCode).toBe(403);
    expect(harness.db.tables.commander_high_hands).toHaveLength(0);
  });
  it('allowed: a dealer tablet files an unverified alert, as the tablet does', async () => {
    const res = await file('dealer', { auto_verify: false });
    expect(res.statusCode).toBe(201);
    expect(harness.db.tables.commander_high_hands[0].verified_at).toBeUndefined();
  });
  it('allowed: the floor records a verified hand with a prize', async () => {
    const res = await file('floor', { auto_verify: true, prize_amount: 500 });
    expect(res.statusCode).toBe(201);
    expect(harness.db.tables.commander_high_hands[0].prize_amount).toBe(500);
  });
});

describe('/api/marketplace/equipment writes need owner or manager', () => {
  const list = async (who) => call(equipment, { method: 'POST', headers: await staffHeader(S[who]), body: { name: 'Table', category: 'tables', daily_rate: 50 } });
  for (const who of ['dealer', 'floor']) {
    it(`restricted: a ${who} session cannot publish a listing`, async () => {
      const res = await list(who);
      expect(res.statusCode).toBe(403);
      expect(harness.db.tables.commander_equipment_rentals).toHaveLength(0);
    });
    it(`restricted: a ${who} session cannot cancel the room's rental order`, async () => {
      const res = await call(equipment, { method: 'PATCH', headers: await staffHeader(S[who]), body: { order_id: 'order-1', status: 'cancelled' } });
      expect(res.statusCode).toBe(403);
      expect(harness.db.tables.commander_equipment_rental_orders[0].status).toBe('pending');
    });
  }
  it('allowed: a manager publishes a listing', async () => {
    const res = await list('manager');
    expect(res.statusCode).toBe(201);
  });
  it('restricted: an image that is not https is refused', async () => {
    const res = await call(equipment, { method: 'POST', headers: await staffHeader(S.manager), body: { name: 'T', category: 'tables', daily_rate: 5, images: ['javascript:alert(1)'] } });
    expect(res.statusCode).toBe(400);
  });
});
