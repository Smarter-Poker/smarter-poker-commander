/**
 * Leagues hardening (2026-12-13): every defect the leagues audit found on the
 * server, pinned so it cannot come back. Each block names the defect, why it
 * broke, and asserts the behavior (pure functions) or the absence of the
 * broken pattern (source law) that caused it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { payoutPlan, finalizationState } from '../../src/lib/commander/leagueIntegrity';
import { seasonPayoutLadder } from '../../src/lib/commander/leagueBoard';
import { leagueHomeVenue, VALID_LEAGUE_STATUSES } from '../../src/lib/commander/leagueOps';
import { rulesOnly, rulesWithSeasonState, SEASON_STATE_KEYS, parseLeagueConfig } from '../../src/lib/commander/leagueConfig';
import { staleEventRowIds } from '../../src/lib/commander/leagueStandings';
import { rankHistory, projectSeason } from '../../src/lib/commander/leaguePlayer';
import { carryoverTotals, STANDINGS_CHANGING_ACTIONS } from '../../pages/api/leagues/[id]/season.js';
import { publicPayload } from '../../pages/api/leagues/[id]/public-standings.js';
import { publicLeague, isPublicLeague } from '../../pages/api/leagues/active.js';
import { crossRoomRankings } from '../../pages/api/public/league-rankings.js';

const ROOT = join(__dirname, '..', '..');
const src = (p) => readFileSync(join(ROOT, p), 'utf8');
const LEAGUE_FILES = [
  'pages/api/leagues/[id]/season.js', 'pages/api/leagues/[id]/dispute.js', 'pages/api/leagues/[id]/join.js',
  'pages/api/leagues/[id]/index.js', 'pages/api/leagues/practice.js', 'pages/api/leagues/templates.js',
  'src/lib/commander/leagueOps.js', 'src/lib/commander/leagueAlerts.js', 'src/lib/commander/leagueStandings.js',
];

describe('one prize plan: the name on screen is the name the cage pays', () => {
  // Broke because the payouts view read the live ladder while the cage
  // payment swapped in the finalized snapshot: two sources of truth.
  const ladder = [
    { place: 1, pct: 60, amount: 600, player_key: 'p:alice', player_name: 'Alice' },
    { place: 2, pct: 40, amount: 400, player_key: 'p:bob', player_name: 'Bob' },
  ];
  it('pays exactly the frozen names and amounts after finalization', () => {
    const plan = payoutPlan({
      payout_ladder: ladder,
      finalization: { finalized: true, frozen_payouts: [
        { place: 1, pct: 60, amount: 480, player_key: 'p:bob', player_name: 'Bob' },
        { place: 2, pct: 40, amount: 320, player_key: 'p:alice', player_name: 'Alice' },
      ] },
    });
    expect(plan[0]).toMatchObject({ place: 1, player_name: 'Bob', amount: 480, provisional: false });
    expect(plan[1]).toMatchObject({ place: 2, player_name: 'Alice', amount: 320 });
  });
  it('falls back to the reviewed names for an older finalization without amounts', () => {
    const plan = payoutPlan({ payout_ladder: ladder, finalization: { finalized: true, snapshot: [{ rank: 1, player_key: 'p:bob', player_name: 'Bob' }, { rank: 2, player_key: 'p:alice', player_name: 'Alice' }] } });
    expect(plan.map(r => r.player_name)).toEqual(['Bob', 'Alice']);
    expect(plan[0].amount).toBe(600);
  });
  it('is provisional before finalization', () => {
    expect(payoutPlan({ payout_ladder: ladder, finalization: { finalized: false } })[0].provisional).toBe(true);
  });
  it('withholds a place whose player came off the board after finalization', () => {
    const plan = payoutPlan({ payout_ladder: ladder, finalization: { finalized: true, snapshot: [{ rank: 1, player_key: 'p:alice', player_name: 'Alice' }] }, removed: [{ player_key: 'p:alice' }] });
    expect(plan[0].withheld).toBe('removed_from_board');
  });
  it('freezes payouts in the finalization record', () => {
    const state = finalizationState([{ action: 'standings_finalized', created_at: '2026-12-01T00:00:00Z', payload: { review_until: '2026-12-02T00:00:00Z', standings: [], payouts: [{ place: 1, amount: 5 }] } }], { now: new Date('2026-12-03T00:00:00Z') });
    expect(state.frozen_payouts).toEqual([{ place: 1, amount: 5 }]);
  });
  it('payouts view, cage payment and archive all read payoutPlan', () => {
    const s = src('pages/api/leagues/[id]/season.js');
    expect(s).toMatch(/const plan = payoutPlan\(board\);[\s\S]{0,1500}ladder: plan\.map/);
    expect(s).toMatch(/const row = payoutPlan\(board\)\.find\(r => r\.place === place\)/);
    expect(s).toMatch(/payouts: board\.payout_ladder\.map\(r => \(\{ place: r\.place, pct: r\.pct, amount: r\.amount/);
    expect(s).toMatch(/NOT_FINALIZED', 'Publish The Final Standings Before Archiving/);
    expect(s).not.toMatch(/Pay the finalized order, not whatever the live board says today/);
  });
});

describe('the season can never pay more than was funded', () => {
  // Broke because each payout row was capped at 100% but the total never was.
  it('scales a ladder that totals more than 100% down to the pool', () => {
    const rows = seasonPayoutLadder([{ player_key: 'a' }, { player_key: 'b' }, { player_key: 'c' }], 1000, { formula_type: 'placement_table', payout_structure: [{ place: 1, pct: 60 }, { place: 2, pct: 40 }, { place: 3, pct: 30 }] });
    const total = rows.reduce((s, r) => s + r.amount, 0);
    expect(total).toBeLessThanOrEqual(1000);
    expect(rows[0].amount).toBe(461);
  });
  it('leaves a ladder at or under 100% untouched', () => {
    const rows = seasonPayoutLadder([{ player_key: 'a' }, { player_key: 'b' }], 1000, { formula_type: 'placement_table', payout_structure: [{ place: 1, pct: 60 }, { place: 2, pct: 30 }] });
    expect(rows.map(r => r.amount)).toEqual([600, 300]);
  });
});

describe('the cut line and counts use the whole board, not the rows asked for', () => {
  // Broke because the board was sliced to `limit` BEFORE the cut line, player
  // count and prize ladder were worked out.
  it('ranks first, then slices', () => {
    const s = src('src/lib/commander/leagueBoard.js');
    expect(s).toMatch(/const allRanked = rankBoard\(/);
    expect(s).toMatch(/const ranked = allRanked\.slice\(/);
    expect(s).toMatch(/cutLineCount\(cfg, allRanked\.length\)/);
    expect(s).toMatch(/total_players: allRanked\.length/);
    expect(s).toMatch(/seasonPayoutLadder\(allRanked, pool, cfg\)/);
  });
});

describe('published standings stay what players reviewed', () => {
  // Broke because adjustments, merges and overrides were accepted after the
  // standings were published, so the board drifted from the reviewed copy.
  it('refuses every points-moving action while finalized', () => {
    for (const a of ['adjust', 'void_adjustment', 'import_standings', 'merge_players', 'undo_merge', 'event_override', 'enroll', 'unenroll', 'cancel_week', 'restore_week', 'move_player']) {
      expect(STANDINGS_CHANGING_ACTIONS).toContain(a);
    }
    expect(src('pages/api/leagues/[id]/season.js')).toMatch(/STANDINGS_CHANGING_ACTIONS\.includes\(action\) && await standingsArePublished\(league\)/);
  });
});

describe('a league row is always filed under a real room', () => {
  // Broke because writes used league.venue_id alone, and 3 of 4 live
  // leagues carry only a venues list: rows were written to venue 0.
  it('uses the venues list when venue_id is empty', () => {
    expect(leagueHomeVenue({ venue_id: null, venues: [1996] })).toBe(1996);
  });
  it('prefers the acting staff room only when it is one of the league rooms', () => {
    expect(leagueHomeVenue({ venue_id: null, venues: [10, 20] }, { venue_id: 20 })).toBe(20);
    expect(leagueHomeVenue({ venue_id: null, venues: [10] }, { venue_id: 99 })).toBe(10);
  });
  it('never invents venue 0', () => {
    expect(leagueHomeVenue({ venue_id: null, venues: [] })).toBeNull();
  });
  it('no league write falls back to venue 0', () => {
    for (const f of LEAGUE_FILES) {
      const s = src(f);
      expect(s, f).not.toMatch(/Number\(league\.venue_id\) \|\| 0/);
      expect(s, f).not.toMatch(/venue_id \?\? (league|target|created)\.venue_id\) \|\| 0/);
    }
  });
});

describe('rules edits never carry season state', () => {
  // Broke because the builder sent back its own (possibly stale) copy of
  // cancelled weeks and moves, and Duplicate copied every season-only key.
  it('keeps the league\'s current season state over a stale editor copy', () => {
    const existing = { formula_type: 'placement_table', cancelled_weeks: [{ date: '2026-11-26', reason: 'Holiday' }], moved_out: { 'n:x': '11111111-2222-3333-4444-555555555555' }, player_aliases: { 'n:a': 'p:1' }, rules_locked: true };
    const incoming = { formula_type: 'placement_table', season_dues: 25, cancelled_weeks: [], moved_out: {}, player_aliases: {}, rules_locked: false };
    const out = rulesWithSeasonState(incoming, existing);
    expect(out.season_dues).toBe(25);
    expect(out.cancelled_weeks).toEqual([{ date: '2026-11-26', reason: 'Holiday' }]);
    expect(out.moved_out).toEqual({ 'n:x': '11111111-2222-3333-4444-555555555555' });
    expect(out.player_aliases).toEqual({ 'n:a': 'p:1' });
    expect(out.rules_locked).toBe(true);
  });
  it('a copy (duplicate, template, next season) starts with rules only', () => {
    const out = rulesOnly({ formula_type: 'placement_table', season_dues: 25, cancelled_weeks: ['2026-11-26'], moved_out: { a: 'b' }, rules_locked: true });
    for (const k of SEASON_STATE_KEYS) expect(out[k]).toBeUndefined();
    expect(out.season_dues).toBe(25);
  });
  it('create, update, templates and preview all go through the helpers', () => {
    expect(src('pages/api/leagues/index.js')).toMatch(/const cleanScoring = rulesOnly\(scoring_system\)/);
    expect(src('pages/api/leagues/index.js')).toMatch(/VALID_LEAGUE_STATUSES\.includes\(createStatus\)/);
    expect(src('pages/api/leagues/[id]/index.js')).toMatch(/rulesWithSeasonState\(incoming, existing\.scoring_system\)/);
    expect(src('pages/api/leagues/templates.js')).toMatch(/return rulesOnly\(scoring\)/);
    expect(src('pages/api/leagues/[id]/season.js')).toMatch(/const proposed = rulesWithSeasonState\(body\.scoring_system, league\.scoring_system\)/);
    expect(VALID_LEAGUE_STATUSES).toContain('active');
  });
});

describe('player names never reach a database filter string', () => {
  // Broke because stale event rows were deleted with a PostgREST "not in"
  // filter built from player keys: a quote or backslash in a walk-in's name
  // made the filter miss the row it was meant to keep, deleting it.
  it('finds stale rows in JS, quotes and backslashes included', () => {
    const rows = [
      { id: '1', player_key: 'n:john "jj" smith' },
      { id: '2', player_key: 'n:back\\slash' },
      { id: '3', player_key: 'n:gone, player' },
    ];
    expect(staleEventRowIds(rows, ['n:john "jj" smith', 'n:back\\slash'])).toEqual(['3']);
  });
  it('no league file builds an in/not-in filter from player keys', () => {
    for (const f of LEAGUE_FILES) {
      expect(src(f), f).not.toMatch(/\.not\('player_key', 'in'/);
      expect(src(f), f).not.toMatch(/player_key[^\n]*\.join\(','\)/);
    }
  });
});

describe('division moves', () => {
  // Broke because carried points were typed "import" (wiped by a Replace
  // import) and moving back never cleared the return division's moved flag.
  it('carries points under their own type, tagged with where they came from', () => {
    const s = src('pages/api/leagues/[id]/season.js');
    expect(s).toMatch(/adjustment_type: 'carryover'/);
    expect(s).toMatch(/\[from:\$\{league\.id\}\] Carried over from/);
    expect(s).toMatch(/delete rest\[key\];[\s\S]{0,120}saveScoring\(sb, target, \{ moved_out: rest \}\)/);
  });
  it('subtracts what was brought in from the target when moving back', () => {
    expect(carryoverTotals([{ points_delta: 100, events_delta: 3 }, { points_delta: 20 }])).toMatchObject({ points: 120, events: 3 });
  });
});

describe('only players in the race can hold the cage', () => {
  // Broke because any signed-in account could open a dispute on any public
  // league, and one open dispute holds every season payout.
  it('dispute requires a standing or an enrolled roster row, and refuses practice', () => {
    const s = src('pages/api/leagues/[id]/dispute.js');
    expect(s).toMatch(/if \(!st && !mem\?\.enrolled\)/);
    expect(s).toMatch(/NOT_IN_LEAGUE/);
    expect(s).toMatch(/if \(cfg\.practice\) return res\.status\(404\)/);
  });
});

describe('public routes never send ids or season state', () => {
  // Broke because public reads sent the whole rules JSON (merges hold account
  // and member ids) and the Hall of Fame podium kept raw player keys.
  it('publicLeague strips season state and isPublicLeague hides practice', () => {
    const out = publicLeague({ id: 'L', status: 'active', scoring_system: { formula_type: 'placement_table', player_aliases: { 'p:1': 'm:2' }, moved_out: { 'p:1': 'L2' } } });
    expect(out.scoring_system.player_aliases).toBeUndefined();
    expect(out.scoring_system.moved_out).toBeUndefined();
    expect(isPublicLeague({ status: 'active', scoring_system: { formula_type: 'placement_table', practice: true } })).toBe(false);
    expect(isPublicLeague({ status: 'draft', scoring_system: {} })).toBe(false);
    expect(isPublicLeague({ status: 'active', scoring_system: { formula_type: 'placement_table' } })).toBe(true);
  });
  it('publicPayload drops keys and ids at any depth and shortens names for visitors', () => {
    const payload = { hall_of_fame: [{ champion_key: 'p:1', champion_name: 'Michael Smith', podium: [{ player_key: 'p:1', player_name: 'Michael Smith', points: 9 }] }], events: [{ winner_name: 'Ann Lee', player_id: 'x' }] };
    const anon = publicPayload(payload, { anonymous: true });
    expect(JSON.stringify(anon)).not.toMatch(/p:1|player_key|champion_key|player_id/);
    expect(anon.hall_of_fame[0].podium[0].player_name).toBe('Michael S.');
    expect(anon.events[0].winner_name).toBe('Ann L.');
    const signedIn = publicPayload(payload, { anonymous: false });
    expect(signedIn.hall_of_fame[0].champion_name).toBe('Michael Smith');
    expect(JSON.stringify(signedIn)).not.toMatch(/player_key/);
  });
  it('the list filters by room in the query and every public route hides practice leagues', () => {
    const a = src('pages/api/leagues/active.js');
    expect(a).toMatch(/q = q\.or\(`venue_id\.eq\./);
    expect(a).toMatch(/isPublicLeague\(l\)/);
    expect(a).toMatch(/\.\.\.publicLeague\(league\)/);
    expect(src('pages/api/leagues/[id]/index.js')).toMatch(/!isPublicLeague\(league\)/);
    expect(src('pages/api/leagues/[id]/index.js')).not.toMatch(/Would come from events table/);
    expect(src('pages/api/leagues/[id]/join.js')).toMatch(/!isPublicLeague\(league\)/);
    expect(src('pages/api/leagues/[id]/my-season.js')).toMatch(/board\.config\.practice/);
    expect(src('pages/api/leagues/my.js')).toMatch(/isPublicLeague\(r\.commander_leagues\)/);
  });
});

describe('the player\'s own season', () => {
  it('marks weeks a player sat out instead of showing a +0 result', () => {
    const rows = [
      { tournament_id: 't1', player_key: 'p:a', points: 50, event_date: '2026-11-01', finish_position: 1 },
      { tournament_id: 't2', player_key: 'p:b', points: 50, event_date: '2026-11-08', finish_position: 1 },
    ];
    const h = rankHistory(rows, { formula_type: 'placement_table' }, 'p:a');
    expect(h.find(e => e.event_date === '2026-11-08')).toMatchObject({ played: false, points: null });
    expect(h.find(e => e.event_date === '2026-11-01')).toMatchObject({ played: true, points: 50 });
  });
  it('does not call a finished season a simulation', () => {
    const out = projectSeason([{ player_key: 'p:a', points: 10, events_played: 1 }], [], { cutN: 1, eventsHeld: 1, eventsRemaining: 0 }).get('p:a');
    expect(out.simulations).toBe(0);
    expect(out.settled).toBe(true);
  });
  it('an enrolled member who has not played still gets a season, and joining counts earlier finishes', () => {
    expect(src('pages/api/leagues/[id]/my-season.js')).toMatch(/membership\?\.enrolled \? \{/);
    const j = src('pages/api/leagues/[id]/join.js');
    expect(j).toMatch(/if \(member\?\.enrolled\)/);
    expect(j).toMatch(/enrollment_mode !== 'auto'[\s\S]{0,200}forceRecompute: true/);
  });
  it('My Leagues reads rank, qualified and clinched from the ranked board', () => {
    const s = src('pages/api/leagues/my.js');
    expect(s).toMatch(/loadLeagueBoard\(getSupabase\(\), r\.commander_leagues\.id/);
    expect(s).toMatch(/rank: mine\?\.rank \?\? null/);
  });
});

describe('every ranking uses the one board', () => {
  // Broke because check-in badges and the platform ranking each re-ranked
  // raw rows their own way (everyone "Clinched", excluded players listed).
  it('player badges and the platform ranking load the league board', () => {
    const b = src('pages/api/leagues/player-badges.js');
    expect(b).toMatch(/loadLeagueBoard\(sb, lg\.id/);
    expect(b).not.toMatch(/rankBoard\(live, cfg, \{\}\)/);
    const r = src('pages/api/public/league-rankings.js');
    expect(r).toMatch(/loadLeagueBoard\(sb, lg\.id/);
    expect(r).toMatch(/exclusion_check_failed\) continue/);
  });
  it('the platform ranking keeps each board\'s own order', () => {
    const out = crossRoomRankings([{ id: 'L', name: 'L' }], [
      { league_id: 'L', player_id: 'u1', player_name: 'Tie Breaker', points: 100, rank: 1, events_played: 2 },
      { league_id: 'L', player_id: 'u2', player_name: 'Same Points', points: 100, rank: 2, events_played: 2 },
    ]);
    expect(out[0].name).toBe('Tie B.');
  });
});

describe('money writes finish on retry instead of refusing forever', () => {
  // Broke because a failure after the cage row (tax event or audit) left the
  // place unpaid on screen while every retry hit the duplicate cage row.
  it('pay_place and dues recover the existing cage row and the tax event is idempotent', () => {
    const s = src('pages/api/leagues/[id]/season.js');
    expect(s).toMatch(/if \(ledger\.duplicate\) \{[\s\S]{0,500}promo-payout:league:\$\{league\.id\}:place:\$\{place\}/);
    expect(s).not.toMatch(/Is Already On The Cage Ledger`\);/);
    expect(s).toMatch(/const taxMarker = `\[league-prize:/);
    expect(s).toMatch(/like\('notes', `\$\{taxMarker\}%`\)/);
    expect(s).toMatch(/cageTx = prior\[0\];\s*recovered = true;/);
  });
});

describe('smaller action fixes', () => {
  it('merge folds every duplicate roster row (no early break)', () => {
    const s = src('pages/api/leagues/[id]/season.js');
    expect(s).toMatch(/keptMember = \{ \.\.\.m, player_key: to \};/);
  });
  it('only a league-seated qualifier can be marked a no-show', () => {
    expect(src('pages/api/leagues/[id]/season.js')).toMatch(/String\(gone\.metadata\?\.league_qualifier_of \|\| ''\) !== String\(league\.id\)/);
  });
  it('recording the recap card needs a supervisor', () => {
    expect(src('pages/api/leagues/[id]/season.js')).toMatch(/async function actRecapShared[\s\S]{0,120}requireRole\(res, staff, LEAGUE_SUPERVISOR_ROLES/);
  });
  it('the TV can read stored standings without re-scoring every poll', () => {
    expect(src('pages/api/leagues/[id]/standings.js')).toMatch(/String\(req\.query\.sync \?\? '1'\) !== '0'/);
  });
  it('season-once alerts are deduplicated per league and player with no time window', () => {
    const s = src('src/lib/commander/leagueAlerts.js');
    expect(s).toMatch(/\.eq\('metadata->>league_id', String\(league\.id\)\)/);
    expect(s).not.toMatch(/200 \* 86400000/);
  });
  it('a truncated season read never deletes results', () => {
    expect(src('src/lib/commander/leagueStandings.js')).toMatch(/if \(forceRecompute && !readWasTruncated\)/);
  });
  it('parseLeagueConfig still exposes practice', () => {
    expect(parseLeagueConfig({ formula_type: 'placement_table', practice: true }).practice).toBe(true);
  });
});
