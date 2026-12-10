/**
 * Route audit 2026-12-10 (CMD-B), POST /api/squads/[id]/submit: a squad put
 * every member straight onto the room's waitlist without the two checks a
 * player meets joining alone (waitlist/public-join): self-exclusion or a
 * venue ban, and the room's Max Waitlist Size. Submit now calls the same two
 * functions.
 * Real handler, real auth.js, in-memory database.
 * Pre-fix run: CMDB_SUBMIT=<path to the origin/main copy>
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

import { resetWithExtras } from './helpers/cmdbHarness';

const { default: submit } = await import(process.env.CMDB_SUBMIT || '../../pages/api/squads/[id]/submit.js');

const member = (id, player, phone = null) => ({ id, group_id: 'sq-1', player_id: player, member_status: 'active', joined_at: '2026-12-01T00:00:00Z', profiles: { id: player, display_name: `Player ${player}`, phone } });

beforeEach(() => {
  resetWithExtras({
    commander_waitlist_groups: [{ id: 'sq-1', venue_id: 12, leader_id: 'user-lead', game_type: 'nlh', stakes: '1/3', group_status: 'forming', invite_code: 'SECRET1' }],
    commander_waitlist_group_members: [member('gm-1', 'user-lead'), member('gm-2', 'user-two', '5550102'), member('gm-3', 'user-three')],
    commander_waitlist: [],
    commander_self_exclusions: [],
    commander_members: [],
    commander_venue_settings: [{ venue_id: 12 }],
  });
  harness.db.users['token-lead'] = { id: 'user-lead' };
});

const list = () => harness.db.tables.commander_waitlist;
const squad = () => harness.db.tables.commander_waitlist_groups[0];
const send = () => call(submit, { method: 'POST', query: { id: 'sq-1' }, headers: { authorization: 'Bearer token-lead' } });

describe('POST /api/squads/[id]/submit', () => {
  it('restricted: a squad with a self-excluded member is not put on the waitlist', async () => {
    harness.db.tables.commander_self_exclusions.push({ id: 'x-1', player_id: 'user-two', venue_id: 12, exclusion_type: 'self', exclusion_status: 'active', scope: 'venue', lifted_at: null, expires_at: null });
    const res = await send();
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('SQUAD_MEMBER_EXCLUDED');
    expect(JSON.stringify(res.body)).not.toContain('user-two');
    expect(list()).toHaveLength(0);
    expect(squad().group_status).toBe('forming');
  });

  it('restricted: nor one with a member the room has banned', async () => {
    harness.db.tables.commander_members.push({ id: 'm-2', venue_id: 12, phone: '5550102', membership_status: 'banned', notes: null });
    const res = await send();
    expect(res.statusCode).toBe(403);
    expect(list()).toHaveLength(0);
  });

  it('restricted: a squad that would take the list past the room Max Waitlist Size is refused', async () => {
    harness.db.tables.commander_venue_settings[0].max_waitlist_size = 4;
    harness.db.tables.commander_waitlist.push(
      { id: 'w-1', venue_id: 12, status: 'waiting', game_type: 'plo', stakes: '2/5' },
      { id: 'w-2', venue_id: 12, status: 'called', game_type: 'plo', stakes: '2/5' },
    );
    const res = await send();
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('WAITLIST_FULL');
    expect(list()).toHaveLength(2);
  });

  it('allowed: an exclusion at another room does not stop the squad', async () => {
    harness.db.tables.commander_self_exclusions.push({ id: 'x-2', player_id: 'user-two', venue_id: 34, exclusion_type: 'self', exclusion_status: 'active', scope: 'venue', lifted_at: null, expires_at: null });
    const res = await send();
    expect(res.statusCode).toBe(200);
    expect(list()).toHaveLength(3);
  });

  it('allowed: a squad that fits under the cap joins, every member on the list', async () => {
    harness.db.tables.commander_venue_settings[0].max_waitlist_size = 10;
    const res = await send();
    expect(res.statusCode).toBe(200);
    expect(list().map((w) => w.player_id)).toEqual(['user-lead', 'user-two', 'user-three']);
    expect(squad().group_status).toBe('waiting');
  });
});
