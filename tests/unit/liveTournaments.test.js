/**
 * Which tournaments the cage sees as live (2026-12-24), and the endpoint that
 * answers it: the real handler and auth.js over the in-memory database.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: handler } = await import('../../pages/api/tournaments/live-today.js');
const { buyBack, isLiveToday, liveTournamentRow, liveTournamentRows, liveTournamentStatus, rebuyIsOpen } = await import('../../src/lib/commander/liveTournaments.js');
const { rosterPlayer, rosterRows } = await import('../../src/lib/commander/eventRosterRules.js');

const HOUR = 3600000;
const day = { dayStart: Date.parse('2026-12-24T06:00:00Z'), dayEnd: Date.parse('2026-12-25T06:00:00Z') };
const at = (hours) => new Date(day.dayStart + hours * HOUR).toISOString();
const ev = (over) => ({ id: 't', name: 'Nightly', status: 'registration', scheduled_start: at(18), buyin_amount: 100, buyin_fee: 20, ...over });
const levels = [{ level: 1 }, { level: 2 }, { is_break: true }, { level: 3 }, { level: 4 }];

describe('live today', () => {
  it.each([
    ['starts later today', ev(), true],
    ['starts tomorrow', ev({ scheduled_start: at(30) }), false],
    ['registration left open since two days ago', ev({ scheduled_start: at(-40) }), false],
    ['has no start time', ev({ scheduled_start: null }), false],
    ['in play since last night', ev({ status: 'running', actual_start: at(-6) }), true],
    ['paused and forgotten two days ago', ev({ status: 'paused', actual_start: at(-37), scheduled_start: at(-37) }), false],
    ['multi-day, day two', ev({ status: 'running', is_multi_day: true, actual_start: at(-30) }), true],
    ['multi-day, bagged until tomorrow', ev({ status: 'paused', is_multi_day: true, actual_start: at(-30), resume_time: at(40) }), false],
    ['multi-day, resumes today', ev({ status: 'paused', is_multi_day: true, actual_start: at(-30), resume_time: at(12) }), true],
    ['cancelled', ev({ status: 'cancelled' }), false],
  ])('%s', (_name, t, live) => { expect(isLiveToday(t, day)).toBe(live); });

  it('puts events in play first, and keeps a finished one only while a prize is owed', () => {
    const paid = { payout_amount: 50, paid_at: at(1) };
    const owed = { payout_amount: 90, payout_status: 'unpaid', status: 'eliminated' };
    const rows = [ev({ id: 'later' }), ev({ id: 'done', status: 'completed', ended_at: at(2) }), ev({ id: 'owes', status: 'completed', ended_at: at(2) }), ev({ id: 'soon', scheduled_start: at(12) }), ev({ id: 'on', status: 'running', actual_start: at(1) })];
    const out = liveTournamentRows(rows, new Map([['done', [paid]], ['owes', [paid, owed]]]), day);
    expect(out.map((t) => [t.id, t.unpaid_prizes])).toEqual([['on', 0], ['soon', 0], ['later', 0], ['owes', 1]]);
  });

  it('says what can be sold now, by the same rules the routes refuse with', () => {
    const running = ev({ status: 'running', blind_structure: levels, current_level: 3, late_registration_levels: 2, allows_rebuys: true, rebuy_end_level: 3, allows_addon: true });
    expect(liveTournamentRow(running, [])).toMatchObject({ play_level: 3, registration_open: false, registration_message: 'Late Registration Is Closed', rebuy_open: true, reentry_open: false });
    // A knockout pays somebody: the player comes back as a new entry, never a rebuy.
    expect(rebuyIsOpen({ ...running, tournament_type: 'mystery_bounty' })).toBe(false);
    expect(liveTournamentRow(running, [])).not.toHaveProperty('blind_structure');
    expect(rebuyIsOpen({ ...running, current_level: 4 })).toBe(false);
    expect(rebuyIsOpen({ ...running, max_rebuys: 0 })).toBe(false);
    expect(rebuyIsOpen({ ...running, rebuy_end_level: null, current_level: 9 })).toBe(true);
    expect(rebuyIsOpen(ev({ allows_rebuys: true }))).toBe(false); // not started
    expect(liveTournamentStatus({ status: 'running', play_level: 3 })).toBe('Running · Level 3');
  });
});

describe('the event roster', () => {
  const entries = [
    { id: 'e1', player_name: 'Zed', status: 'seated', player_id: 'u1', metadata: { member_id: 'm1' } },
    { id: 'e2', player_name: 'Bo', status: 'eliminated', metadata: {} },
    { id: 'e3', player_name: 'Cy', status: 'eliminated', metadata: {} },
    { id: 'e4', player_name: 'Cy', status: 'active', metadata: { reentry_of: 'e3' } },
    { id: 'e5', player_name: 'Di', status: 'cancelled' },
  ];
  it('lists who can still buy: a busted entry only while it can re-enter, once', () => {
    const ids = (tournament, filter) => rosterRows(entries, { tournament, filter }).map((e) => e.id);
    expect(ids({ rebuy_open: true })).toEqual(['e2', 'e4', 'e1']); // the players who are out come first
    expect(ids({ reentry_open: true })).toEqual(['e2']); // a full-price entry is only for a player who is out
    expect(ids({})).toEqual([]);
    expect(ids({ rebuy_open: true }, 'ze')).toEqual(['e1']);
  });
  it('sells the rebuy at its price, then a new entry once the rebuys are used', () => {
    const t = { rebuy_open: true, reentry_open: true, rebuy_amount: 40, max_rebuys: 1, buyin_amount: 100, buyin_fee: 20 };
    expect(buyBack(t, { status: 'eliminated', rebuy_count: 0 })).toEqual({ kind: 'rebuy', price: 40 });
    expect(buyBack(t, { status: 'eliminated', rebuy_count: 1 })).toEqual({ kind: 'reentry', price: 120 });
    expect(buyBack(t, { status: 'seated', rebuy_count: 1 })).toBeNull();
    expect(buyBack(t, { status: 'alternate' })).toBeNull();
  });
  it('carries the ids the entry was made with', () => {
    expect(rosterPlayer(entries[0])).toMatchObject({ id: 'm1', member_id: 'm1', user_id: 'u1', player_name: 'Zed' });
    expect(rosterPlayer(entries[1])).toMatchObject({ id: null, member_id: null, user_id: null, player_name: 'Bo' });
  });
});

describe('GET /tournaments/live-today', () => {
  const CASHIER = staffRow('cashier-a', 12, 'cashier');
  const get = async (query, staff = CASHIER) => call(handler, { method: 'GET', query, headers: staff ? await staffHeader(staff) : {} });
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-24T18:00:00Z') });
    harness.reset({
      commander_staff: [CASHIER],
      poker_venues: [{ id: 12, timezone: 'America/Chicago', state: 'TX' }],
      commander_venue_settings: [],
      commander_tournaments: [
        ev({ id: 'today', venue_id: 12 }), ev({ id: 'stale', venue_id: 12, scheduled_start: at(-40) }), ev({ id: 'other', venue_id: 99 }),
        ev({ id: 'on', venue_id: 12, status: 'running', actual_start: at(8), scheduled_start: at(8) }),
        ev({ id: 'done', venue_id: 12, status: 'completed', ended_at: at(9) }),
      ],
      commander_tournament_entries: [{ id: 'e', tournament_id: 'on', status: 'eliminated', payout_amount: 75, payout_status: null, paid_at: null }],
    });
  });
  afterEach(() => { vi.useRealTimers(); });

  it('answers this room\'s live events only', async () => {
    const res = await get({ venue_id: 12 });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.business_date).toBe('2026-12-24');
    expect(res.body.data.tournaments.map((t) => [t.id, t.unpaid_prizes])).toEqual([['on', 1], ['today', 0]]);
  });
  it('refuses a caller with no staff session, another room, and a write', async () => {
    expect((await get({ venue_id: 12 }, null)).statusCode).toBe(401);
    expect((await get({ venue_id: 99 })).statusCode).toBe(403);
    expect((await call(handler, { method: 'POST', query: { venue_id: 12 }, headers: await staffHeader(CASHIER) })).statusCode).toBe(405);
  });
});
