import { describe, it, expect } from 'vitest';
import {
  parseLeagueConfig,
  rulesWithSeasonState,
  simulateWhatIfSeason,
  SEASON_STATE_KEYS,
} from '../../src/lib/commander/leagueConfig';
import {
  computeStreaksByPlayer,
  decorateRowWithDivisionAndBadges,
  buildLeagueIntegrityAudit,
  computeLiveProjectedStandings,
  parseLeagueCsvImport,
  buildLeagueCalendarIcs,
  summarizeSponsorRoi,
  isInsideQuietHours,
  getCachedLeagueBoard,
  setCachedLeagueBoard,
  invalidateLeagueBoardCache,
} from '../../src/lib/commander/leaguePhase6';
import { applyEnrollment } from '../../src/lib/commander/leagueStandings';
import { STANDINGS_CHANGING_ACTIONS } from '../../pages/api/leagues/[id]/season';

describe('Commander Poker Leagues Phase 6 Core Suite', () => {
  it('parses Phase 6 rules (divisions, wildcards, guest_policy, automation, defending champion) and preserves state keys', () => {
    const cfg = parseLeagueConfig({
      divisions_enabled: true,
      silver_qualify_count: 15,
      wildcard_seats: 3,
      guest_policy: 'count_field_skip_points',
      automation: { auto_reminders_hours: 4, auto_social_recap: true, auto_cutline_alerts: true },
      defending_champion_key: 'p:u-champ',
      sponsor_metrics: { surfaces: { hub: { impressions: 40, clicks: 6 } } },
    });
    expect(cfg.divisions_enabled).toBe(true);
    expect(cfg.silver_qualify_count).toBe(15);
    expect(cfg.wildcard_seats).toBe(3);
    expect(cfg.guest_policy).toBe('count_field_skip_points');
    expect(cfg.automation).toEqual({ auto_reminders_hours: 4, auto_social_recap: true, auto_cutline_alerts: true });
    expect(cfg.defending_champion_key).toBe('p:u-champ');
    expect(SEASON_STATE_KEYS).toContain('sponsor_metrics');
    expect(SEASON_STATE_KEYS).toContain('roster_requests');
    expect(SEASON_STATE_KEYS).toContain('notification_prefs');

    const merged = rulesWithSeasonState({ divisions_enabled: false }, cfg);
    expect(merged.sponsor_metrics).toEqual({ surfaces: { hub: { impressions: 40, clicks: 6 } } });
  });

  it('simulateWhatIfSeason compares 3 canonical archetypes deterministically', () => {
    const sim = simulateWhatIfSeason({ formula_type: 'logarithmic_gpi', participation: 10, final_table_bonus: 15 }, { fieldSize: 40, buyin: 100 });
    expect(sim.archetypes).toHaveLength(3);
    expect(sim.archetypes[0].points).toBeGreaterThanOrEqual(sim.archetypes[1].points);
    expect(sim.leader_id).toBe(sim.archetypes[0].id);
  });

  it('assigns Championship, Wildcard, Silver divisions and streak/milestone badges accurately', () => {
    const eventRows = [
      { player_key: 'p:1', event_date: '2026-01-01' },
      { player_key: 'p:1', event_date: '2026-01-08' },
      { player_key: 'p:1', event_date: '2026-01-15' },
      { player_key: 'p:1', event_date: '2026-01-22' },
    ];
    const streaks = computeStreaksByPlayer(eventRows);
    const cfg = parseLeagueConfig({
      divisions_enabled: true,
      silver_qualify_count: 10,
      wildcard_seats: 2,
      defending_champion_key: 'p:1',
    });

    const champ = decorateRowWithDivisionAndBadges(
      { player_key: 'p:1', qualified: true, final_tables: 3, knockouts: 6 },
      1, 18, cfg, streaks
    );
    expect(champ.division).toBe('championship');
    expect(champ.streak_weeks).toBe(4);
    expect(champ.badges).toEqual(expect.arrayContaining(['Defending Champ', 'Ironman', 'Final Table Machine', 'Bounty Hunter']));

    const wc = decorateRowWithDivisionAndBadges({ player_key: 'p:2', qualified: false }, 19, 18, cfg, streaks);
    expect(wc.division).toBe('wildcard');
    expect(wc.wildcard_seat).toBe(true);

    const silver = decorateRowWithDivisionAndBadges({ player_key: 'p:3', qualified: false }, 22, 18, cfg, streaks);
    expect(silver.division).toBe('silver');
  });

  it('buildLeagueIntegrityAudit flags duplicate players, unnoted large adjustments, and same-day duplicates', () => {
    const audit = buildLeagueIntegrityAudit({
      standings: [
        { player_key: 'p:1', player_name: 'Elena Vance', events_played: 5 },
        { player_key: 'n:elena v', player_name: 'Elena V', events_played: 1 },
      ],
      adjustments: [{ id: 'a1', player_key: 'p:1', player_name: 'Elena Vance', points_delta: 250, reason: '' }],
      eventRows: [
        { player_key: 'p:1', player_name: 'Elena Vance', tournament_id: 't1', event_date: '2026-02-01', points: 100 },
        { player_key: 'p:1', player_name: 'Elena Vance', tournament_id: 't2', event_date: '2026-02-01', points: 100 },
      ],
    });
    const types = audit.issues.map((i) => i.type);
    expect(types).toContain('duplicate_player');
    expect(types).toContain('unnoted_large_adjustment');
    expect(types).toContain('duplicate_same_day_event');
    const dup = audit.issues.find((i) => i.type === 'duplicate_player');
    expect(dup.source_key).toBe('n:elena v');
    expect(dup.target_key).toBe('p:1');
  });

  it('computeLiveProjectedStandings projects rank movement from active tournament chips', () => {
    const board = {
      config: parseLeagueConfig({ formula_type: 'placement_table', participation: 10 }),
      standings: [
        { rank: 1, player_key: 'p:1', player_name: 'Elena Vance', points: 200 },
        { rank: 2, player_key: 'p:2', player_name: 'Marcus Sterling', points: 160 },
      ],
    };
    const proj = computeLiveProjectedStandings({
      board,
      activeTournament: { id: 't-live', name: 'Friday Night NLH', buyin_amount: 100 },
      liveEntries: [
        { player_id: '2', player_name: 'Marcus Sterling', status: 'active', current_chips: 95000, knockouts: 2 },
        { player_id: '1', player_name: 'Elena Vance', status: 'active', current_chips: 45000, knockouts: 0 },
      ],
    });
    expect(proj.active).toBe(true);
    expect(proj.projected_standings[0].player_key).toBe('p:2');
    expect(proj.projected_standings[0].projected_rank).toBe(1);
    expect(proj.projected_standings[0].projected_rank_delta).toBe(1);
  });

  it('parseLeagueCsvImport matches existing players and flags malformed rows', () => {
    const csv = 'player_name,points,events,wins,cashes\nElena Vance,420,6,2,4\nNew Grinder,115,3,0,1\nBadRow,notanumber';
    const parsed = parseLeagueCsvImport(csv, [{ player_key: 'p:1', player_name: 'Elena Vance' }]);
    expect(parsed.matched_count).toBe(1);
    expect(parsed.new_count).toBe(1);
    expect(parsed.errors).toHaveLength(1);
    expect(parsed.preview_rows[0].player_key).toBe('p:1');
  });

  it('buildLeagueCalendarIcs emits valid RFC 5545 VCALENDAR with VEVENT entries', () => {
    const ics = buildLeagueCalendarIcs(
      { id: '11111111-1111-4111-8111-111111111111', name: 'Austin Championship League', season: 'Q4 2026' },
      [{ id: 't1', name: 'Week 1 Main', scheduled_start: '2026-12-20T01:00:00Z' }],
      'Austin Card House'
    );
    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).toContain('BEGIN:VEVENT');
    expect(ics).toContain('SUMMARY:Week 1 Main');
    expect(ics).toContain('LOCATION:Austin Card House');
    expect(ics).toContain('END:VCALENDAR');
  });

  it('summarizeSponsorRoi, isInsideQuietHours, guest_policy, snapshot cache, and STANDINGS_CHANGING_ACTIONS work end to end', () => {
    const roi = summarizeSponsorRoi({
      sponsor: { name: 'Lone Star Brewing' },
      sponsor_metrics: { surfaces: { hub: { impressions: 200, clicks: 15 }, embed: { impressions: 100, clicks: 5 } } },
    });
    expect(roi.totals.impressions).toBe(300);
    expect(roi.totals.clicks).toBe(20);
    expect(roi.totals.ctr_pct).toBe(6.67);

    expect(isInsideQuietHours(new Date(2026, 11, 15, 23, 30), '22:00', '08:00')).toBe(true);
    expect(isInsideQuietHours(new Date(2026, 11, 15, 14, 0), '22:00', '08:00')).toBe(false);

    const filtered = applyEnrollment(
      [{ player_key: 'p:1', finish_position: 1 }, { player_key: 'n:guest', finish_position: 2 }],
      { enrollment_mode: 'auto', guest_policy: 'count_field_skip_points', guest_rule: 'hold_slot' },
      new Set(['p:1'])
    );
    expect(filtered).toHaveLength(1);
    expect(filtered[0].player_key).toBe('p:1');

    setCachedLeagueBoard('lg-cache-1', { summary: { total_players: 12 } });
    expect(getCachedLeagueBoard('lg-cache-1')?.summary?.total_players).toBe(12);
    invalidateLeagueBoardCache('lg-cache-1');
    expect(getCachedLeagueBoard('lg-cache-1')).toBeNull();

    expect(STANDINGS_CHANGING_ACTIONS).toContain('import_csv');
    expect(STANDINGS_CHANGING_ACTIONS).toContain('merge_duplicate_alias');
  });
});
