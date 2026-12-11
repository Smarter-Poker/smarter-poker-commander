/**
 * 2026-12-08 security wave, fixer C2: F3.6.
 * DELETE /api/waitlist/[id] {self_leave:true} removed a walk-in entry for
 * anyone who knew the entry id. Real handler, real auth.js, Supabase mock.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRes, makeDb, filterValue, staffRows } from '../helpers/c2Harness';

process.env.COMMANDER_STAFF_SESSION_SECRET = 'c2-test-staff-session-secret';
// The server client refuses to run without its service key (never the anon key), so the tests name one.
process.env.SUPABASE_SERVICE_ROLE_KEY = 'c2-test-service-key';

let db = makeDb();
const client = () => ({
  from: (t) => db.client.from(t), rpc: (f, p) => db.client.rpc(f, p), auth: { getUser: (t) => db.client.auth.getUser(t) },
});
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => {}), AuditActions: { WAITLIST_LEAVE: { action: 'waitlist_leave' } } }));

const { signStaffSession, signWaitlistSelfToken } = await import('../../src/lib/commander/auth');
const { default: handler } = await import('../../pages/api/waitlist/[id].js');

const ROOM_A = 12;
const ROOM_B = 34;
const BRUSH_A = { id: 'brush-a', venue_id: ROOM_A, role: 'brush' };
const BRUSH_B = { id: 'brush-b', venue_id: ROOM_B, role: 'brush' };
const header = (row) => ({ 'x-staff-session': JSON.stringify(signStaffSession({ id: row.id, venue_id: row.venue_id, role: row.role })) });
const ENTRIES = {
  'wl-walkin': { id: 'wl-walkin', venue_id: ROOM_A, player_id: null, player_name: 'Walk In', status: 'waiting', game_type: 'NLH', stakes: '1/3', created_at: new Date().toISOString() },
  'wl-account': { id: 'wl-account', venue_id: ROOM_A, player_id: 'user-1', player_name: 'Jordan Lee', status: 'waiting', game_type: 'NLH', stakes: '1/3', created_at: new Date().toISOString() },
};

beforeEach(() => {
  db = makeDb();
  db.on('commander_staff', staffRows([BRUSH_A, BRUSH_B]));
  db.on('commander_waitlist', (calls, op) => {
    const entry = ENTRIES[filterValue(calls, 'eq', 'id')];
    if (op === 'select') return { data: entry || null, error: null };
    if (op === 'update' && entry && filterValue(calls, 'eq', 'status') === entry.status
        && filterValue(calls, 'eq', 'venue_id') === entry.venue_id) return { data: { id: entry.id }, error: null };
    return { data: null, error: null };
  });
});
const del = ({ id, body, headers = {} }) => {
  const res = makeRes();
  return handler({ method: 'DELETE', query: { id }, body, headers, url: `/api/waitlist/${id}` }, res).then(() => res);
};
const removals = () => db.writes('commander_waitlist');

describe('DELETE /api/waitlist/[id] self_leave', () => {
  it('the entry id alone no longer removes a walk-in entry', async () => {
    for (const body of [{ self_leave: true }, { self_leave: true, k: '' }, { self_leave: true, k: 'x'.repeat(32) }, { self_leave: true, k: signWaitlistSelfToken('wl-account') }]) {
      const res = await del({ id: 'wl-walkin', body });
      expect(res.statusCode).toBe(403);
      expect(res.body.error.code).toBe('LINK_REQUIRED');
    }
    expect(removals()).toHaveLength(0);
  });
  it('the holder link capability removes the entry (soft remove)', async () => {
    const res = await del({ id: 'wl-walkin', body: { self_leave: true, k: signWaitlistSelfToken('wl-walkin') } });
    expect(res.statusCode).toBe(200);
    expect(removals()).toHaveLength(1);
    expect(removals()[0].calls[0]).toEqual(['update', { status: 'removed' }]);
  });
  it('an entry that belongs to an account cannot be self-left by capability at all', async () => {
    const res = await del({ id: 'wl-account', body: { self_leave: true, k: signWaitlistSelfToken('wl-account') } });
    expect(res.statusCode).toBe(403);
    expect(removals()).toHaveLength(0);
  });
  it('desk staff of the room remove it; desk staff of another room do not', async () => {
    const other = await del({ id: 'wl-walkin', body: {}, headers: header(BRUSH_B) });
    expect(other.statusCode).toBe(403);
    expect(removals()).toHaveLength(0);
    const own = await del({ id: 'wl-walkin', body: {}, headers: header(BRUSH_A) });
    expect(own.statusCode).toBe(200);
    expect(removals()).toHaveLength(1);
  });
});
