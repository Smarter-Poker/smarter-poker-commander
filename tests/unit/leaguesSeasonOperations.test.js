/**
 * Poker Leagues phase 2 (2026-12-13): season operations engine.
 * Chop policy, enrollment and guests, re-entries, early bird, majors and
 * exclusions, adjustments and imports, movement, cut line and CLINCHED,
 * awards, teams, insights, snake seeding, CSV import, the public feed and the
 * recap card - all against the real engine, plus an end-to-end pass through
 * applyTournamentToLeagues on the max-rows Supabase fake.
 */
import { describe, it, expect } from 'vitest';
import {
  parseLeagueConfig, calculateEventPoints, sanitizeScoringSystemInput, resolvePlayerAlias,
} from '../../src/lib/commander/leagueConfig';
import {
  eventResultsByPlayer, applyEnrollment, chopPlacementShares, standingsFromResults, previousRanks,
  scoreEventForLeague, applyTournamentToLeagues, countEventEntries,
} from '../../src/lib/commander/leagueStandings';
import {
  rankBoard, secondaryAwards, teamStandings, attendanceInsights, maxPointsPerEvent, cutLineCount, seasonPayoutLadder, titleCounts,
} from '../../src/lib/commander/leagueBoard';
import { snakeTables, snakeSeatOrder } from '../../src/lib/commander/leagueSeeding';
import { parseStandingsCsv } from '../../src/lib/commander/leagueCsv';
import { shortName } from '../../pages/api/public/league-standings';
import { publicStandingRow } from '../../pages/api/leagues/[id]/public-standings';
import { recapCardContent } from '../../src/lib/commander/leagueRecapCard';
import { createMaxRowsSupabase } from '../helpers/maxRowsSupabaseFake';

const V2 = (extra = {}) => sanitizeScoringSystemInput({ version: 2, formula_type: 'placement_table', participation: 10, ...extra });

describe('league config: season operations', () => {
  it('keeps old leagues reading with safe defaults', () => {
    const cfg = parseLeagueConfig('points');
    expect(cfg.enrollment_mode).toBe('auto');
    expect(cfg.deal_chop_rule).toBe('official_order');
    expect(cfg.reentry_rule).toBe('best_finish_only');
    expect(cfg.rules_locked).toBe(false);
    expect(cfg.public_standings).toBe(true);
    expect(cfg.player_aliases).toEqual({});
  });

  it('round-trips the new settings through sanitize and drops junk', () => {
    const s = sanitizeScoringSystemInput({
      formula_type: 'placement_table', enrollment_mode: 'paid_only', deal_chop_rule: 'split_equal',
      guest_rule: 'compress_up', teams_enabled: true, team_max_size: 99, rules_locked: true,
      player_aliases: { 'n:mike s': 'p:abc', bad: 'p:x', 'm:1': 'm:1' }, max_buyin_amount: 200,
    });
    expect(s.enrollment_mode).toBe('paid_only');
    expect(s.deal_chop_rule).toBe('split_equal');
    expect(s.guest_rule).toBe('compress_up');
    expect(s.team_max_size).toBe(10);
    expect(s.rules_locked).toBe(true);
    expect(s.player_aliases).toEqual({ 'n:mike s': 'p:abc' });
    expect(s.max_buyin_amount).toBe(200);
  });

  it('follows merge aliases and survives a loop', () => {
    expect(resolvePlayerAlias('n:a', { 'n:a': 'm:1', 'm:1': 'p:9' })).toBe('p:9');
    expect(resolvePlayerAlias('n:a', { 'n:a': 'n:b', 'n:b': 'n:a' })).toBe('n:a');
  });

  it('applies early-bird, freezeout bonus and the major multiplier', () => {
    const cfg = parseLeagueConfig(V2({ early_bird_bonus: 5, freezeout_bonus: 7 }));
    const base = calculateEventPoints({ finish_position: 1 }, cfg, { fieldSize: 10 });
    expect(calculateEventPoints({ finish_position: 1, early_bird: true }, cfg, { fieldSize: 10 })).toBe(base + 5);
    expect(calculateEventPoints({ finish_position: 1, entries: 1 }, cfg, { fieldSize: 10 })).toBe(base + 7);
    expect(calculateEventPoints({ finish_position: 1 }, cfg, { fieldSize: 10, multiplier: 2 })).toBe(base * 2);
  });
});

