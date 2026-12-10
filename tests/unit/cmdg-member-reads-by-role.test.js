/**
 * Route audit 2026-12-10 (CMD-G). Four member reads answered every staff
 * session of the room:
 *  - GET /api/members/search (the command palette on every page) sent each
 *    match's phone, email, comp and prepaid time balances, card QR code and
 *    self-exclusion reason;
 *  - GET/POST /api/members/loyalty-sync (the loyalty card on a member's page)
 *    read comp balances and stored online points;
 *  - GET /api/responsible-gaming/check/[playerId] (Responsible Gaming and a
 *    member's page) sent a player's limits and spend, and its spend figures
 *    added up buy-ins from every room the player visited;
 *  - GET /api/notifications/my sent the room's whole message log, texts to
 *    named players included, to any session.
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

const { default: search } = await import(routePath('pages/api/members/search.js'));
const { default: loyalty } = await import(routePath('pages/api/members/loyalty-sync.js'));
const { default: rgCheck } = await import(routePath('pages/api/responsible-gaming/check/[playerId].js'));
const { default: myNotes } = await import(routePath('pages/api/notifications/my.js'));

const S = {
  dealer: staffRow('dealer-a', 12, 'dealer'),
  security: staffRow('sec-a', 12, 'security'),
  brush: staffRow('brush-a', 12, 'brush'),
  cashier: staffRow('cash-a', 12, 'cashier'),
  floor: staffRow('floor-a', 12, 'floor'),
  manager: staffRow('mgr-a', 12, 'manager'),
};
const MEMBER = {
  id: 'm-1', venue_id: 12, first_name: 'Ada', last_name: 'Lovelace', phone: '5551234567', email: 'ada@example.invalid',
  comp_balance: 420, time_balance_minutes: 600, member_number: 'A100', membership_tier: 'gold', membership_status: 'active',
  qr_code: 'QR-SECRET-1', last_visit: '2026-12-09T10:00:00Z',
};
const ago = (h) => new Date(Date.now() - h * 3600 * 1000).toISOString();

beforeEach(() => {
  resetCmdg({
    commander_staff: Object.values(S),
    commander_members: [{ ...MEMBER }],
    commander_self_exclusions: [],
    commander_spending_limits: [{ id: 'lim-1', player_id: 'm-1', enabled: true, daily_limit: 100000 }],
    commander_player_sessions: [
      { id: 's-own', player_id: 'm-1', venue_id: 12, total_buyin: 200, check_in_at: ago(2), check_out_at: null, total_time_minutes: 60 },
      { id: 's-other', player_id: 'm-1', venue_id: 99, total_buyin: 5000, check_in_at: ago(3), check_out_at: null, total_time_minutes: 120 },
    ],
    commander_cash_transactions: [],
    commander_notifications: [
      { id: 'n-room', venue_id: 12, player_id: null, notification_type: 'announcement', message: 'Room Opens At Noon', read_at: null, created_at: ago(1) },
      { id: 'n-player', venue_id: 12, player_id: 'player-9', notification_type: 'sms', message: 'Ada, your seat at 2/5 is ready', read_at: null, created_at: ago(1) },
    ],
    commander_venues: [{ id: 12, name: 'Room 12' }],
    poker_venues: [{ id: 12, name: 'Room 12' }],
    commander_tournament_entries: [],
    commander_audit_logs: [],
  });
});

const doSearch = async (row) => call(search, { method: 'GET', query: { q: '555123', venue_id: '12' }, headers: await staffHeader(row) });
const loyaltyGet = async (row) => call(loyalty, { method: 'GET', query: { memberId: 'm-1' }, headers: await staffHeader(row) });
const loyaltyPost = async (row) => call(loyalty, { method: 'POST', headers: await staffHeader(row), body: { member_id: 'm-1', action: 'sync', online_points: 999999 } });
const check = async (row) => call(rgCheck, { method: 'GET', query: { playerId: 'm-1', venue_id: '12' }, headers: await staffHeader(row) });
const notes = async (row) => call(myNotes, { method: 'GET', query: {}, headers: await staffHeader(row) });

describe('GET /api/members/search sends contact and balance fields only to the member desk roles', () => {
  for (const who of ['dealer', 'security', 'brush']) {
    it(`restricted: a ${who} session gets the name and member number, not phone, email, balances or card code`, async () => {
      const res = await doSearch(S[who]);
      expect(res.statusCode).toBe(200);
      const row = res.body.data.find((r) => r.id === 'm-1');
      expect(row).toMatchObject({ first_name: 'Ada', member_number: 'A100', is_excluded: false });
      for (const field of ['phone', 'email', 'comp_balance', 'time_balance_minutes', 'qr_code', 'exclusion_reason']) {
        expect(row).not.toHaveProperty(field);
      }
    });
  }

  for (const who of ['cashier', 'floor', 'manager']) {
    it(`allowed: a ${who} session gets the whole row`, async () => {
      const row = (await doSearch(S[who])).body.data.find((r) => r.id === 'm-1');
      expect(row).toMatchObject({ phone: '555-123-4567', email: 'ada@example.invalid', comp_balance: 420, qr_code: 'QR-SECRET-1' });
    });
  }
});

describe('/api/members/loyalty-sync answers the roles that open a member page', () => {
  for (const who of ['dealer', 'security', 'brush']) {
    it(`restricted: a ${who} session cannot read or store a member's loyalty`, async () => {
      const read = await loyaltyGet(S[who]);
      expect(read.statusCode).toBe(403);
      expect(JSON.stringify(read.body)).not.toContain('420');
      expect((await loyaltyPost(S[who])).statusCode).toBe(403);
      expect(harness.db.writes.filter((w) => w.op !== 'select')).toEqual([]);
    });
  }

  for (const who of ['cashier', 'floor', 'manager']) {
    it(`allowed: a ${who} session reads the loyalty card`, async () => {
      const res = await loyaltyGet(S[who]);
      expect(res.statusCode).toBe(200);
      expect(res.body.data.comp_balance).toBe(420);
    });
  }
});

describe('GET /api/responsible-gaming/check/[playerId]', () => {
  for (const who of ['dealer', 'security', 'brush']) {
    it(`restricted: a ${who} session gets no limits or spend`, async () => {
      const res = await check(S[who]);
      expect(res.statusCode).toBe(403);
      expect(JSON.stringify(res.body)).not.toContain('100000');
    });
  }

  it('restricted: the spend figures are this room\'s only; another room\'s buy-ins are not sent', async () => {
    const res = await check(S.manager);
    expect(res.statusCode).toBe(200);
    const spending = res.body.data.spending;
    expect(spending.daily_total).toBe(200);
    expect(spending.weekly_total).toBe(200);
    expect(spending.monthly_total).toBe(200);
    expect(spending.daily_hours).toBe(1);
    expect(JSON.stringify(res.body)).not.toContain('5200');
  });

  it('restricted: the verdict still follows the player across rooms while the figure sent stays this room\'s', async () => {
    harness.db.tables.commander_spending_limits[0].daily_limit = 1000;
    const res = await check(S.cashier);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.limit_reached).toBe(true);
    expect(res.body.data.can_play).toBe(false);
    expect(res.body.data.spending.daily_total).toBe(200);
  });
});

describe('GET /api/notifications/my, staff scope', () => {
  for (const who of ['dealer', 'security', 'brush', 'cashier']) {
    it(`restricted: a ${who} session gets the room's own notices, not texts sent to players`, async () => {
      const res = await notes(S[who]);
      expect(res.statusCode).toBe(200);
      const ids = res.body.data.notifications.map((n) => n.id);
      expect(ids).toEqual(['n-room']);
      expect(JSON.stringify(res.body)).not.toContain('your seat');
    });
  }

  for (const who of ['floor', 'manager']) {
    it(`allowed: a ${who} session (Send Notifications) reads the room's whole log`, async () => {
      const ids = (await notes(S[who])).body.data.notifications.map((n) => n.id).sort();
      expect(ids).toEqual(['n-player', 'n-room']);
    });
  }

  it('allowed: a brush granted Send Notifications on the Staff page reads the whole log', async () => {
    harness.db.tables.commander_staff.find((s) => s.id === 'brush-a').permissions = { send_notifications: true };
    const ids = (await notes(S.brush)).body.data.notifications.map((n) => n.id).sort();
    expect(ids).toEqual(['n-player', 'n-room']);
  });
});
