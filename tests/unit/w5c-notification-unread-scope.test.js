/**
 * Security wave 5 (2026-12-09), the notification unread family
 * (/api/notifications/my, /mark-all-read, /[id]): a staff session's unread
 * count included every row of the room addressed to ONE player or account (a
 * waitlist call, a dealer booking request, a composer message), mark-all-read
 * cleared those people's unread badges, and staff could mark a player's
 * message read. The room's unread state is now the room's own rows
 * (player_id null); a row addressed to a person is that person's to read.
 * Real handlers, real auth.js, in-memory database.
 * Pre-fix run: W5C_NOTIF_MY / W5C_NOTIF_ALL / W5C_NOTIF_ID=<origin/main copies>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: my } = await import(process.env.W5C_NOTIF_MY || '../../pages/api/notifications/my.js');
const { default: markAll } = await import(process.env.W5C_NOTIF_ALL || '../../pages/api/notifications/mark-all-read.js');
const { default: byId } = await import(process.env.W5C_NOTIF_ID || '../../pages/api/notifications/[id].js');

const MANAGER_A = staffRow('mgr-a', 12, 'manager');
const PLAYER = { id: 'player-1', email: 'p@example.invalid' };

beforeEach(() => {
  const db = harness.reset({
    commander_staff: [MANAGER_A],
    commander_notifications: [
      { id: 'n-room', venue_id: 12, player_id: null, title: 'Table 4 Needs A Dealer', read_at: null, channel: 'in_app' },
      { id: 'n-player', venue_id: 12, player_id: 'player-1', title: 'Your Seat Is Ready', read_at: null, channel: 'in_app' },
      { id: 'n-dealer', venue_id: 12, player_id: 'dealer-9', title: 'New Booking Request', read_at: null, channel: 'in_app' },
      { id: 'n-other-room', venue_id: 34, player_id: null, title: 'Other Room', read_at: null, channel: 'in_app' },
    ],
  });
  db.users['player-token'] = PLAYER;
});

const row = (id) => harness.db.tables.commander_notifications.find((n) => n.id === id);

describe('GET /api/notifications/my', () => {
  it('restricted: the room\'s unread count holds only the room\'s own rows', async () => {
    const res = await call(my, { headers: await staffHeader(MANAGER_A) });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.scope).toBe('venue');
    expect(res.body.data.unread_count).toBe(1);
  });

  it('restricted: the room\'s unread filter lists only the room\'s own rows', async () => {
    const res = await call(my, { query: { unread_only: 'true' }, headers: await staffHeader(MANAGER_A) });
    expect(res.body.data.notifications.map((n) => n.id)).toEqual(['n-room']);
  });

  it('legitimate: the room still sees the messages it sent in its list', async () => {
    const res = await call(my, { headers: await staffHeader(MANAGER_A) });
    expect(res.body.data.notifications.map((n) => n.id).sort()).toEqual(['n-dealer', 'n-player', 'n-room']);
  });

  it('legitimate: a player sees and counts their own rows', async () => {
    const res = await call(my, { headers: { authorization: 'Bearer player-token' } });
    expect(res.body.data.scope).toBe('personal');
    expect(res.body.data.unread_count).toBe(1);
    expect(res.body.data.notifications.map((n) => n.id)).toEqual(['n-player']);
  });
});

describe('POST /api/notifications/mark-all-read', () => {
  it('restricted: the room marking all read leaves players\' messages unread', async () => {
    const res = await call(markAll, { method: 'POST', headers: await staffHeader(MANAGER_A) });
    expect(res.statusCode).toBe(200);
    expect(row('n-room').read_at).toBeTruthy();
    expect(row('n-player').read_at).toBeNull();
    expect(row('n-dealer').read_at).toBeNull();
    expect(row('n-other-room').read_at).toBeNull();
  });

  it('legitimate: a player marks their own rows read', async () => {
    await call(markAll, { method: 'POST', headers: { authorization: 'Bearer player-token' } });
    expect(row('n-player').read_at).toBeTruthy();
    expect(row('n-room').read_at).toBeNull();
  });
});

describe('PATCH /api/notifications/[id]', () => {
  it('restricted: room staff cannot mark a player\'s message read', async () => {
    const res = await call(byId, { method: 'PATCH', query: { id: 'n-player' }, body: {}, headers: await staffHeader(MANAGER_A) });
    expect(res.statusCode).toBe(403);
    expect(row('n-player').read_at).toBeNull();
  });

  it('legitimate: room staff mark the room\'s row read, and the player marks their own', async () => {
    expect((await call(byId, { method: 'PATCH', query: { id: 'n-room' }, body: {}, headers: await staffHeader(MANAGER_A) })).statusCode).toBe(200);
    expect(row('n-room').read_at).toBeTruthy();
    expect((await call(byId, { method: 'PATCH', query: { id: 'n-player' }, body: {}, headers: { authorization: 'Bearer player-token' } })).statusCode).toBe(200);
    expect(row('n-player').read_at).toBeTruthy();
  });

  it('legitimate: room staff may still retract a message the room sent', async () => {
    const res = await call(byId, { method: 'DELETE', query: { id: 'n-player' }, headers: await staffHeader(MANAGER_A) });
    expect(res.statusCode).toBe(200);
    expect(row('n-player')).toBeUndefined();
  });
});

describe('PATCH /api/notifications/[id] read_at is set by the server', () => {
  it('restricted: a caller-supplied read_at is never stored', async () => {
    const before = Date.now();
    const res = await call(byId, { method: 'PATCH', query: { id: 'n-room' }, body: { read_at: '1999-01-01T00:00:00Z' }, headers: await staffHeader(MANAGER_A) });
    expect(res.statusCode).toBe(200);
    const stored = row('n-room').read_at;
    expect(stored).not.toBe('1999-01-01T00:00:00Z');
    expect(new Date(stored).getTime()).toBeGreaterThanOrEqual(before - 1000);
    const junk = await call(byId, { method: 'PATCH', query: { id: 'n-room' }, body: { read_at: 'not-a-date' }, headers: await staffHeader(MANAGER_A) });
    expect(junk.statusCode).toBe(200);
    expect(row('n-room').read_at).not.toBe('not-a-date');
  });

  it('legitimate: marking unread sets null, for the addressee only', async () => {
    await call(byId, { method: 'PATCH', query: { id: 'n-player' }, body: {}, headers: { authorization: 'Bearer player-token' } });
    expect(row('n-player').read_at).toBeTruthy();
    const res = await call(byId, { method: 'PATCH', query: { id: 'n-player' }, body: { read: false }, headers: { authorization: 'Bearer player-token' } });
    expect(res.statusCode).toBe(200);
    expect(row('n-player').read_at).toBeNull();
    await call(byId, { method: 'PATCH', query: { id: 'n-player' }, body: {}, headers: { authorization: 'Bearer player-token' } });
    await call(byId, { method: 'PATCH', query: { id: 'n-player' }, body: { read_at: null }, headers: { authorization: 'Bearer player-token' } });
    expect(row('n-player').read_at).toBeNull();
    const staffTry = await call(byId, { method: 'PATCH', query: { id: 'n-player' }, body: { read: false }, headers: await staffHeader(MANAGER_A) });
    expect(staffTry.statusCode).toBe(403);
  });
});