const entry = (id, name, pos, extra = {}) => ({ id, player_id: null, player_name: name, status: 'eliminated', finish_position: pos, payout_amount: 0, bounties_collected: 0, registered_at: '2026-12-01T18:00:00Z', ...extra });

describe('event collapse: re-entries and early bird', () => {
  const entries = [
    entry('e1', 'Ann', 7, { registered_at: '2026-12-01T18:00:00Z' }),
    entry('e2', 'Ann', 2, { registered_at: '2026-12-01T20:00:00Z', is_reentry: true }),
    entry('e3', 'Bob', 1, { registered_at: '2026-12-01T19:30:00Z' }),
    entry('e4', 'Cat', 3, { status: 'cancelled' }),
  ];
  it('best finish counts by default and entries are counted', () => {
    const r = eventResultsByPlayer(entries, { eventStart: '2026-12-01T19:00:00Z' });
    const ann = r.find(x => x.player_name === 'Ann');
    expect(ann.finish_position).toBe(2);
    expect(ann.entries).toBe(2);
    expect(ann.early_bird).toBe(true);
    expect(r.find(x => x.player_name === 'Bob').early_bird).toBe(false);
    expect(countEventEntries(entries)).toBe(3);
  });
  it('first entry only keeps the first bullet', () => {
    const r = eventResultsByPlayer(entries, { reentryRule: 'first_entry_only' });
    expect(r.find(x => x.player_name === 'Ann').finish_position).toBe(7);
  });
  it('maps merged identities onto one row', () => {
    const r = eventResultsByPlayer([entry('a', 'Mike S', 3), entry('b', 'Michael Smith', 5)], { aliases: { 'n:mike s': 'n:michael smith' } });
    expect(r).toHaveLength(1);
    expect(r[0].finish_position).toBe(3);
  });
});

describe('enrollment and guests', () => {
  const results = [
    { player_key: 'n:guest', finish_position: 2 },
    { player_key: 'n:a', finish_position: 1 },
    { player_key: 'n:b', finish_position: 3 },
  ];
  it('auto mode keeps everyone', () => {
    expect(applyEnrollment(results, { enrollment_mode: 'auto' }, new Set(['n:a']))).toHaveLength(3);
  });
  it('hold slot keeps 3rd as 3rd', () => {
    const r = applyEnrollment(results, { enrollment_mode: 'opt_in', guest_rule: 'hold_slot' }, new Set(['n:a', 'n:b']));
    expect(r.map(x => [x.player_key, x.finish_position])).toEqual([['n:a', 1], ['n:b', 3]]);
  });
  it('compress up moves the member behind the guest into 2nd', () => {
    const r = applyEnrollment(results, { enrollment_mode: 'opt_in', guest_rule: 'compress_up' }, new Set(['n:a', 'n:b']));
    expect(r.find(x => x.player_key === 'n:b').finish_position).toBe(2);
  });
});

