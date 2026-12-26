/**
 * Route audit 2026-12-10, DELETE /api/responsible-gaming/exclusion (player
 * path): the lift only asked whose account the row was on. A player the room
 * had banned (venue_ban), or put on a staff cooling-off, could lift it
 * themselves once the row was seven days old. A player now lifts only an
 * exclusion they placed on themselves; what the room placed is lifted by the
 * room (manager session).
 * Real handler, real auth.js, in-memory database.
 * Pre-fix run: CMDA_EXCL=<path to the origin/main copy> npx vitest run <this file>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

const { default: exclusion } = await import(process.env.CMDA_EXCL || '../../pages/api/responsible-gaming/exclusion.js');

const DAYS = 86400000;
const old = new Date(Date.now() - 30 * DAYS).toISOString();
const fresh = new Date(Date.now() - 2 * DAYS).toISOString();
const yesterday = new Date(Date.now() - 1 * DAYS).toISOString();
const row = (id, type, extra = {}) => ({
  id, player_id: 'user-me', exclusion_type: type, scope: 'venue', venue_id: 12, exclusion_status: 'active',
  lifted_at: null, created_at: old, expires_at: null, ...extra,
});

beforeEach(() => {
  harness.reset({
    commander_self_exclusions: [
      row('ex-ban', 'venue_ban'),
      row('ex-cool', 'cooling_off'),
      row('ex-self', 'self', { expires_at: yesterday }),
      row('ex-self-perm', 'self', { expires_at: null }),
      row('ex-self-new', 'self', { created_at: fresh, expires_at: yesterday }),
      row('ex-other', 'self', { player_id: 'user-other', expires_at: yesterday }),
    ],
    commander_audit_logs: [],
  });
  harness.db.users['token-me'] = { id: 'user-me' };
});

const stored = (id) => harness.db.tables.commander_self_exclusions.find((r) => r.id === id);
const lift = (id) => call(exclusion, { method: 'DELETE', headers: { authorization: 'Bearer token-me' }, body: { exclusion_id: id } });

describe('DELETE /api/responsible-gaming/exclusion as the player', () => {
  it('restricted: a banned player cannot lift the room\'s ban', async () => {
    const res = await lift('ex-ban');
    expect(res.statusCode).toBe(403);
    expect(stored('ex-ban').lifted_at).toBeNull();
    expect(stored('ex-ban').exclusion_status).toBe('active');
  });

  it('restricted: a staff-placed cooling-off cannot be lifted by the player', async () => {
    const res = await lift('ex-cool');
    expect(res.statusCode).toBe(403);
    expect(stored('ex-cool').lifted_at).toBeNull();
  });

  it('unchanged: another player\'s exclusion is not found, and the cooling week still applies', async () => {
    expect((await lift('ex-other')).statusCode).toBe(404);
    const res = await lift('ex-self-new');
    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('COOLING_PERIOD');
  });

  it('allowed: a player lifts their own timed self-exclusion after the cooling week, while permanent expires_at: null stays non-liftable', async () => {
    const permRes = await lift('ex-self-perm');
    expect(permRes.statusCode).toBe(403);
    expect(stored('ex-self-perm').exclusion_status).toBe('active');
    expect(stored('ex-self-perm').lifted_at).toBeNull();

    const res = await lift('ex-self');
    expect(res.statusCode).toBe(200);
    expect(stored('ex-self').exclusion_status).toBe('lifted');
    expect(stored('ex-self').lifted_by).toBe('user-me');
  });
});
