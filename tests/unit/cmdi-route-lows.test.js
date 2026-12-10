/**
 * Route audit 2026-12-10 (CMD-I), the Lows CMD-H left with a safe rule:
 *  - seat-preferences: commander_seat_preferences.venue_id is an integer, but
 *    the route sent every non-uuid room id to the shared venue_id-null row,
 *    so every room the player visited overwrote one set of notes.
 *  - qr-scan GET: returned scanners' IP addresses and browser strings.
 *  - high-hands/[id] plain edit: rewrote a paid hand (winner, prize, and the
 *    notes that carry the [PAID] marker).
 *  - leaderboards/[id]/entries GET: member names and photos were looked up
 *    across every room.
 * Pre-fix run: CMDI_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdi, routePath } from './helpers/cmdiHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: seatPrefs } = await import(routePath('pages/api/seat-preferences.js'));
const { default: qrScan } = await import(routePath('pages/api/qr-scan.js'));
const { default: highHand } = await import(routePath('pages/api/high-hands/[id].js'));
const { default: entries } = await import(routePath('pages/api/leaderboards/[id]/entries.js'));

const FLOOR_12 = staffRow('floor-12', 12, 'floor');
const FLOOR_13 = staffRow('floor-13', 13, 'floor');
const PLAYER = '88888888-8888-4888-8888-888888888888';

beforeEach(() => {
  resetCmdi({
    commander_staff: [FLOOR_12, FLOOR_13],
    commander_waitlist: [
      { id: 'w-12', venue_id: 12, player_id: PLAYER },
      { id: 'w-13', venue_id: 13, player_id: PLAYER },
    ],
    commander_player_sessions: [],
    commander_seat_preferences: [],
    qr_code_scans: [{ id: 1, venue_id: 12, scanned_by: null, scan_type: 'check-in', ip_address: '198.51.100.7', user_agent: 'Mozilla', scanned_at: new Date().toISOString() }],
    commander_high_hands: [{ id: 'hh-1', venue_id: 12, player_name: 'Winner', prize_amount: 500, status: 'paid', paid_at: new Date().toISOString(), notes: 'Quads [PAID $500]' }],
    commander_leaderboards: [{ id: 'lb-1', venue_id: 12 }],
    commander_leaderboard_entries: [{ id: 'e-1', leaderboard_id: 'lb-1', member_id: 'mem-x', player_name: 'Board Name', rank: 1, score: 10 }],
    commander_members: [{ id: 'mem-x', venue_id: 99, first_name: 'Other', last_name: 'Room', photo_url: 'https://example.com/p.jpg' }],
  }, { commander_seat_preferences: ['player_id', 'venue_id'] });
});

describe('seat-preferences', () => {
  it("restricted: one room's save does not overwrite another room's notes", async () => {
    await call(seatPrefs, { method: 'POST', headers: await staffHeader(FLOOR_12), body: { player_id: PLAYER, venue_id: 12, notes: 'Room 12 Note' } });
    await call(seatPrefs, { method: 'POST', headers: await staffHeader(FLOOR_13), body: { player_id: PLAYER, venue_id: 13, notes: 'Room 13 Note' } });
    const res = await call(seatPrefs, { method: 'GET', headers: await staffHeader(FLOOR_12), query: { player_id: PLAYER, venue_id: '12' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.preferences.notes).toBe('Room 12 Note');
    expect(harness.db.tables.commander_seat_preferences.map((r) => r.venue_id).sort()).toEqual([12, 13]);
  });
});

describe('qr-scan GET', () => {
  it("restricted: the list carries no scanner IP or browser string", async () => {
    const res = await call(qrScan, { method: 'GET', headers: await staffHeader(FLOOR_12), query: { venue_id: '12' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.scans).toHaveLength(1);
    expect(res.body.scans[0].ip_address).toBeUndefined();
    expect(res.body.scans[0].user_agent).toBeUndefined();
  });
});

describe('high-hands/[id] edit', () => {
  it('restricted: a paid hand is not rewritten', async () => {
    const res = await call(highHand, { method: 'PATCH', headers: await staffHeader(FLOOR_12), query: { id: 'hh-1' }, body: { player_name: 'Someone Else', prize_amount: 5000, hand_description: 'Quads' } });
    expect(res.statusCode).toBe(409);
    const row = harness.db.tables.commander_high_hands[0];
    expect(row.player_name).toBe('Winner');
    expect(row.notes).toContain('[PAID');
  });
});

describe('leaderboards/[id]/entries GET', () => {
  it("restricted: another room's member does not name this board's row", async () => {
    const res = await call(entries, { method: 'GET', headers: await staffHeader(FLOOR_12), query: { id: 'lb-1' } });
    expect(res.statusCode).toBe(200);
    const row = res.body.entries[0];
    expect(row.player_name).toBe('Board Name');
    expect(row.photo_url).toBeNull();
  });
});
