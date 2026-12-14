import { describe, it, expect } from 'vitest';
import { summarizeLeagueNights } from '../../pages/api/leagues/[id]/season.js';
import { templateRules } from '../../pages/api/leagues/templates.js';
import { PRACTICE_PLAYERS } from '../../pages/api/leagues/practice.js';
import { parseLeagueConfig, readSponsor, buildLeagueRulesSummaryEs } from '../../src/lib/commander/leagueConfig';

describe('league nights versus other nights', () => {
  it('averages each kind of night and reports the lift', () => {
    const days = [
      { date: '2026-11-03', time_revenue: 1000, tournament_fees: 500, unique_players: 60, total_play_hours: 200 },
      { date: '2026-11-04', time_revenue: 600, unique_players: 40, total_play_hours: 120 },
      { date: '2026-11-05', time_revenue: 900, unique_players: 40, total_play_hours: 130 },
      { date: '2026-11-10', time_revenue: 1100, tournament_fees: 500, unique_players: 70, total_play_hours: 210 },
    ];
    const r = summarizeLeagueNights(days, new Set(['2026-11-03', '2026-11-10']));
    expect(r.league_nights).toEqual({ nights: 2, revenue: 1550, players: 65, hours: 205 });
    expect(r.other_nights).toEqual({ nights: 2, revenue: 750, players: 40, hours: 125 });
    expect(r.lift_pct).toBe(107);
    expect(r.player_lift_pct).toBe(63);
  });
  it('adds two rooms on the same day together', () => {
    const r = summarizeLeagueNights([
      { date: '2026-11-03', time_revenue: 100, unique_players: 10 },
      { date: '2026-11-03', time_revenue: 50, unique_players: 5 },
    ], new Set(['2026-11-03']));
    expect(r.league_nights.revenue).toBe(150);
    expect(r.league_nights.players).toBe(15);
    expect(r.other_nights).toBeNull();
    expect(r.lift_pct).toBeNull();
  });
});

describe('saved templates and next season', () => {
  it('keeps the rules and drops season-only state', () => {
    const t = templateRules({
      formula_type: 'placement_table', season_dues: 20,
      player_aliases: { 'n:a': 'p:1' }, moved_out: ['n:b'], cancelled_weeks: ['2026-11-26'], rules_locked: true,
    });
    expect(t.season_dues).toBe(20);
    expect(t.player_aliases).toBeUndefined();
    expect(t.moved_out).toBeUndefined();
    expect(t.cancelled_weeks).toBeUndefined();
    expect(t.rules_locked).toBeUndefined();
  });
});

describe('sponsor and language', () => {
  it('accepts only https links for a sponsor', () => {
    expect(readSponsor({ name: 'Acme', url: 'javascript:alert(1)', logo_url: 'http://x/y.png' })).toMatchObject({ name: 'Acme', url: null, logo_url: null });
    expect(readSponsor({ name: 'Acme', url: 'https://acme.com' }).url).toBe('https://acme.com');
  });
  it('writes the rules in Spanish when asked', () => {
    const cfg = parseLeagueConfig({ formula_type: 'placement_table', rules_language: 'es' });
    expect(cfg.rules_language).toBe('es');
    const text = buildLeagueRulesSummaryEs({ name: 'Liga Martes', season: 'Q1', scoring_system: { formula_type: 'placement_table' } });
    expect(text).toContain('Liga Martes (Q1)');
    expect(text.split('\n').length).toBeGreaterThan(2);
  });
});

describe('practice league', () => {
  it('ships a full board of clearly labelled sample players', () => {
    expect(PRACTICE_PLAYERS.length).toBeGreaterThanOrEqual(10);
    for (const [name, pts] of PRACTICE_PLAYERS) {
      expect(name.startsWith('Practice Player')).toBe(true);
      expect(pts).toBeGreaterThan(0);
    }
  });
  it('marks the league practice in its stored rules', () => {
    expect(parseLeagueConfig({ formula_type: 'placement_table', practice: true }).practice).toBe(true);
  });
});