describe('deal / chop points', () => {
  const results = [
    { player_key: 'n:a', finish_position: 1, entry_ids: ['e1'] },
    { player_key: 'n:b', finish_position: 2, entry_ids: ['e2'] },
    { player_key: 'n:c', finish_position: 3, entry_ids: ['e3'] },
    { player_key: 'n:d', finish_position: 4, entry_ids: ['e4'] },
  ];
  const table = { 1: 100, 2: 70, 3: 50 };
  const deal = { players: [{ entry_id: 'e1', chips: 10 }, { entry_id: 'e2', chips: 90 }, { entry_id: 'e3', chips: 50 }] };
  it('equal split: (100 + 70 + 50) / 3 each', () => {
    const shares = chopPlacementShares(results, deal, 'split_equal', p => table[p] || 0);
    expect(shares.get('n:a')).toBeCloseTo(73.333, 2);
    expect(shares.get('n:c')).toBeCloseTo(73.333, 2);
    expect(shares.has('n:d')).toBe(false);
  });
  it('chip leader takes 1st, the rest split', () => {
    const shares = chopPlacementShares(results, deal, 'chip_leader_order', p => table[p] || 0);
    expect(shares.get('n:b')).toBe(100);
    expect(shares.get('n:a')).toBe(60);
  });
  it('official order changes nothing', () => {
    expect(chopPlacementShares(results, deal, 'official_order', p => table[p] || 0)).toBeNull();
  });
  it('scoreEventForLeague credits the chop to the dealers', () => {
    const league = { id: 'L', scoring_system: V2({ deal_chop_rule: 'split_equal', points_by_place: { 1: 100, 2: 70, 3: 50 }, participation: 0 }) };
    const cfg = parseLeagueConfig(league.scoring_system);
    const t = { id: 'T', venue_id: 1, buyin_amount: 0, settings: { approved_deal: deal } };
    const ents = [entry('e1', 'A', 1), entry('e2', 'B', 2), entry('e3', 'C', 3), entry('e4', 'D', 4)];
    const rows = scoreEventForLeague({ league, cfg, tournament: t, entries: ents, dateKey: '2026-12-01' });
    const pts = Object.fromEntries(rows.map(r => [r.player_name, r.points]));
    expect(pts.A).toBe(73);
    expect(pts.B).toBe(73);
    expect(pts.C).toBe(73);
  });
});

describe('scoring an event: exclusions, majors, re-entry cap, withholding', () => {
  const league = { id: 'L', scoring_system: V2({ points_by_place: { 1: 100, 2: 50 }, participation: 10, max_reentries: 1, withholding_pct: 10, withholding_flat: 2 }) };
  const cfg = parseLeagueConfig(league.scoring_system);
  const t = { id: 'T', venue_id: 1, buyin_amount: 100, settings: {} };
  const ents = [entry('a', 'A', 1), entry('b1', 'B', null), entry('b2', 'B', null), entry('b3', 'B', 2)];
  it('excluded events score nothing', () => {
    expect(scoreEventForLeague({ league, cfg, tournament: t, entries: ents, override: { excluded: true } })).toBeNull();
  });
  it('a 2x major doubles the score and records the multiplier', () => {
    const rows = scoreEventForLeague({ league, cfg, tournament: t, entries: ents, override: { points_multiplier: 2 } });
    const a = rows.find(r => r.player_name === 'A');
    expect(a.points).toBe(220);
    expect(Number(a.multiplier)).toBe(2);
  });
  it('a player past the re-entry cap scores zero; withholding follows entries', () => {
    const rows = scoreEventForLeague({ league, cfg, tournament: t, entries: ents });
    const b = rows.find(r => r.player_name === 'B');
    expect(b.points).toBe(0);
    expect(b.withheld_amount).toBe(36);
    expect(rows.find(r => r.player_name === 'A').withheld_amount).toBe(12);
  });
  it('linked-only leagues ignore events not scheduled for them', () => {
    const linked = { id: 'L2', scoring_system: V2({ event_filter: 'linked_events' }) };
    expect(scoreEventForLeague({ league: linked, cfg: parseLeagueConfig(linked.scoring_system), tournament: t, entries: ents })).toBeNull();
    const t2 = { ...t, settings: { league_ids: ['L2'] } };
    expect(scoreEventForLeague({ league: linked, cfg: parseLeagueConfig(linked.scoring_system), tournament: t2, entries: ents })).not.toBeNull();
  });
  it('a division ceiling keeps high-roller events out', () => {
    const grind = { id: 'G', scoring_system: V2({ max_buyin_amount: 100 }) };
    expect(scoreEventForLeague({ league: grind, cfg: parseLeagueConfig(grind.scoring_system), tournament: t, entries: ents })).toBeNull();
  });
});

