/**
 * The name lock of a desk list (2026-12-22 follow-up).
 *
 * Edit Game renamed only the waiting entries of a game in play, one PATCH per
 * entry, so the table stayed on one column and its players moved to another.
 * The desk now refuses that; these tests pin the server, which an older desk
 * bundle or any other client still reaches. The database trigger
 * (ab_waitlist_game_name_lock) is proved in
 * tests/fixtures/waitlist-name-lock-and-merge-undo-proof.sql.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { cashGamesInPlay, gameInPlay, isNameLockRefusal, planEntryGameChange } from '../../src/lib/commander/waitlistNameLock';
import { floorErrorMessage, FLOOR_ERROR_FALLBACK } from '../../src/lib/commander/floorErrorMessage';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({ createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, rateLimit: () => ({ ok: true }), provenCallerKey: () => null, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => {}), AuditActions: {} }));

const { default: entry } = await import('../../pages/api/waitlist/[id].js');

const FLOOR = staffRow('floor-a', 12, 'floor');
const tables = [
  { id: 't4', venue_id: 12, table_number: 4, mode: 'cash', table_purpose: 'cash', tournament_id: null },
  { id: 't9', venue_id: 12, table_number: 9, mode: 'tournament', table_purpose: 'tournament', tournament_id: 'event' },
];
const games = [
  { id: 'g-plo', venue_id: 12, table_id: 't4', game_type: 'plo2510', stakes: '2/5', status: 'running', created_at: '2026-12-22T16:30:00Z' },
  { id: 'g-old', venue_id: 12, table_id: 't4', game_type: 'stud', stakes: '5/10', status: 'closed', created_at: '2026-12-21T16:30:00Z' },
  { id: 'g-event', venue_id: 12, table_id: 't9', game_type: 'nlh', stakes: '1/2', status: 'running', created_at: '2026-12-22T16:30:00Z' },
];
const context = { tables, games };
const waiting = (id, extra = {}) => ({
  id, venue_id: 12, game_id: null, game_type: 'plo2510', stakes: '2/5', status: 'waiting', position: 1, player_name: id,
  notes: null, checked_in_at: null, call_expires_at: null, last_called_at: null, call_count: 0, hold_expires_at: null, signup_method: 'walk_in', ...extra,
});
const row = (id) => harness.db.tables.commander_waitlist.find((r) => r.id === id);
const patch = async (id, body) => call(entry, { method: 'PATCH', query: { id }, headers: await staffHeader(FLOOR), body });

beforeEach(() => {
  harness.reset({
    commander_staff: [FLOOR],
    poker_venues: [{ id: 12, is_active: true, commander_enabled: true }],
    commander_venue_settings: [{ venue_id: 12, desk_customization: {} }],
    commander_tables: tables.map(t => ({ ...t })),
    commander_games: games.map(g => ({ ...g })),
    commander_waitlist: [
      waiting('tied', { game_id: 'g-plo' }),
      waiting('same-name', { stakes: '$2/$5' }),
      waiting('interest', { game_type: 'pl', stakes: '2/5/10' }),
      waiting('split', { game_type: 'pl', stakes: '2/5/10', game_id: 'g-plo' }),
      waiting('gone', { status: 'removed', game_id: 'g-plo' }),
    ],
  });
});

describe('which games are in play', () => {
  it('counts cash games that are waiting, running or breaking, never a closed game or a tournament table', () => {
    expect(cashGamesInPlay(context).map(g => g.id)).toEqual(['g-plo']);
    expect(gameInPlay(context, 'PLO2510', '$2 / $5')?.id).toBe('g-plo');
    expect(gameInPlay(context, 'stud', '5/10')).toBeNull();
    expect(gameInPlay(context, 'nlh', '1/2')).toBeNull();
    expect(gameInPlay({ tables, games: [{ ...games[0], status: 'breaking' }] }, 'plo2510', '2/5')?.id).toBe('g-plo');
  });
});

describe('what a change of game on one entry may do', () => {
  it('treats the same game spelled another way as no change', () => {
    expect(planEntryGameChange(context, waiting('a'), { game_type: 'PLO2510', stakes: '$2/$5' })).toEqual({ changed: false });
    expect(planEntryGameChange(context, waiting('a'), { stakes: '2 / 5' })).toEqual({ changed: false });
  });

  it('refuses to rename an entry that waits for a game in play, tied to the table or not', () => {
    expect(planEntryGameChange(context, waiting('a', { game_id: 'g-plo' }), { game_type: 'pl', stakes: '2/5/10' }).refused).toBe('GAME_IN_PLAY');
    expect(planEntryGameChange(context, waiting('a'), { game_type: 'pl', stakes: '2/5/10' }).refused).toBe('GAME_IN_PLAY');
    expect(planEntryGameChange(context, waiting('a'), { stakes: '2/5/10' }).refused).toBe('GAME_IN_PLAY');
    expect(planEntryGameChange(context, waiting('a', { status: 'called' }), { game_type: 'pl' }).refused).toBe('GAME_IN_PLAY');
  });

  it('lets an interest list be renamed, and ties the entry to the game in play under its new name or to none', () => {
    const interest = waiting('a', { game_type: 'pl', stakes: '2/5/10' });
    expect(planEntryGameChange(context, interest, { game_type: 'plo2510', stakes: '2/5' })).toEqual({ changed: true, game_id: 'g-plo' });
    expect(planEntryGameChange(context, interest, { game_type: 'razz', stakes: '4/8' })).toEqual({ changed: true, game_id: null });
    // A list already split from its table is not on a running list by name: it may be mended or moved.
    const split = waiting('a', { game_type: 'pl', stakes: '2/5/10', game_id: 'g-plo' });
    expect(planEntryGameChange(context, split, { game_type: 'plo2510', stakes: '2/5' })).toEqual({ changed: true, game_id: 'g-plo' });
    expect(planEntryGameChange(context, split, { game_type: 'razz', stakes: '4/8' })).toEqual({ changed: true, game_id: null });
  });

  it('leaves an entry that is not on a live list alone', () => {
    const removed = waiting('a', { status: 'removed', game_id: 'g-plo' });
    expect(planEntryGameChange(context, removed, { game_type: 'pl' })).toEqual({ changed: true, game_id: 'g-plo', unguarded: true });
    // Restored and renamed in one write: it goes with the game under the new name.
    expect(planEntryGameChange(context, removed, { game_type: 'razz', status: 'waiting' })).toEqual({ changed: true, game_id: null });
  });
});

describe('PATCH /api/commander/waitlist/[id]', () => {
  it('refuses the incident: renaming the waiting players of a game in play', async () => {
    for (const id of ['tied', 'same-name']) {
      const res = await patch(id, { game_type: 'PL', stakes: '2/5/10' });
      expect(res.statusCode).toBe(409);
      expect(res.body.error).toEqual({ code: 'GAME_IN_PLAY', message: 'This Game Is Running. Its Name Cannot Change While It Is In Play' });
      expect(row(id).game_type).toBe('plo2510');
    }
    expect(row('same-name').stakes).toBe('$2/$5');
    expect(harness.db.writes.filter(w => w.table === 'commander_waitlist')).toEqual([]);
  });

  it('still takes every other change to those entries', async () => {
    const res = await patch('tied', { notes: 'Wants Seat 3', stakes: '$2/$5' });
    expect(res.statusCode).toBe(200);
    expect(row('tied')).toMatchObject({ notes: 'Wants Seat 3', stakes: '$2/$5', game_id: 'g-plo' });
  });

  it('renames an interest entry and ties it to the running game it now names', async () => {
    const onto = await patch('interest', { game_type: 'PLO2510', stakes: '2/5' });
    expect(onto.statusCode).toBe(200);
    expect(row('interest')).toMatchObject({ game_type: 'plo2510', stakes: '2/5', game_id: 'g-plo' });
  });

  it('clears the tie when an already split entry is renamed to a list with no game in play', async () => {
    const res = await patch('split', { game_type: 'RAZZ', stakes: '4/8' });
    expect(res.statusCode).toBe(200);
    expect(row('split')).toMatchObject({ game_type: 'razz', stakes: '4/8', game_id: null });
  });

  it('answers the database guard in staff wording when a game opens between the read and the write', async () => {
    const baseFrom = harness.db.client.from;
    harness.db.client.from = (name) => {
      const builder = baseFrom(name);
      if (name === 'commander_waitlist') {
        const baseUpdate = builder.update;
        builder.update = (payload) => {
          if (payload.game_type === undefined) return baseUpdate(payload);
          const refused = { data: null, error: { code: 'P0409', details: 'GAME_IN_PLAY', message: 'This game is running. Its name cannot change while it is in play.' } };
          const chain = { eq: () => chain, is: () => chain, select: () => chain, maybeSingle: () => Promise.resolve(refused) };
          return chain;
        };
      }
      return builder;
    };
    const res = await patch('interest', { game_type: 'RAZZ', stakes: '4/8' });
    expect(res.statusCode).toBe(409);
    expect(res.body.error).toEqual({ code: 'GAME_IN_PLAY', message: 'This Game Is Running. Its Name Cannot Change While It Is In Play.' });
  });
});

describe('the database guard', () => {
  const sql = readFileSync('supabase/migrations/20261223053130_commander_waitlist_name_lock_and_merge_undo.sql', 'utf8');

  it('recognises only its own refusals', () => {
    expect(isNameLockRefusal({ code: 'P0409', details: 'GAME_IN_PLAY' })).toBe(true);
    expect(isNameLockRefusal({ code: 'P0409', details: 'WAITLIST_GAME_MISMATCH' })).toBe(true);
    expect(isNameLockRefusal({ code: 'P0409', details: 'MERGE_CHANGED' })).toBe(false);
    expect(isNameLockRefusal({ code: 'P0001', message: 'WAITLIST_DEADLINE_ELAPSED' })).toBe(false);
    expect(isNameLockRefusal(null)).toBe(false);
  });

  it('is a trigger on every write that can rename or re-tie an entry, after the closed-list guard', () => {
    expect(sql).toMatch(/create trigger ab_waitlist_game_name_lock before insert or update of game_type, stakes, game_id, status, venue_id\s+on public\.commander_waitlist for each row/);
    expect(sql).toContain("commander_waitlist_game_key(old.game_type,old.stakes)");
    expect('ab_waitlist_game_name_lock' > 'aa_waitlist_closed_game_admission').toBe(true);
    // Rows that were split before the guard existed keep working.
    expect(sql).toContain('if new_key=old_key and new.game_id is not distinct from old.game_id then return new; end if;');
  });

  it('has staff wording for every message the migration raises', () => {
    const raised = [...sql.matchAll(/message='([^']+)'/g)].map(m => m[1]);
    const constant = sql.match(/changed constant text := '([^']+)'/)[1];
    for (const message of new Set([...raised, constant])) {
      expect(floorErrorMessage(message), message).not.toBe(FLOOR_ERROR_FALLBACK);
    }
    expect(raised.length).toBeGreaterThan(8);
  });

  it('never raises a serialization failure and keeps banned characters out', () => {
    expect(sql).not.toMatch(/40001/);
    expect(sql).not.toMatch(/[\u2013\u2014]/);
  });
});
