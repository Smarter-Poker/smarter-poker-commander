/**
 * Poker Leagues phase 4 (2026-12-13): the player's own season and alerts.
 */
import { describe, it, expect } from 'vitest';
import {
  rankHistory, neededForCut, headToHead, projectSeason, earnedBadges, playerAlerts, seededRandom,
} from '../../src/lib/commander/leaguePlayer';
import { leagueAlertsFor, alertKey } from '../../src/lib/commander/leagueAlerts';
import { sanitizeScoringSystemInput } from '../../src/lib/commander/leagueConfig';

const cfg = sanitizeScoringSystemInput({ version: 2, formula_type: 'placement_table', participation: 10, points_by_place: { 1: 100, 2: 70, 3: 50, 4: 40, 5: 30 } });
const rows = [
  { tournament_id: 't1', event_date: '2026-12-01', player_key: 'a', player_name: 'A', finish_position: 1, points: 110 },
  { tournament_id: 't1', event_date: '2026-12-01', player_key: 'b', player_name: 'B', finish_position: 2, points: 80 },
  { tournament_id: 't2', event_date: '2026-12-08', player_key: 'b', player_name: 'B', finish_position: 1, points: 110 },
  { tournament_id: 't2', event_date: '2026-12-08', player_key: 'a', player_name: 'A', finish_position: 3, points: 60 },
];

describe('rank history', () => {
  it('tracks rank after each event', () => {
    const h = rankHistory(rows, cfg, 'b', { names: new Map([['t1', 'Week 1'], ['t2', 'Week 2']]) });
    expect(h.map(x => [x.tournament_name, x.finish_position, x.rank_after])).toEqual([['Week 1', 2, 2], ['Week 2', 1, 1]]);
  });
});

describe('what do I need', () => {
  const ranked = [
    { rank: 1, player_key: 'a', points: 300 },
    { rank: 2, player_key: 'b', points: 200 },
    { rank: 3, player_key: 'c', points: 150 },
  ];
  it('names the finish that moves a player inside the cut', () => {
    const n = neededForCut(ranked, 'c', cfg, { cutN: 2, fieldSize: 10, eventsRemaining: 3 });
    expect(n.points_to_cut).toBe(51);
    expect(n.finish_needed_next).toBe(2);
    expect(n.message).toBe('Finish 2nd Or Better Next Week To Move Inside The Top 2');
  });
  it('says win when only a win is enough, and gives the cushion inside the cut', () => {
    expect(neededForCut(ranked, 'c', cfg, { cutN: 1, fieldSize: 10, eventsRemaining: 3 }).message).toMatch(/More Than One Week/);
    expect(neededForCut(ranked, 'b', cfg, { cutN: 2, fieldSize: 10, eventsRemaining: 3 }).message).toBe('You Are Inside The Top 2 With A 50 Pt Cushion');
  });
});

describe('rivals, projections and badges', () => {
  it('counts head-to-head finishes', () => {
    expect(headToHead(rows, 'a')).toEqual([{ player_key: 'b', player_name: 'B', ahead: 1, behind: 1, rank: null, points: null }]);
  });
  it('projections are repeatable and add up', () => {
    const ranked = [{ player_key: 'a', points: 170, events_played: 2 }, { player_key: 'b', points: 190, events_played: 2 }];
    const p1 = projectSeason(ranked, rows, { cutN: 1, eventsHeld: 2, eventsRemaining: 4, simulations: 500, seed: 3 });
    const p2 = projectSeason(ranked, rows, { cutN: 1, eventsHeld: 2, eventsRemaining: 4, simulations: 500, seed: 3 });
    expect(p1.get('a')).toEqual(p2.get('a'));
    expect(p1.get('a').win_season_pct + p1.get('b').win_season_pct).toBeGreaterThanOrEqual(99);
    expect(p1.get('a').win_season_pct).toBeGreaterThan(0);
    const done = projectSeason(ranked, rows, { cutN: 1, eventsHeld: 2, eventsRemaining: 0 });
    expect(done.get('b').win_season_pct).toBe(100);
    expect(seededRandom(1)()).toBe(seededRandom(1)());
  });
  it('awards badges from the player\'s own events', () => {
    const mine = [1, 2, 3].map(i => ({ event_date: `2026-12-0${i}`, finish_position: i === 2 ? 1 : 5, cashed: true, knockouts: 4 }));
    const b = earnedBadges(mine, { allEventDates: ['2026-12-01', '2026-12-02', '2026-12-03'], titles: 2 }).map(x => x.id);
    expect(b).toEqual(['first_cash', 'first_win', 'ft_streak_3', 'bounty_10', 'never_missed', 'champion']);
  });
});

describe('alerts', () => {
  const base = { cutN: 18, maxPerEvent: 120, eventsRemaining: 3, seasonDues: 50, leagueName: 'Thursday League' };
  it('says clinched, entered the cut, dropped out and near the cut', () => {
    expect(leagueAlertsFor({ rank: 3, clinched: true }, base)[0].type).toBe('clinched');
    expect(leagueAlertsFor({ rank: 17, previous_rank: 20 }, base).map(a => a.type)).toEqual(['entered_cut']);
    expect(leagueAlertsFor({ rank: 19, previous_rank: 16, points_from_cut: 5 }, base).map(a => a.type)).toEqual(['dropped_out']);
    expect(leagueAlertsFor({ rank: 22, previous_rank: 22, points_from_cut: 40 }, base).map(a => a.type)).toEqual(['near_cut']);
    expect(leagueAlertsFor({ rank: 22, previous_rank: 22, points_from_cut: 400 }, base)).toEqual([]);
    expect(leagueAlertsFor({ rank: 2 }, { ...base, duesPaid: false }).map(a => a.type)).toEqual(['dues_due']);
  });
  it('clinched and dues are sent once a season, the rest once per event', () => {
    expect(alertKey('L', 'u', { type: 'clinched', once: 'season' }, 't1')).toBe(alertKey('L', 'u', { type: 'clinched', once: 'season' }, 't2'));
    expect(alertKey('L', 'u', { type: 'near_cut', once: 'event' }, 't1')).not.toBe(alertKey('L', 'u', { type: 'near_cut', once: 'event' }, 't2'));
  });
  it('the player page shows the same picture', () => {
    expect(playerAlerts({ rank: 19, previous_rank: 15, points_from_cut: 10 }, { cutN: 18, maxPerEvent: 100, eventsRemaining: 2 }).map(a => a.type)).toEqual(['dropped_out', 'near_cut']);
  });
});
