/**
 * A merged list keeps its wait history, and the desk history shows the signed
 * game changes (2026-12-22 follow-up).
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { loadMergedNames, mergedNameResolver, namesMergedIntoType } from '../../src/lib/commander/waitlistMergedNames';
import { DESK_GAME_ACTIONS, deskGameEvent, deskGameEvents } from '../../src/lib/commander/waitlistDeskHistory';
import { createMemoryDb } from './helpers/memoryDb';

vi.mock('../../src/lib/commander/venueSettings', () => ({ loadVenueSettings: async () => ({ default_wait_time_per_player: 20 }) }));
const { venueMinutesPerPosition } = await import('../../src/lib/commander/waitEstimate');

const NOW = Date.parse('2026-12-23T04:00:00Z');
const at = minutes => new Date(NOW - minutes * 60000).toISOString();
const seated = (id, game_type, stakes, minutes, venue_id = 12) => ({ id, venue_id, status: 'seated', game_type, stakes, seated_at: at(minutes) });
const mergeRow = (request_id, keep, drop, minutes, extra = {}) => ({
  venue_id: 12, request_id, created_at: at(minutes), undone_at: null,
  snapshot: { keep: { game_type: keep[0], stakes: keep[1], label: 'K' }, drop: { game_type: drop[0], stakes: drop[1], label: 'D' } }, ...extra,
});

// Seven seatings from the list while it was called "pl 2/5/10": six gaps of eight minutes.
const underOldName = [0, 8, 16, 24, 32, 40, 48].map((m, i) => seated(`old-${i}`, 'pl', '2/5/10', 600 + m));
// The same type under other stakes was a different list and must not count.
const otherStakes = [0, 30, 60, 90, 120, 150, 180].map((m, i) => seated(`other-${i}`, 'pl', '1/2', 900 + m));
// The room as a whole seats someone every twenty five minutes.
const room = [0, 25, 50, 75, 100, 125, 150].map((m, i) => seated(`room-${i}`, 'nlh12', '1/2', 2000 + m));

describe('a merged list keeps its pace', () => {
  it('reads the names merged into a game from the merges still in force', async () => {
    const db = createMemoryDb({ commander_waitlist_merge_undo: [
      mergeRow('m1', ['plo2510', '2/5'], ['PL', '2/5/10'], 60),
      mergeRow('m2', ['nlh', '1/2'], ['holdem', '1/2'], 60, { undone_at: at(55) }),
      mergeRow('m3', ['stud', '5/10'], ['razz', '5/10'], 60 * 24 * 45),
      { ...mergeRow('m4', ['plo', '1/2'], ['plo125', '1/2'], 60), venue_id: 34 },
    ] });
    expect(await loadMergedNames(db.client, 12, at(60 * 24 * 30))).toEqual([
      { keep: { game_type: 'plo2510', stakes: '2/5' }, drop: { game_type: 'pl', stakes: '2/5/10' } },
    ]);
  });

  it('answers no merges, never an error, before the record table exists', async () => {
    const failing = { from: () => { throw new Error('relation does not exist'); } };
    expect(await loadMergedNames(failing, 12, at(60))).toEqual([]);
    const refused = { from: () => ({ select: () => ({ eq: () => ({ is: () => ({ gte: () => ({ order: () => ({ limit: async () => ({ data: null, error: { code: '42P01' } }) }) }) }) }) }) }) };
    expect(await loadMergedNames(refused, 12, at(60))).toEqual([]);
  });

  it('follows a name that was merged more than once, and never loops', () => {
    const merges = [
      { keep: { game_type: 'pl', stakes: '2/5/10' }, drop: { game_type: 'omaha', stakes: '2/5/10' } },
      { keep: { game_type: 'plo2510', stakes: '2/5' }, drop: { game_type: 'pl', stakes: '$2/$5/$10' } },
    ];
    const listedAs = mergedNameResolver(merges);
    expect(listedAs('OMAHA', '2/5/10')).toEqual({ game_type: 'plo2510', stakes: '2/5' });
    expect(listedAs('pl', '2/5/10')).toEqual({ game_type: 'plo2510', stakes: '2/5' });
    expect(listedAs('pl', '1/2')).toEqual({ game_type: 'pl', stakes: '1/2' });
    expect(namesMergedIntoType(merges, 'PLO2510').map(n => n.game_type).sort()).toEqual(['omaha', 'pl']);
    expect(namesMergedIntoType(merges, 'nlh')).toEqual([]);
    const loop = mergedNameResolver([
      { keep: { game_type: 'a', stakes: '1/2' }, drop: { game_type: 'b', stakes: '1/2' } },
      { keep: { game_type: 'b', stakes: '1/2' }, drop: { game_type: 'a', stakes: '1/2' } },
    ]);
    expect(loop('a', '1/2').game_type).toMatch(/^[ab]$/);
  });

  it('paces the merged list from the seatings filed under the name that went away', async () => {
    const rows = [...underOldName, ...otherStakes, ...room];
    // Before the merge is on record the running name has no seatings of its own: the room-wide pace answers.
    const before = createMemoryDb({ commander_waitlist: rows.map(r => ({ ...r, venue_id: 9001 })), commander_waitlist_merge_undo: [] });
    expect(await venueMinutesPerPosition(before.client, 9001, { gameType: 'plo2510' }, NOW)).toBe(25);
    const merged = createMemoryDb({ commander_waitlist: rows.map(r => ({ ...r, venue_id: 9002 })),
      commander_waitlist_merge_undo: [{ ...mergeRow('m1', ['plo2510', '2/5'], ['pl', '2/5/10'], 30), venue_id: 9002 }] });
    expect(await venueMinutesPerPosition(merged.client, 9002, { gameType: 'plo2510' }, NOW)).toBe(8);
    // Undone: the two lists are separate again, and so is their history.
    const undone = createMemoryDb({ commander_waitlist: rows.map(r => ({ ...r, venue_id: 9003 })),
      commander_waitlist_merge_undo: [{ ...mergeRow('m1', ['plo2510', '2/5'], ['pl', '2/5/10'], 30), venue_id: 9003, undone_at: at(25) }] });
    expect(await venueMinutesPerPosition(undone.client, 9003, { gameType: 'plo2510' }, NOW)).toBe(25);
  });

  it('files wait history under the merged name in the wait-time predictions too', () => {
    const route = readFileSync('pages/api/ai/wait-time/[venueId].js', 'utf8');
    expect(route).toContain('const listedAs = mergedNameResolver(await loadMergedNames(getSupabase(), venueId, historySinceIso));');
    expect(route).toContain('...listedAs(entry.game_type, entry.stakes)');
  });
});

describe('game changes in the desk history', () => {
  const log = (action, extra = {}) => ({ id: action, action, actor_name: 'Evening Lead', created_at: at(5), ...extra });

  it('covers every signed game action and nothing else', () => {
    expect(DESK_GAME_ACTIONS).toEqual(['waitlist_games_merged', 'waitlist_merge_undone', 'waitlist_main_game_set', 'waitlist_manual_seat_move']);
    expect(deskGameEvent(log('reorder'))).toBeNull();
    expect(deskGameEvent(null)).toBeNull();
    const sql = readFileSync('supabase/migrations/20261223053130_commander_waitlist_name_lock_and_merge_undo.sql', 'utf8');
    expect(sql).toContain("'waitlist_merge_undone'");
    expect(sql).toContain("'waitlist_games_merged'");
  });

  it('prints a merge with its signer, both lists, the players moved and the main and feeder tables', () => {
    expect(deskGameEvent(log('waitlist_games_merged', { target_id: 'PLO2510 2/5', metadata: {
      merged_label: 'PL 2/5/10', moved_waiting: 3, duplicates_removed: 1, moved_tables: 2, main_table: 4, feeder_tables: [6, 7],
      request_id: 'req-1', undo_until: '2026-12-23T04:10:00Z',
    } }))).toEqual({
      id: 'waitlist_games_merged', action: 'waitlist_games_merged', title: 'Lists Merged: PL 2/5/10 Into PLO2510 2/5',
      details: ['3 Players Moved', '1 Duplicate Removed', '2 Tables Renamed', 'Main Table T4', 'Feeder Tables T6, T7'],
      signed_by: 'Evening Lead', created_at: at(5), merge_request_id: 'req-1', undo_until: '2026-12-23T04:10:00Z',
    });
    // A merge recorded before feeder tables were kept in the record still prints.
    const older = deskGameEvent(log('waitlist_games_merged', { target_id: 'NLH::Spread', metadata: { merged_label: 'nlh 1/2', moved_waiting: 1, main_table: null } }));
    expect(older.title).toBe('Lists Merged: NLH 1/2 Into NLH SPREAD');
    expect(older.details).toEqual(['1 Player Moved']);
  });

  it('prints an undo, a main game named and a main game cleared', () => {
    expect(deskGameEvent(log('waitlist_merge_undone', { target_id: 'PLO2510 2/5', metadata: {
      merged_label: 'PL 2/5/10', restored_waiting: 3, restored_duplicates: 1, restored_tables: 0, merge_request_id: 'req-1',
    } }))).toMatchObject({
      title: 'Merge Undone: PL 2/5/10 And PLO2510 2/5 Are Separate Lists Again',
      details: ['3 Players Returned To Their List', '1 Player Restored'], merge_request_id: 'req-1', signed_by: 'Evening Lead',
    });
    expect(deskGameEvent(log('waitlist_main_game_set', { target_id: 'NLH 1/2', metadata: { game_type: 'NLH', stakes: '1/2', main_table: 3, feeder_tables: [5] } })))
      .toMatchObject({ title: 'Main Game Set: NLH 1/2', details: ['Main Table T3', 'Feeder Table T5'] });
    expect(deskGameEvent(log('waitlist_main_game_set', { target_id: 'NLH 1/2', metadata: { game_type: 'NLH', stakes: '1/2', main_table: null, feeder_tables: [] } })))
      .toMatchObject({ title: 'Main Game Cleared: NLH 1/2', details: ['No Table Feeds Another'] });
  });

  it('prints a seated player moved by hand, with the name only for the roles that work the desk', () => {
    const moved = log('waitlist_manual_seat_move', { target_name: 'Dana Rivers', actor_name: '',
      metadata: { from_table: 7, from_seat: 1, to_table: 4, to_seat: 3, request_id: 'r' } });
    expect(deskGameEvent(moved, { showPlayer: true })).toMatchObject({
      title: 'Player Moved: T7 Seat 1 To T4 Seat 3', details: ['Dana Rivers'], signed_by: 'Floor Staff',
    });
    expect(deskGameEvent(moved).details).toEqual([]);
    expect(deskGameEvent(log('waitlist_manual_seat_move', { metadata: { to_table: 4 } })).title).toBe('Player Moved: Unknown Table To T4');
    expect(deskGameEvents([moved, log('reorder'), log('waitlist_main_game_set', { metadata: {} })])).toHaveLength(2);
  });

  it('is read by the audit trail on its own query and shown in the history drawer', () => {
    const route = readFileSync('pages/api/waitlist/audit-trail.js', 'utf8');
    expect(route).toContain(".in('action', DESK_GAME_ACTIONS)");
    expect(route).toContain('game_events: deskGameEvents(gameRes.data || [], { showPlayer: hasRole(staff, WAITLIST_ROLES) })');
    const drawer = readFileSync('src/components/commander/waitlist/WaitlistHistoryDrawer.jsx', 'utf8');
    expect(drawer).toContain('/api/commander/waitlist/audit-trail?venue_id=');
    expect(drawer).toContain('json?.data?.game_events');
    expect(drawer).toContain('data-testid="waitlist-history-game-change"');
    expect(drawer).toContain('Signed By {titleCase(event.signed_by');
  });
});
