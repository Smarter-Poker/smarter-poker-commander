/**
 * Route audit 2026-12-10 (Critical), PATCH /api/profile: the handler wrote
 * the request body to the caller's `profiles` row with the service role.
 * `profiles` is the platform account table and its guard triggers stand aside
 * for the service role, so one request from any signed-in player could set
 * role, is_admin, is_vip, diamonds, kyc_status, phone_verified and the rest on
 * their own account. `preferences` was spread after `player_id`, so a request
 * could also overwrite another player's preferences row.
 *
 * Now: only the fields the profile screens send are accepted, and the write
 * is made as the caller (their token), so the database applies row-level
 * security and its own guards.
 * Real handler, in-memory database.
 * Pre-fix run: CMDA_PROFILE=<path to the origin/main copy> npx vitest run <this file>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call } from './helpers/w2cHarness';

// Every table write is tagged with the client that made it.
const writers = [];
function tagged(label) {
  return new Proxy({}, {
    get: (_t, prop) => {
      if (prop !== 'from') return harness.db.client[prop];
      return (name) => {
        const b = harness.db.client.from(name);
        for (const op of ['update', 'upsert', 'insert', 'delete']) {
          const base = b[op];
          b[op] = (...a) => { writers.push({ by: label, table: name, op }); return base(...a); };
        }
        return b;
      };
    },
  });
}

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => tagged('service') }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => tagged('service') }));
vi.mock('../../src/lib/home-games/rpcBridge', () => ({ getUserScopedClient: (token) => tagged(`caller:${token}`) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: profile } = await import(process.env.CMDA_PROFILE || '../../pages/api/profile/index.js');

const ME = {
  id: 'user-me', display_name: 'Pat', email: 'pat@example.test', phone: '5550100', bio: null, avatar_url: null, settings: {},
  role: 'player', is_admin: false, is_vip: false, diamonds: 10, kyc_status: 'none', phone_verified: false, access_tier: 'free',
};
const OTHER_PREFS = { id: 'pref-other', player_id: 'user-other', preferred_games: ['plo'], notes: 'theirs' };

beforeEach(() => {
  writers.length = 0;
  harness.reset({
    profiles: [{ ...ME }],
    commander_player_preferences: [{ ...OTHER_PREFS }],
  });
  harness.db.users['token-me'] = { id: 'user-me' };
});

const me = () => harness.db.tables.profiles[0];
const patch = (body, token = 'token-me') => call(profile, { method: 'PATCH', headers: { authorization: `Bearer ${token}` }, body });

describe('PATCH /api/profile', () => {
  it('restricted: a player cannot make themselves an admin, a VIP, verified or rich', async () => {
    const res = await patch({ role: 'admin', is_admin: true, is_vip: true, diamonds: 999999, kyc_status: 'approved', phone_verified: true, access_tier: 'full' });
    expect(res.statusCode).toBe(400);
    expect(me()).toEqual(ME);
    expect(writers).toHaveLength(0);
  });

  it('restricted: one privileged field among ordinary ones refuses the whole request', async () => {
    const res = await patch({ display_name: 'Pat Two', is_admin: true });
    expect(res.statusCode).toBe(400);
    expect(me().display_name).toBe('Pat');
    expect(me().is_admin).toBe(false);
  });

  it('restricted: preferences cannot name another player\'s row', async () => {
    const res = await patch({ preferences: { player_id: 'user-other', notes: 'overwritten' } });
    expect(res.statusCode).toBe(400);
    expect(harness.db.tables.commander_player_preferences).toEqual([OTHER_PREFS]);
  });

  it('restricted: the profile row is never written with the service role', async () => {
    const res = await patch({ display_name: 'Pat Two', settings: { notifications_sms: true }, preferences: { notes: 'mine' } });
    expect(res.statusCode).toBe(200);
    expect(writers.length).toBeGreaterThan(0);
    expect(writers.every((w) => w.by === 'caller:token-me')).toBe(true);
  });

  it('restricted: a request with no valid sign-in changes nothing', async () => {
    const res = await patch({ display_name: 'Nobody' }, 'token-unknown');
    expect(res.statusCode).toBe(401);
    expect(me().display_name).toBe('Pat');
  });

  it('allowed: the profile edit screen saves its five fields', async () => {
    const res = await patch({ display_name: 'Pat Player', email: 'pat2@example.test', phone: '5550199', bio: 'Plays 1/3', avatar_url: 'https://example.test/a.png' });
    expect(res.statusCode).toBe(200);
    expect(me()).toMatchObject({ display_name: 'Pat Player', email: 'pat2@example.test', phone: '5550199', bio: 'Plays 1/3', avatar_url: 'https://example.test/a.png' });
    expect(me().role).toBe('player');
  });

  it('allowed: the settings screen saves its settings object, and preferences save on the caller\'s own row', async () => {
    const res = await patch({ settings: { notifications_push: false, display_compact_mode: true }, preferences: { preferred_games: ['nlh'], auto_join_waitlist: true } });
    expect(res.statusCode).toBe(200);
    expect(me().settings).toEqual({ notifications_push: false, display_compact_mode: true });
    const mine = harness.db.tables.commander_player_preferences.find((p) => p.player_id === 'user-me');
    expect(mine).toMatchObject({ preferred_games: ['nlh'], auto_join_waitlist: true });
    expect(harness.db.tables.commander_player_preferences.find((p) => p.player_id === 'user-other')).toEqual(OTHER_PREFS);
  });
});
