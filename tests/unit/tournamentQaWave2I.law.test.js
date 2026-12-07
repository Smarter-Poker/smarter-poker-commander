/**
 * 2026-12-07 tournament QA wave 2 (agent I, venue 3707). Each block pins a
 * fix to an open finding; the finding id is in the describe line.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { entryIdentity, parsePlayerKey, nameKey } from '../../src/lib/commander/playerIdentity';
import {
  eventResultsByPlayer, pointsFor, leagueScoring, standingsFromResults,
} from '../../src/lib/commander/leagueStandings';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

describe('B-27 one identity for every player (accounts, members, walk-ins)', () => {
  it('keys an account, a member card and a walk-in differently and stably', () => {
    expect(entryIdentity({ player_id: 'a1', player_name: 'Ann' }).player_key).toBe('p:a1');
    expect(entryIdentity({ player_id: null, metadata: { member_id: 'm9' }, player_name: 'Bo' }).player_key).toBe('m:m9');
    expect(entryIdentity({ player_id: null, metadata: {}, player_name: '  Walk   Oscar ' }).player_key).toBe('n:walk oscar');
    expect(nameKey('WALK oscar')).toBe('n:walk oscar');
    expect(entryIdentity({ player_id: null, player_name: '' })).toBeNull();
  });

  it('a key maps back to the column it came from', () => {
    expect(parsePlayerKey('p:x')).toEqual({ kind: 'profile', player_id: 'x', member_id: null });
    expect(parsePlayerKey('m:y')).toEqual({ kind: 'member', player_id: null, member_id: 'y' });
    expect(parsePlayerKey('n:z').kind).toBe('name');
    expect(parsePlayerKey('bogus')).toBeNull();
  });

  it('the Leaderboard Builder stores rows on player_key, not the profiles-only player_id', () => {
    const src = read('pages/api/leaderboards/[id]/entries.js');
    expect(src).not.toMatch(/onConflict: 'leaderboard_id,player_id'/);
    expect(src.match(/onConflict: 'leaderboard_id,player_key'/g).length).toBeGreaterThanOrEqual(3);
    // tournament points no longer skip entries without a platform account
    expect(src).not.toMatch(/if \(!entry\.player_id\) return;/);
    expect(src).toMatch(/entryIdentity\(entry\)/);
  });

  it('ships with the migration that adds player_key', () => {
    const sql = read('supabase/migrations/20261207204500_commander_boards_and_leagues_count_every_player.sql');
    expect(sql).toMatch(/commander_leaderboard_entries[\s\S]*ADD COLUMN IF NOT EXISTS player_key/);
    expect(sql).toMatch(/uq_commander_leaderboard_entries_board_player_key/);
  });
});

describe('B-28 finishing a tournament updates league standings, idempotently', () => {
  const entries = [
    { id: 'e1', player_id: null, player_name: 'Walk Oscar', metadata: {}, status: 'eliminated', finish_position: null, payout_amount: 0 }, // re-entered
    { id: 'e2', player_id: null, player_name: 'Walk Oscar', metadata: { reentry_of: 'e1' }, status: 'eliminated', finish_position: 3, payout_amount: 20 },
    { id: 'e3', player_id: 'u1', player_name: 'Ann', metadata: {}, status: 'winner', finish_position: 1, payout_amount: 70, bounties_collected: 2 },
    { id: 'e4', player_id: null, player_name: 'Mem', metadata: { member_id: 'm1' }, status: 'eliminated', finish_position: 2, payout_amount: 40 },
    { id: 'e5', player_id: null, player_name: 'Gone', metadata: {}, status: 'cancelled', finish_position: null, payout_amount: 0 },
  ];

  it('a player with a re-entry is one result with their best place', () => {
    const r = eventResultsByPlayer(entries);
    expect(r).toHaveLength(3);
    const oscar = r.find(x => x.player_key === 'n:walk oscar');
    expect(oscar.finish_position).toBe(3);
    expect(oscar.earnings).toBe(20);
  });

  it('points: participation plus the place, or knockouts for a bounty league', () => {
    const pts = leagueScoring({ scoring_system: 'points' });
    const bty = leagueScoring({ scoring_system: 'bounty' });
    const r = eventResultsByPlayer(entries);
    const ann = r.find(x => x.player_key === 'p:u1');
    expect(pointsFor(ann, pts)).toBe(110);
    expect(pointsFor(ann, bty)).toBe(60);
  });

  it('standings are the SUM of event rows, so applying an event twice changes nothing', () => {
    const rows = [
      { player_key: 'p:u1', points: 110, cashed: true, won: true, earnings: 70 },
      { player_key: 'p:u1', points: 40, cashed: false, won: false, earnings: 0 },
      { player_key: 'n:walk oscar', player_name: 'Walk Oscar', points: 60, cashed: true, won: false, earnings: 20 },
    ];
    const s = standingsFromResults(rows);
    const ann = s.find(x => x.player_key === 'p:u1');
    expect(ann).toMatchObject({ points: 150, events_played: 2, cashes: 1, wins: 1, earnings: 70 });
    expect(standingsFromResults(rows)).toEqual(s);
  });

  it('every completion path applies the event, and the results table is unique per event and player', () => {
    expect(read('pages/api/tournaments/[id]/eliminate.js')).toMatch(/applyTournamentToLeagues\(getSupabase\(\), tournamentId\)/);
    expect(read('pages/api/tournaments/[id].js')).toMatch(/applyTournamentToLeagues\(getSupabase\(\), id\)/);
    expect(read('pages/api/tournaments/[id]/payout.js')).toMatch(/applyTournamentToLeagues\(getSupabase\(\), tournamentId\)/);
    expect(read('pages/api/leagues/[id]/standings.js')).toMatch(/syncLeagueWithFinishedEvents/);
    const sql = read('supabase/migrations/20261207204500_commander_boards_and_leagues_count_every_player.sql');
    expect(sql).toMatch(/uq_commander_league_event_results_once[\s\S]*\(league_id, tournament_id, player_key\)/);
    expect(read('src/lib/commander/leagueStandings.js')).toMatch(/onConflict: 'league_id,tournament_id,player_key'/);
  });
});

describe('B-08 a busted entry has no chips', () => {
  it('elimination zeroes the stack and keeps the count for Restore', () => {
    const src = read('pages/api/tournaments/[id]/eliminate.js');
    expect(src).toMatch(/current_chips: 0,/);
    expect(src).toMatch(/chips_at_bust:/);
    expect(read('pages/api/tournaments/[id]/entries/[entryId]/restore.js')).toMatch(/metadata\.chips_at_bust/);
  });
});

describe('finish-position hardening: re-entered entries never hold a place', () => {
  it('the migration releases unpaid superseded places and ignores superseded entries in the walk-down', () => {
    const sql = read('supabase/migrations/20261207205000_commander_claim_finish_position_skips_reentered.sql');
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.commander_claim_finish_position/);
    expect(sql).toMatch(/COALESCE\(old\.payout_amount, 0\) <= 0/);
    expect(sql).toMatch(/re\.reentry_of = old\.id OR re\.metadata->>'reentry_of' = old\.id::text/);
    expect(sql).toMatch(/AND NOT EXISTS \(/);
  });
});