describe('standings, adjustments and movement', () => {
  const rows = [
    { player_key: 'n:a', points: 100, finish_position: 1, won: true, cashed: true, knockouts: 2, event_date: '2026-12-01' },
    { player_key: 'n:b', points: 70, finish_position: 2, cashed: true, event_date: '2026-12-01' },
    { player_key: 'n:b', points: 100, finish_position: 1, won: true, cashed: true, knockouts: 3, event_date: '2026-12-08' },
    { player_key: 'n:a', points: 10, finish_position: 12, event_date: '2026-12-08' },
  ];
  it('adds adjustments and imports after best-N, and counts final tables and knockouts', () => {
    const st = standingsFromResults(rows, V2({ best_n_events: 1 }), { adjustments: [{ player_key: 'n:a', points_delta: 25, events_delta: 6 }, { player_key: 'n:new', points_delta: 300, player_name: 'Imported' }] });
    const a = st.find(s => s.player_key === 'n:a');
    expect(a.points).toBe(125);
    expect(a.events_played).toBe(8);
    expect(a.final_tables).toBe(1);
    expect(a.knockouts).toBe(2);
    expect(st.find(s => s.player_key === 'n:new').points).toBe(300);
  });
  it('previous rank is the order before the latest event date', () => {
    const prev = previousRanks(rows, V2());
    expect(prev.get('n:a')).toBe(1);
    expect(prev.get('n:b')).toBe(2);
  });
});

describe('cut line and CLINCHED', () => {
  const cfg = V2({ championship_enabled: true, championship_qualify_mode: 'top_n_points', championship_qualify_count: 2, planned_events: 10 });
  const st = [
    { player_key: 'a', player_name: 'A', points: 500, events_played: 8, previous_rank: 2 },
    { player_key: 'b', player_name: 'B', points: 300, events_played: 8, previous_rank: 1 },
    { player_key: 'c', player_name: 'C', points: 100, events_played: 8 },
  ];
  it('a lead no one can close with the events left is clinched', () => {
    const ranked = rankBoard(st, cfg, { eventsHeld: 8, maxPerEvent: 120 });
    expect(ranked[0].clinched).toBe(true);
    expect(ranked[1].clinched).toBe(false);
    expect(ranked[0].rank_delta).toBe(1);
    expect(ranked[1].rank_delta).toBe(-1);
    expect(ranked[2].points_from_cut).toBe(200);
  });
  it('the last event finished clinches everyone inside the cut', () => {
    const ranked = rankBoard(st, cfg, { eventsHeld: 10, maxPerEvent: 120 });
    expect(ranked.slice(0, 2).every(r => r.clinched)).toBe(true);
    expect(ranked[2].clinched).toBe(false);
  });
  it('unpaid dues keep a player out when dues are required', () => {
    const c2 = V2({ championship_enabled: true, championship_qualify_count: 2, season_dues: 50, dues_required_for_championship: true });
    const ranked = rankBoard(st, c2, { memberships: [{ player_key: 'a', dues_paid: true }, { player_key: 'b', dues_paid: false }] });
    expect(ranked[0].qualified).toBe(true);
    expect(ranked[1].qualified).toBe(false);
    expect(ranked[1].dues_paid).toBe(false);
  });
  it('max points per event and cut size are sensible', () => {
    expect(maxPointsPerEvent(V2({ points_by_place: { 1: 100 } }), { fieldSize: 20 })).toBe(110);
    expect(cutLineCount(parseLeagueConfig(V2({ championship_enabled: true, championship_qualify_mode: 'top_pct', championship_qualify_pct: 25 })), 10)).toBe(3);
  });
});

