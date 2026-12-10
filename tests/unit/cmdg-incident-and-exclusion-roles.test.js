/**
 * Route audit 2026-12-10 (CMD-G):
 *  - POST /api/incidents/[id]/resolve closed any incident (and sent the whole
 *    report back) for any staff session; GET/PATCH /api/incidents/[id] answer
 *    the Incidents page roles only.
 *  - GET/POST /api/compliance/self-exclusion listed the room's self-excluded
 *    players with reasons and LIFTED an exclusion for any staff session.
 *  - GET /api/responsible-gaming/exclusion sent the registry to any session.
 *  - /api/responsible-gaming/coalition-alerts trusted a group id the room
 *    sets for itself (default `operator-group-<venue id>`), so naming another
 *    room's id read that room's alerts; any staff session could do it.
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

const { default: resolve } = await import(routePath('pages/api/incidents/[id]/resolve.js'));
const { default: selfExclusion } = await import(routePath('pages/api/compliance/self-exclusion.js'));
const { default: registry } = await import(routePath('pages/api/responsible-gaming/exclusion.js'));
const { default: coalition } = await import(routePath('pages/api/responsible-gaming/coalition-alerts.js'));

const S = {
  dealer: staffRow('dealer-a', 12, 'dealer'),
  brush: staffRow('brush-a', 12, 'brush'),
  cashier: staffRow('cash-a', 12, 'cashier'),
  security: staffRow('sec-a', 12, 'security'),
  floor: staffRow('floor-a', 12, 'floor'),
  manager: staffRow('mgr-a', 12, 'manager'),
  owner12: staffRow('own-12', 12, 'owner', { user_id: 'user-owner-a', linked_user_id: 'user-owner-a' }),
  sisterMgr: staffRow('mgr-14', 14, 'manager'),
  owner14: staffRow('own-14', 14, 'owner', { user_id: 'user-owner-a', linked_user_id: 'user-owner-a' }),
  strangerMgr: staffRow('mgr-99', 99, 'manager'),
  owner99: staffRow('own-99', 99, 'owner', { user_id: 'user-owner-z', linked_user_id: 'user-owner-z' }),
};
const PLAYER = '2b2b2b2b-2b2b-4b2b-8b2b-2b2b2b2b2b2b';
const coalitionFor = (venueId, alerts = []) => ({ tc_config: { coalition: { opted_in: true, operator_group_id: `operator-group-${venueId}`, alerts } } });
const ALERT_12 = { id: 'a-12', category: 'collusion', severity: 'high', summary: 'Two regulars soft playing at 5/10', origin_venue_id: 12, status: 'active', created_at: '2026-12-09T10:00:00Z' };

beforeEach(() => {
  resetCmdg({
    commander_staff: Object.values(S),
    commander_subscriptions: [],
    commander_incidents: [{ id: 'inc-1', venue_id: 12, incident_status: 'open', description: 'Player threatened dealer at table 4' }],
    commander_self_exclusions: [{ id: 'ex-1', player_id: PLAYER, venue_id: 12, exclusion_type: 'cooling_off', exclusion_status: 'active', scope: 'venue', reason: 'Gambling problem disclosed', expires_at: '2099-01-01T00:00:00Z', lifted_at: null, created_at: '2026-12-01T00:00:00Z' }],
    commander_members: [],
    commander_audit_logs: [],
    poker_venues: [{ id: 12, name: 'Room 12' }, { id: 14, name: 'Room 14' }, { id: 99, name: 'Room 99' }],
    commander_venue_settings: [
      { venue_id: 12, desk_customization: coalitionFor(12, [ALERT_12]) },
      { venue_id: 14, desk_customization: { tc_config: { coalition: { opted_in: true, operator_group_id: 'operator-group-12', alerts: [] } } } },
      { venue_id: 99, desk_customization: { tc_config: { coalition: { opted_in: true, operator_group_id: 'operator-group-12', alerts: [] } } } },
    ],
  });
});

const exclusion = () => harness.db.tables.commander_self_exclusions[0];

describe('POST /api/incidents/[id]/resolve', () => {
  for (const who of ['dealer', 'brush', 'cashier']) {
    it(`restricted: a ${who} session cannot close an incident or read it back`, async () => {
      const res = await call(resolve, { method: 'POST', query: { id: 'inc-1' }, headers: await staffHeader(S[who]), body: { resolution: 'Closed' } });
      expect(res.statusCode).toBe(403);
      expect(harness.db.tables.commander_incidents[0].incident_status).toBe('open');
      expect(JSON.stringify(res.body)).not.toContain('threatened');
    });
  }
  for (const who of ['security', 'floor', 'manager']) {
    it(`allowed: a ${who} session resolves an incident from the Incidents page`, async () => {
      const res = await call(resolve, { method: 'POST', query: { id: 'inc-1' }, headers: await staffHeader(S[who]), body: { resolution: 'Player Escorted Out' } });
      expect(res.statusCode).toBe(200);
      expect(harness.db.tables.commander_incidents[0].incident_status).toBe('resolved');
    });
  }
});

describe('self-exclusion records answer the Responsible Gaming page roles', () => {
  for (const who of ['dealer', 'brush', 'security', 'cashier', 'floor']) {
    it(`restricted: a ${who} session cannot lift an exclusion or read the reasons`, async () => {
      const lift = await call(selfExclusion, { method: 'POST', headers: await staffHeader(S[who]), body: { venue_id: 12, action: 'clear', player_id: PLAYER } });
      expect(lift.statusCode).toBe(403);
      expect(exclusion().lifted_at).toBeNull();
      const list = await call(selfExclusion, { method: 'GET', query: { venue_id: '12' }, headers: await staffHeader(S[who]) });
      expect(list.statusCode).toBe(403);
      const reg = await call(registry, { method: 'GET', query: { venue_id: '12', status: 'all' }, headers: await staffHeader(S[who]) });
      expect(reg.statusCode).toBe(403);
      expect(JSON.stringify(reg.body)).not.toContain('Gambling problem');
    });
  }

  it('allowed: a manager lists and lifts', async () => {
    const list = await call(selfExclusion, { method: 'GET', query: { venue_id: '12' }, headers: await staffHeader(S.manager) });
    expect(list.statusCode).toBe(200);
    const lift = await call(selfExclusion, { method: 'POST', headers: await staffHeader(S.manager), body: { venue_id: 12, action: 'clear', player_id: PLAYER } });
    expect(lift.statusCode).toBe(200);
    expect(exclusion().lifted_at).not.toBeNull();
  });
});

describe('/api/responsible-gaming/coalition-alerts', () => {
  const read = async (row, venue) => call(coalition, { method: 'GET', query: { venue_id: String(venue) }, headers: await staffHeader(row) });

  it('restricted: a room run by another operator that names this room\'s group id does not get its alerts', async () => {
    const res = await read(S.strangerMgr, 99);
    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('soft playing');
    expect(res.body.data.sister_venue_count).toBe(1);
  });

  it('allowed: a sister room with the same owner in the same group gets them', async () => {
    const res = await read(S.sisterMgr, 14);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.alerts.map((a) => a.id)).toEqual(['a-12']);
  });

  for (const who of ['dealer', 'brush', 'security', 'floor']) {
    it(`restricted: a ${who} session cannot read the alerts or change the opt-in`, async () => {
      expect((await read(S[who], 12)).statusCode).toBe(403);
      const toggle = await call(coalition, { method: 'POST', headers: await staffHeader(S[who]), body: { venue_id: 12, action: 'toggle_opt_in', opted_in: false } });
      expect(toggle.statusCode).toBe(403);
      expect(harness.db.tables.commander_venue_settings[0].desk_customization.tc_config.coalition.opted_in).toBe(true);
    });
  }
});
