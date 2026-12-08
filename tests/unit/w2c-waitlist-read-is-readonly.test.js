/**
 * Wave 2 (2026-12-08): two public GETs ran the arrival-hold sweep, a write to
 * every overdue entry of the room, for any caller:
 *   GET /api/waitlist/venue/[venueId]   (the public waiting list)
 *   GET /api/waitlist/[id]              (anyone holding an entry id)
 * A reader with no authority over the room now gets the same answer computed
 * without a write. Real handlers, real auth.js, in-memory database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({ createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => {}), AuditActions: {} }));
vi.mock('../../src/lib/commander/waitEstimate', async (orig) => ({ ...(await orig()), estimateWaitMinutes: () => 10, venueMinutesPerPosition: async () => 10 }));

const { default: venueList } = await import(process.env.W2C_WL_VENUE || '../../pages/api/waitlist/venue/[venueId].js');
const { default: entry } = await import(process.env.W2C_WL_ID || '../../pages/api/waitlist/[id].js');

const BRUSH_A = staffRow('brush-a', 12, 'brush');
const BRUSH_B = staffRow('brush-b', 34, 'brush');
const minutesAgo = (m) => new Date(Date.now() - m * 60000).toISOString();
const row = (id) => harness.db.tables.commander_waitlist.find((r) => r.id === id);
const waitlistWrites = () => harness.db.writes.filter((w) => w.table === 'commander_waitlist');

beforeEach(() => {
  harness.reset({
    commander_staff: [BRUSH_A, BRUSH_B],
    poker_venues: [{ id: 12, is_active: true }],
    commander_venue_settings: [{ venue_id: 12, desk_customization: {}, call_timeout_minutes: 10 }],
    commander_waitlist: [
      { id: 'overdue', venue_id: 12, game_type: 'NLH', stakes: '1/3', status: 'waiting', signup_method: 'phone', notes: null, checked_in_at: null, created_at: minutesAgo(90), player_name: 'Olive Overdue', player_id: 'user-overdue', position: 1 },
      { id: 'walkin', venue_id: 12, game_type: 'NLH', stakes: '1/3', status: 'waiting', signup_method: 'walk_in', notes: null, checked_in_at: null, created_at: minutesAgo(90), player_name: 'Wally Walkin', player_id: null, position: 2 },
      { id: 'fresh', venue_id: 12, game_type: 'NLH', stakes: '1/3', status: 'waiting', signup_method: 'phone', notes: null, checked_in_at: null, created_at: minutesAgo(5), player_name: 'Fran Fresh', player_id: null, position: 3 },
    ],
  });
  harness.db.users['token-overdue'] = { id: 'user-overdue' };
});

const aliases = (res) => res.body.data.waitlists.flatMap((w) => w.players.map((p) => p.alias));

describe('GET /api/waitlist/venue/[venueId]', () => {
  it('restricted: an anonymous read writes nothing', async () => {
    const res = await call(venueList, { query: { venueId: '12' } });
    expect(res.statusCode).toBe(200);
    expect(waitlistWrites()).toEqual([]);
    expect(row('overdue').status).toBe('waiting');
  });

  it('restricted: staff of another room read as a stranger and write nothing', async () => {
    const res = await call(venueList, { query: { venueId: '12' }, headers: await staffHeader(BRUSH_B) });
    expect(res.statusCode).toBe(200);
    expect(waitlistWrites()).toEqual([]);
  });

  it('legitimate: the anonymous list still leaves out the overdue hold and keeps the rest', async () => {
    const res = await call(venueList, { query: { venueId: '12' } });
    expect(aliases(res)).toEqual(['Wally W.', 'Fran F.']);
    expect(res.body.data.waitlists[0].count).toBe(2);
    expect(JSON.stringify(res.body)).not.toContain('notes');
    expect(JSON.stringify(res.body)).not.toContain('checked_in_at');
  });

  it('legitimate: the room\'s own staff read still stores the expiry', async () => {
    const res = await call(venueList, { query: { venueId: '12' }, headers: await staffHeader(BRUSH_A) });
    expect(res.statusCode).toBe(200);
    expect(row('overdue').status).toBe('passed');
    expect(aliases(res)).toEqual(['Wally W.', 'Fran F.']);
  });
});

describe('GET /api/waitlist/[id]', () => {
  it('restricted: a stranger with an entry id writes nothing to the room\'s list', async () => {
    const res = await call(entry, { query: { id: 'walkin' } });
    expect(res.statusCode).toBe(200);
    expect(waitlistWrites()).toEqual([]);
    expect(row('overdue').status).toBe('waiting');
  });

  it('legitimate: a stranger still sees an overdue hold as passed', async () => {
    const res = await call(entry, { query: { id: 'overdue' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.status).toBe('passed');
    expect(res.body.data.hold_expired).toBe(true);
    expect(waitlistWrites()).toEqual([]);
  });

  it('legitimate: a stranger sees a live hold with its expiry time', async () => {
    const res = await call(entry, { query: { id: 'fresh' } });
    expect(res.body.data.status).toBe('waiting');
    expect(typeof res.body.data.hold_expires_at).toBe('string');
  });

  it('legitimate: the entry\'s own signed-in holder and the room\'s staff still store the expiry', async () => {
    const own = await call(entry, { query: { id: 'overdue' }, headers: { authorization: 'Bearer token-overdue' } });
    expect(own.body.data.status).toBe('passed');
    expect(row('overdue').status).toBe('passed');
    harness.db.tables.commander_waitlist.find((r) => r.id === 'overdue').status = 'waiting';
    const staff = await call(entry, { query: { id: 'walkin' }, headers: await staffHeader(BRUSH_A) });
    expect(staff.statusCode).toBe(200);
    expect(row('overdue').status).toBe('passed');
  });
});