describe('awards, teams, insights and payouts', () => {
  const ranked = [
    { player_key: 'a', player_name: 'A', points: 300, events_played: 5, knockouts: 9, final_tables: 2, rank_delta: 1, team_name: 'Aces', wins: 1, cashes: 2 },
    { player_key: 'b', player_name: 'B', points: 200, events_played: 6, knockouts: 2, final_tables: 4, rank_delta: 4, team_name: 'Aces', wins: 0, cashes: 1 },
    { player_key: 'c', player_name: 'C', points: 250, events_played: 3, knockouts: 1, final_tables: 1, rank_delta: -2, team_name: 'Kings', wins: 1, cashes: 1 },
  ];
  it('names each secondary award winner', () => {
    const rows = [
      { player_key: 'a', points: 50, event_date: '2026-12-02' },
      { player_key: 'b', points: 80, event_date: '2026-12-09' },
      { player_key: 'b', points: 10, event_date: '2026-12-02' },
    ];
    const aw = secondaryAwards(rows, ranked, { now: new Date('2026-12-13T12:00:00Z') });
    expect(aw.monthly_leader.player_name).toBe('B');
    expect(aw.monthly_leader.points).toBe(90);
    expect(aw.bounty_hunter.player_name).toBe('A');
    expect(aw.iron_man.player_name).toBe('B');
    expect(aw.iron_man.perfect).toBe(true);
    expect(aw.final_table_machine.player_name).toBe('B');
    expect(aw.biggest_climber.rank_delta).toBe(4);
  });
  it('rolls players up into teams, optionally best N scores', () => {
    expect(teamStandings(ranked, V2({ teams_enabled: true })).map(t => [t.team_name, t.points])).toEqual([['Aces', 500], ['Kings', 250]]);
    expect(teamStandings(ranked, V2({ teams_enabled: true, team_counting_scores: 1 }))[0].points).toBe(300);
  });
  it('finds at-risk regulars who missed the last two events', () => {
    const ev = [];
    const dates = ['2026-11-03', '2026-11-10', '2026-11-17', '2026-11-24', '2026-12-01'];
    dates.forEach((d, i) => {
      ev.push({ tournament_id: `t${i}`, event_date: d, player_key: 'core', player_name: 'Core' });
      if (i < 3) ev.push({ tournament_id: `t${i}`, event_date: d, player_key: 'gone', player_name: 'Gone' });
    });
    const ins = attendanceInsights(ev);
    expect(ins.events).toHaveLength(5);
    expect(ins.at_risk_regulars.map(p => p.player_name)).toEqual(['Gone']);
    expect(ins.average_field).toBe(1.6);
  });
  it('applies the payout ladder to the funded pool', () => {
    const ladder = seasonPayoutLadder(ranked, 1000, V2({ payout_structure: [{ place: 1, pct: 60 }, { place: 2, pct: 40 }] }));
    expect(ladder.map(r => [r.player_name, r.amount])).toEqual([['A', 600], ['B', 400]]);
  });
  it('counts championship titles from the Hall of Fame', () => {
    expect(titleCounts([{ champion_key: 'a' }, { champion_key: 'a' }, { champion_key: 'b' }]).get('a')).toBe(2);
  });
});

describe('championship snake seeding', () => {
  it('snakes ranks across tables', () => {
    expect(snakeTables(9, 3)).toEqual([1, 2, 3, 3, 2, 1, 1, 2, 3]);
  });
  it('puts #1, #2 and #3 on different tables and never doubles a seat', () => {
    const seats = snakeSeatOrder(18, 9, 'snake', a => a);
    expect(new Set(seats.slice(0, 2).map(s => s.table)).size).toBe(2);
    const keys = seats.map(s => `${s.table}-${s.seat}`);
    expect(new Set(keys).size).toBe(18);
    expect(seats.every(s => s.seat >= 1 && s.seat <= 9)).toBe(true);
  });
});

describe('starting standings CSV', () => {
  it('reads any column order, money and quotes', () => {
    const { rows, errors } = parseStandingsCsv('Player,Wins,Total Points,Earnings\n"Smith, Mike",2,420,"$1,250"\nAnn,0,300,0\n,1,5,0');
    expect(rows).toEqual([
      { player_name: 'Smith, Mike', points: 420, wins: 2, earnings: 1250 },
      { player_name: 'Ann', points: 300, wins: 0, earnings: 0 },
    ]);
    expect(errors).toHaveLength(1);
  });
  it('needs a name and a points column', () => {
    expect(parseStandingsCsv('a,b\n1,2').errors[0]).toMatch(/Name Column/);
  });
});

