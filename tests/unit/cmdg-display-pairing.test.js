/**
 * Route audit 2026-12-10 (CMD-G), POST /api/displays and PATCH / DELETE
 * /api/displays/[deviceId]/config: any staff session (dealer, cashier,
 * security) could pair a TV, re-point it or remove it, and the device type,
 * display mode and rotation playlist were stored exactly as sent. A paired TV
 * reads its display_mode back and moves to that screen. Pairing and changing
 * a TV is the Displays page (owner, manager, dual rate, floor, brush); only
 * the screens that exist are stored. Reading a TV's own settings stays open.
 * Real handlers, real auth.js, in-memory database.
 * Pre-fix run: CMDG_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdg, routePath } from './helpers/cmdgHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

const { default: displays } = await import(routePath('pages/api/displays/index.js'));
const { default: config } = await import(routePath('pages/api/displays/[deviceId]/config.js'));

const S = {
  dealer: staffRow('dealer-a', 12, 'dealer'),
  cashier: staffRow('cash-a', 12, 'cashier'),
  security: staffRow('sec-a', 12, 'security'),
  brush: staffRow('brush-a', 12, 'brush'),
  floor: staffRow('floor-a', 12, 'floor'),
  manager: staffRow('mgr-a', 12, 'manager'),
};
const TV = { id: 'd-1', venue_id: 12, device_id: 'tv-12-a', device_name: 'Rail TV', device_type: 'tv', display_mode: 'rotation', rotation_screens: ['waitlist'], rotation_interval: 30 };

beforeEach(() => {
  resetCmdg({ commander_staff: Object.values(S), commander_table_displays: [{ ...TV }], commander_tables: [] });
});

const tvs = () => harness.db.tables.commander_table_displays;
const pair = async (row, extra = {}) => call(displays, {
  method: 'POST', headers: await staffHeader(row),
  body: { venue_id: 12, device_id: 'tv-12-new', device_name: 'Bar TV', device_type: 'tv', display_mode: 'rotation', rotation_screens: ['waitlist', 'high_hand'], rotation_interval: 30, ...extra },
});
const patch = async (row, body) => call(config, { method: 'PATCH', query: { deviceId: 'tv-12-a' }, headers: await staffHeader(row), body });
const del = async (row) => call(config, { method: 'DELETE', query: { deviceId: 'tv-12-a' }, headers: await staffHeader(row) });
const get = async (row) => call(config, { method: 'GET', query: { deviceId: 'tv-12-a' }, headers: await staffHeader(row) });

describe('pairing and changing a TV answers the Displays page roles', () => {
  for (const who of ['dealer', 'cashier', 'security']) {
    it(`restricted: a ${who} session cannot pair a TV`, async () => {
      const res = await pair(S[who]);
      expect(res.statusCode).toBe(403);
      expect(tvs()).toHaveLength(1);
    });

    it(`restricted: a ${who} session cannot re-point or remove a TV`, async () => {
      expect((await patch(S[who], { display_mode: 'waitlist' })).statusCode).toBe(403);
      expect(tvs()[0].display_mode).toBe('rotation');
      expect((await del(S[who])).statusCode).toBe(403);
      expect(tvs()).toHaveLength(1);
    });

    it(`unchanged: a ${who} session still reads a TV's settings (the TV itself does)`, async () => {
      const res = await get(S[who]);
      expect(res.statusCode).toBe(200);
    });
  }

  for (const who of ['brush', 'floor', 'manager']) {
    it(`allowed: a ${who} session pairs and changes a TV as the Displays page does`, async () => {
      expect((await pair(S[who])).statusCode).toBeLessThan(300);
      expect(tvs()).toHaveLength(2);
      expect((await patch(S[who], { display_mode: 'high_hand', rotation_screens: ['waitlist', 'clock'] })).statusCode).toBe(200);
      expect(tvs()[0].display_mode).toBe('high_hand');
      expect(tvs()[0].rotation_screens).toEqual(['waitlist', 'clock']);
    });
  }
});

describe('only the screens that exist are stored', () => {
  for (const [label, extra] of [
    ['an unknown display mode', { display_mode: '../../admin' }],
    ['an unknown device type', { device_type: '<script>' }],
  ]) {
    it(`restricted: pairing with ${label} is refused`, async () => {
      const res = await pair(S.manager, extra);
      expect(res.statusCode).toBe(400);
      expect(tvs()).toHaveLength(1);
    });

    it(`restricted: changing a TV to ${label} is refused`, async () => {
      const res = await patch(S.manager, extra);
      expect(res.statusCode).toBe(400);
      expect(tvs()[0]).toMatchObject({ display_mode: 'rotation', device_type: 'tv' });
    });
  }

  it('restricted: unknown playlist screens are dropped, and a playlist of only unknown screens is refused', async () => {
    expect((await pair(S.manager, { rotation_screens: ['waitlist', 'javascript:alert(1)', 'clock'] })).statusCode).toBeLessThan(300);
    expect(tvs().find((t) => t.device_id === 'tv-12-new').rotation_screens).toEqual(['waitlist', 'clock']);
    expect((await patch(S.manager, { rotation_screens: ['nowhere'] })).statusCode).toBe(400);
    expect(tvs()[0].rotation_screens).toEqual(['waitlist']);
  });

  it('allowed: every mode the Displays page offers is stored, and an emptied playlist stays empty', async () => {
    for (const mode of ['rotation', 'waitlist', 'high_hand', 'promotions', 'clock', 'leaderboard']) {
      expect((await patch(S.floor, { display_mode: mode })).statusCode).toBe(200);
      expect(tvs()[0].display_mode).toBe(mode);
    }
    expect((await patch(S.floor, { rotation_screens: [] })).statusCode).toBe(200);
    expect(tvs()[0].rotation_screens).toEqual([]);
  });
});
