/**
 * Poker Leagues Phase 7 Unit & Contract Test Suite (2026-12-15)
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeBoardEtag,
  buildPreFinaleReadinessGate,
  buildSeasonHealthMetrics,
  buildBiggestMoversAndBubbleWatch,
  buildAllTimeVenueLeaderboard,
  isInQuietHours,
  selectBroadcastSegment,
  isWithinEarlyBirdWindow,
  formatPublicStandingsCsv,
} from '../../src/lib/commander/leaguePhase7.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

describe('Phase 7 — Pre-Finale Readiness Gate', () => {
  it('passes cleanly when no blockers, no unpaid dues, and no W-2G threshold payouts', () => {
    const gate = buildPreFinaleReadinessGate({
      board: {
        summary: { cut_line_rank: 2 },
        standings: [
          { rank: 1, player_key: 'p:1', player_name: 'Alice', points: 200, qualified: true },
          { rank: 2, player_key: 'p:2', player_name: 'Bob', points: 180, qualified: true },
          { rank: 3, player_key: 'p:3', player_name: 'Cara', points: 150, qualified: false },
        ],
      },
      disputes: [{ id: 'd1', status: 'resolved' }],
      unscoredEvents: [{ id: 'e1', status: 'completed', scored: true, excluded: false }],
      duesMembers: [
        { player_key: 'p:1', dues_paid: true },
        { player_key: 'p:2', dues_paid: true },
      ],
      payoutLadder: [{ place: 1, amount: 1500, player_key: 'p:1', player_name: 'Alice' }],
      cfgInput: { season_dues: 50 },
    });
    expect(gate.ready).toBe(true);
    expect(gate.blocker_count).toBe(0);
    expect(gate.warning_count).toBe(0);
    expect(gate.w2g_alerts).toEqual([]);
  });

  it('blocks on unscored events & open disputes and flags W-2G >= $5,000 payouts and cut-line ties', () => {
    const gate = buildPreFinaleReadinessGate({
      board: {
        summary: { cut_line_rank: 2 },
        standings: [
          { rank: 1, player_key: 'p:1', player_name: 'Alice', points: 200, qualified: true },
          { rank: 2, player_key: 'p:2', player_name: 'Bob', points: 180, qualified: true },
          { rank: 3, player_key: 'p:3', player_name: 'Cara', points: 180, qualified: false },
        ],
      },
      disputes: [{ id: 'd1', status: 'open' }],
      unscoredEvents: [{ id: 'e2', status: 'completed', scored: false, excluded: false }],
      duesMembers: [{ player_key: 'p:1', dues_paid: true }],
      payoutLadder: [{ place: 1, amount: 6000, player_key: 'p:1', player_name: 'Alice' }],
      cfgInput: { season_dues: 50 },
    });
    expect(gate.ready).toBe(false);
    expect(gate.blocker_count).toBe(2);
    expect(gate.warning_count).toBe(3);
    expect(gate.w2g_alerts.length).toBe(1);
    expect(gate.w2g_alerts[0].requires_w2g).toBe(true);
    expect(gate.unpaid_qualifiers.map((u) => u.player_key)).toEqual(['p:2']);
  });
});

describe('Phase 7 — Season Health, Bubble Watch & All-Time Career Leaderboard', () => {
  it('computes season health grade, retention %, dues %, and competitiveness', () => {
    const health = buildSeasonHealthMetrics({
      board: {
        summary: { prize_pool: 4000 },
        standings: [
          { rank: 1, player_key: 'p:1', points: 100, events_played: 5 },
          { rank: 2, player_key: 'p:2', points: 92, events_played: 4 },
          { rank: 3, player_key: 'p:3', points: 88, events_played: 3 },
          { rank: 4, player_key: 'p:4', points: 80, events_played: 1 },
        ],
      },
      memberships: [
        { player_key: 'p:1', enrolled: true, dues_paid: true },
        { player_key: 'p:2', enrolled: true, dues_paid: true },
        { player_key: 'p:3', enrolled: true, dues_paid: true },
        { player_key: 'p:4', enrolled: true, dues_paid: false },
      ],
      eventRows: [
        { tournament_id: 't1' }, { tournament_id: 't1' },
        { tournament_id: 't2' }, { tournament_id: 't2' }, { tournament_id: 't2' },
      ],
      cfgInput: { season_dues: 50 },
    });
    expect(health.repeat_retention_pct).toBe(75);
    expect(health.dues_collection_pct).toBe(75);
    expect(health.competitiveness_score).toBe(80);
    expect(health.events_scored).toBe(2);
    expect(health.average_field_size).toBe(2.5);
    expect(['A', 'B']).toContain(health.grade);
  });

  it('extracts biggest climbers, sliders, and bubble watch around cut line', () => {
    const bw = buildBiggestMoversAndBubbleWatch(
      [
        { rank: 1, player_name: 'A One', points: 300, rank_delta: 0, qualified: true, clinched: true },
        { rank: 2, player_name: 'B Two', points: 220, rank_delta: 4, qualified: true, clinched: false },
        { rank: 3, player_name: 'C Three', points: 210, rank_delta: -2, qualified: false, clinched: false, points_from_cut: 10 },
        { rank: 4, player_name: 'D Four', points: 195, rank_delta: 3, qualified: false, clinched: false, points_from_cut: 25 },
      ],
      2
    );
    expect(bw.biggest_climbers[0].name).toBe('B Two');
    expect(bw.biggest_sliders[0].name).toBe('C Three');
    expect(bw.bubble_watch.length).toBe(4);
    expect(bw.bubble_watch.find((x) => x.rank === 3)?.position_vs_cut).toBe('outside');
    expect(bw.bubble_watch.find((x) => x.rank === 3)?.gap_to_cut).toBe(10);
  });

  it('aggregates all-time career leaderboard across seasons and ranks titles first', () => {
    const career = buildAllTimeVenueLeaderboard({
      standingRows: [
        { league_id: 'l1', player_key: 'p:1', player_name: 'Alice Smith', points: 400, events_played: 10, wins: 2, cashes: 5 },
        { league_id: 'l2', player_key: 'p:1', player_name: 'Alice Smith', points: 350, events_played: 8, wins: 1, cashes: 4 },
        { league_id: 'l1', player_key: 'p:2', player_name: 'Bob Jones', points: 900, events_played: 12, wins: 3, cashes: 8 },
      ],
      hallOfFame: [{ champion_key: 'p:1' }],
    });
    expect(career[0].player_key).toBe('p:1');
    expect(career[0].championship_titles).toBe(1);
    expect(career[0].career_points).toBe(750);
    expect(career[0].seasons_played).toBe(2);
    expect(career[1].player_key).toBe('p:2');
  });
});

describe('Phase 7 — Segmented Broadcast, Early-Bird Window, ETag & CSV Export', () => {
  it('enforces RG self-exclusion, opt-out, and quiet hours in broadcast segmentation', () => {
    expect(isInQuietHours(23 * 60, '22:00', '08:00')).toBe(true);
    expect(isInQuietHours(14 * 60, '22:00', '08:00')).toBe(false);

    const res = selectBroadcastSegment({
      segment: 'bubble',
      cutLineRank: 2,
      nowMinutes: 23 * 60,
      standings: [
        { rank: 1, player_key: 'p:u1', player_id: 'u1', player_name: 'Eligible', points: 100 },
        { rank: 2, player_key: 'p:u2', player_id: 'u2', player_name: 'Excluded', points: 95 },
        { rank: 3, player_key: 'p:u3', player_id: 'u3', player_name: 'OptedOut', points: 90 },
        { rank: 4, player_key: 'p:u4', player_id: 'u4', player_name: 'Quiet', points: 85 },
      ],
      excludedUserIds: new Set(['u2']),
      prefsByUserId: new Map([
        ['u3', { cutline_alerts_enabled: false, quiet_hours_start: '22:00', quiet_hours_end: '08:00' }],
        ['u4', { cutline_alerts_enabled: true, quiet_hours_start: '22:00', quiet_hours_end: '08:00' }],
      ]),
    });
    expect(res.eligible.map((e) => e.user_id)).toEqual(['u1']);
    expect(res.skipped_excluded).toBe(1);
    expect(res.skipped_opt_out).toBe(1);
    expect(res.skipped_quiet_hours).toBe(1);
  });

  it('validates early-bird check-in cutoff window', () => {
    expect(isWithinEarlyBirdWindow('2026-12-15T18:40:00Z', '2026-12-15T19:00:00Z', 15)).toBe(true);
    expect(isWithinEarlyBirdWindow('2026-12-15T18:50:00Z', '2026-12-15T19:00:00Z', 15)).toBe(false);
  });

  it('generates deterministic ETags and CSV-injection-hardened public CSV', () => {
    const e1 = computeBoardEtag({ a: 1, b: [2, 3] });
    const e2 = computeBoardEtag({ a: 1, b: [2, 3] });
    expect(e1).toBe(e2);
    expect(e1.startsWith('"lb-')).toBe(true);

    const csv = formatPublicStandingsCsv([
      { rank: 1, name: '=SUM(A1)', points: 120, events_played: 3, wins: 1, qualified: true, clinched: false, team_name: 'Aces' },
    ]);
    expect(csv).toContain("'=SUM(A1)");
    expect(csv).toContain('Rank,Player,Points,Events,Wins,Qualified,Clinched,Team');
  });

  it('wires Phase 7 cron in vercel.json and normalized tables in migration & routes', () => {
    const vercel = JSON.parse(read('vercel.json'));
    expect(vercel.crons.some((c) => c.path === '/api/cron/league-automation' && c.schedule === '15 * * * *')).toBe(true);

    const sql = read('supabase/migrations/20261215143500_commander_leagues_phase7_normalized.sql');
    for (const tbl of [
      'commander_league_board_snapshots',
      'commander_league_sponsor_events',
      'commander_league_notification_prefs',
      'commander_league_roster_requests',
    ]) {
      expect(sql).toContain(tbl);
    }
    expect(sql).toContain('commander_league_sponsor_roi');

    const sponsorTrack = read('pages/api/public/league-sponsor-track.js');
    expect(sponsorTrack).toContain('commander_league_sponsor_events');

    const notifPrefs = read('pages/api/leagues/notification-prefs.js');
    expect(notifPrefs).toContain('commander_league_notification_prefs');

    const rosterReq = read('pages/api/leagues/roster-request.js');
    expect(rosterReq).toContain('commander_league_roster_requests');

    const publicStandings = read('pages/api/public/league-standings.js');
    expect(publicStandings).toContain('formatPublicStandingsCsv');
    expect(publicStandings).toContain('if-none-match');

    // Regression guard: commander_leagues.venues is jsonb, so PostgREST must use venues.cs.[id] (never .contains('venues', [id]))
    const careerApi = read('pages/api/public/league-career.js');
    expect(careerApi).toContain('venues.cs.[');
    expect(careerApi).not.toContain(".contains('venues'");
    const seasonApi = read('pages/api/leagues/[id]/season.js');
    expect(seasonApi).not.toContain(".contains('venues'");
  });
});