describe('public views give away nothing private', () => {
  it('shortens names for the website embed', () => {
    expect(shortName('Michael James Smith')).toBe('Michael S.');
    expect(shortName('Cher')).toBe('Cher');
  });
  it('hides ids and money except on the viewer\'s own row', () => {
    const s = { rank: 1, player_key: 'p:u1', player_id: 'u1', player_name: 'A', points: 5, earnings: 900 };
    const other = publicStandingRow(s, 'u2');
    expect(other.player_id).toBeNull();
    expect(other.earnings).toBeNull();
    expect(other.player_key).not.toContain('u1');
    const mine = publicStandingRow(s, 'u1');
    expect(mine.player_id).toBe('u1');
    expect(mine.earnings).toBe(900);
    expect(mine.is_me).toBe(true);
  });
  it('builds the recap card text from the board', () => {
    const c = recapCardContent({ league: { name: 'Thursday League', season: 'Q4' }, board: { standings: [{ rank: 1, player_name: 'A', points: 10, rank_delta: 3 }], summary: { total_events: 7, events_remaining: 5, cut_line_rank: 18 } } });
    expect(c.subtitle).toBe('Q4 · Week 7 Standings');
    expect(c.movers[0]).toEqual({ name: 'A', delta: 3 });
  });
});

describe('end to end on the database fake', () => {
  it('scores a finished event with a 2x major, then excludes it, rebuilding standings each time', async () => {
    const sb = createMaxRowsSupabase({
      venues: [{ id: 7, timezone: 'America/Chicago' }],
      commander_venue_settings: [],
      commander_tournaments: [{ id: 't1', venue_id: 7, status: 'completed', scheduled_start: '2026-12-10T01:00:00.000Z', ended_at: '2026-12-10T05:00:00.000Z', buyin_amount: 50, settings: {} }],
      commander_leagues: [{ id: 'lg', venue_id: 7, venues: [], status: 'active', scoring_system: V2({ points_by_place: { 1: 100, 2: 50 }, participation: 10 }), season_start: '2026-12-01', season_end: '2026-12-31' }],
      commander_tournament_entries: [
        { id: 'a', tournament_id: 't1', player_name: 'Ann', status: 'eliminated', finish_position: 1, payout_amount: 300, bounties_collected: 1 },
        { id: 'b', tournament_id: 't1', player_name: 'Bob', status: 'eliminated', finish_position: 2, payout_amount: 100, bounties_collected: 0 },
      ],
      commander_league_event_overrides: [{ id: 'o1', league_id: 'lg', tournament_id: 't1', venue_id: 7, excluded: false, points_multiplier: 2 }],
      commander_league_event_results: [],
      commander_league_standings: [],
      commander_league_adjustments: [{ id: 'adj', league_id: 'lg', player_key: 'n:bob', player_name: 'Bob', points_delta: 15, adjustment_type: 'bonus' }],
      commander_league_memberships: [],
    });
    const out = await applyTournamentToLeagues(sb, 't1');
    expect(out.leagues).toEqual(['lg']);
    const ann = sb.tables.commander_league_standings.find(s => s.player_key === 'n:ann');
    const bob = sb.tables.commander_league_standings.find(s => s.player_key === 'n:bob');
    expect(ann.points).toBe(220);
    expect(ann.knockouts).toBe(1);
    expect(bob.points).toBe(135);

    sb.tables.commander_league_event_overrides[0].excluded = true;
    await applyTournamentToLeagues(sb, 't1');
    expect(sb.tables.commander_league_event_results).toHaveLength(0);
    expect(sb.tables.commander_league_standings.find(s => s.player_key === 'n:ann').points).toBe(0);
    // The audited adjustment still stands on its own.
    expect(sb.tables.commander_league_standings.find(s => s.player_key === 'n:bob').points).toBe(15);
  });
});
