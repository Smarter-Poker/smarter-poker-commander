/**
 * Poker Leagues phase 3 (2026-12-13): race integrity.
 */
import { describe, it, expect } from 'vitest';
import {
  removedFromBoard, cutLineTie, disputesFromAudit, finalizationState, collusionSignals, nextAlternate,
} from '../../src/lib/commander/leagueIntegrity';
import { rankBoard } from '../../src/lib/commander/leagueBoard';
import { sanitizeScoringSystemInput, parseLeagueConfig } from '../../src/lib/commander/leagueConfig';

const cfg = (x = {}) => sanitizeScoringSystemInput({ version: 2, formula_type: 'placement_table', ...x });

describe('who is off the board', () => {
  it('removes self-excluded and moved players, by profile or member id', () => {
    const st = [
      { player_key: 'p:1', player_id: '1' }, { player_key: 'm:9', member_id: '9' }, { player_key: 'n:ok' }, { player_key: 'n:moved' },
    ];
    const r = removedFromBoard(st, { excludedIds: ['1', '9'], movedOut: { 'n:moved': '00000000-0000-0000-0000-000000000001' } });
    expect([...r.keys()].sort()).toEqual(['m:9', 'n:moved', 'p:1']);
    expect(r.get('n:moved').reason).toBe('moved');
    expect(r.get('p:1').reason).toBe('excluded');
  });
});

describe('cut line ties', () => {
  const ranked = [
    { rank: 1, player_key: 'a', player_name: 'A', points: 300, wins: 1 },
    { rank: 2, player_key: 'b', player_name: 'B', points: 200, wins: 2, cashes: 3 },
    { rank: 3, player_key: 'c', player_name: 'C', points: 200, wins: 1, cashes: 3 },
  ];
  it('names the tiebreaker that decided it', () => {
    const t = cutLineTie(ranked, 2, ['wins', 'cashes']);
    expect(t.decided_by).toBe('wins');
    expect(t.players.map(p => p.player_name)).toEqual(['B', 'C']);
    expect(t.message).toMatch(/Decided By/);
  });
  it('says when every tiebreaker is level', () => {
    expect(cutLineTie(ranked, 2, ['cashes']).decided_by).toBeNull();
  });
  it('no tie, no notice', () => {
    expect(cutLineTie(ranked, 1, ['wins'])).toBeNull();
  });
});

describe('disputes and the review window', () => {
  const t0 = '2026-12-01T00:00:00.000Z';
  const rows = [
    { id: 'f1', action: 'standings_finalized', actor_name: 'Mgr', created_at: t0, payload: { review_until: '2026-12-03T00:00:00.000Z', standings: [{ rank: 1, player_key: 'a', player_name: 'A' }] } },
    { id: 'd1', action: 'dispute_opened', created_at: '2026-12-01T05:00:00.000Z', payload: { player_key: 'b', player_name: 'B', message: 'Missing week 3' } },
  ];
  it('holds payouts while the window is open or a dispute is unanswered', () => {
    expect(finalizationState(rows, { now: new Date('2026-12-02T00:00:00Z') })).toMatchObject({ finalized: true, window_open: true, payable: false });
    expect(finalizationState(rows, { now: new Date('2026-12-04T00:00:00Z') })).toMatchObject({ window_open: false, open_disputes: 1, payable: false });
    const answered = [...rows, { id: 'r1', action: 'dispute_resolved', actor_name: 'TD', created_at: '2026-12-02T00:00:00Z', payload: { dispute_id: 'd1', resolution: 'Added week 3' } }];
    expect(finalizationState(answered, { now: new Date('2026-12-04T00:00:00Z') })).toMatchObject({ payable: true });
    expect(disputesFromAudit(answered)[0]).toMatchObject({ status: 'resolved', resolution: 'Added week 3', resolved_by: 'TD' });
  });
  it('a reopen after publishing cancels the finalization', () => {
    const re = [...rows, { id: 'x', action: 'standings_reopened', created_at: '2026-12-01T06:00:00.000Z', payload: {} }];
    expect(finalizationState(re).finalized).toBe(false);
  });
});

describe('soft-play signals', () => {
  it('flags repeat chops, always-just-behind and repeat knockouts', () => {
    const ev = (i) => ({
      tournament_id: `t${i}`,
      deal_keys: ['a', 'b'],
      entries: [
        { player_key: 'a', finish_position: 1 },
        { player_key: 'b', finish_position: 2 },
        { player_key: 'c', finish_position: 3, eliminated_by_key: 'a' },
      ],
    });
    const sig = collusionSignals([ev(1), ev(2), ev(3), ev(4)], { names: new Map([['a', 'Ann'], ['b', 'Bob'], ['c', 'Cy']]) });
    expect(sig.map(s => s.type).sort()).toEqual(['always_just_behind', 'always_just_behind', 'repeat_deals', 'repeat_knockouts']);
    expect(sig.find(s => s.type === 'repeat_deals').message).toBe('Ann And Bob Have Chopped Together 4 Times');
  });
  it('stays quiet on ordinary seasons', () => {
    expect(collusionSignals([{ deal_keys: [], entries: [{ player_key: 'a', finish_position: 1 }] }])).toEqual([]);
  });
});

describe('championship alternates and cancelled weeks', () => {
  it('offers the empty seat to the first unseated player below the cut', () => {
    const ranked = [{ player_key: 'a', qualified: true, points: 9 }, { player_key: 'b', qualified: false, points: 5 }, { player_key: 'c', qualified: false, points: 4 }];
    const rules = cfg({ championship_enabled: true, championship_qualify_count: 1 });
    expect(nextAlternate(ranked, ['a'], rules).player_key).toBe('b');
    expect(nextAlternate(ranked, ['a', 'b'], rules).player_key).toBe('c');
  });
  it('relaxes only the rank cutoff for a vacant seat', () => {
    const rules = cfg({ championship_enabled:true, championship_qualify_count:1, min_events_to_qualify:3,
      season_dues:10, dues_required_for_championship:true });
    const players = [{player_key:'unpaid',points:10,events_played:3},
      {player_key:'absent',points:8,events_played:2},{player_key:'eligible',points:5,events_played:3}];
    const ranked = rankBoard(players, rules, {memberships:players.map(p => ({player_key:p.player_key, dues_paid:p.player_key !== 'unpaid'}))});
    expect(nextAlternate(ranked, [], rules)?.player_key).toBe('eligible');
    expect(nextAlternate(ranked, ['eligible'], rules)).toBeNull();
    expect(nextAlternate(ranked, [], {...rules, championship_enabled:false})).toBeNull();
    expect(nextAlternate(ranked, [], {...rules, championship_qualify_mode:'min_points', championship_min_points:7})).toBeNull();
  });
  it('a cancelled week shrinks the events left, so clinching comes sooner', () => {
    const base = { championship_enabled: true, championship_qualify_count: 1, planned_events: 3 };
    const st = [{ player_key: 'a', player_name: 'A', points: 200 }, { player_key: 'b', player_name: 'B', points: 100 }];
    expect(rankBoard(st, cfg(base), { eventsHeld: 2, maxPerEvent: 150 })[0].clinched).toBe(false);
    const withCancel = cfg({ ...base, cancelled_weeks: [{ date: '2026-12-24', reason: 'Holiday' }] });
    expect(parseLeagueConfig(withCancel).cancelled_weeks).toHaveLength(1);
    expect(rankBoard(st, withCancel, { eventsHeld: 2, maxPerEvent: 150 })[0].clinched).toBe(true);
  });
});
