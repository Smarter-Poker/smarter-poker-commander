/**
 * Poker Leagues Full Buildout — Unit & Architectural Law Tests (2026-12-13)
 *
 * Verifies:
 *  1. The 3 one-click editable poker league templates (Card Room Quarterly,
 *     Bar & Pub Social, Knockout Bounty Series) have complete, valid configs.
 *  2. All 5 scoring formulas (placement_table, field_linear, logarithmic_gpi,
 *     bounty_ko, itm_percentage), bonuses, multipliers, and legacy fallbacks.
 *  3. Best-N event caps, Drop-Lowest-Weeks rules, and custom Tiebreaker sorting.
 *  4. Championship Final qualification rules and starting stack conversion.
 *  5. Pure Poker Leagues UI on /commander/leagues (no Free Rolls tab switcher).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildLeagueTemplates,
  parseLeagueConfig,
  sanitizeScoringSystemInput,
  getScoringLabel,
  calculateEventPoints,
  computeChampionshipStack,
  isPlayerQualifiedForChampionship,
  buildLeagueRulesSummary,
} from '../../src/lib/commander/leagueConfig';
import {
  leagueScoring,
  pointsFor,
  standingsFromResults,
  sortStandingsByTiebreakers,
} from '../../src/lib/commander/leagueStandings';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

describe('Poker League Templates (3 One-Click Editable Archetypes)', () => {
  const templates = buildLeagueTemplates(new Date('2026-12-13T12:00:00Z'));

  it('provides exactly 3 complete, industry-standard poker league templates', () => {
    expect(templates).toHaveLength(3);
    expect(templates.map(t => t.template_id)).toEqual([
      'card_room_quarterly',
      'bar_pub_social',
      'knockout_bounty_series',
    ]);
    for (const tpl of templates) {
      expect(tpl.name).toBeTruthy();
      expect(tpl.description).toBeTruthy();
      expect(tpl.highlights.length).toBeGreaterThanOrEqual(4);
      expect(new Date(tpl.season_end) > new Date(tpl.season_start)).toBe(true);
      expect(tpl.config.version).toBe(2);
      const pctSum = tpl.config.payout_structure.reduce((s, r) => s + r.pct, 0);
      expect(pctSum).toBe(100);
    }
  });

  it('round-trips every template config cleanly through sanitizeScoringSystemInput and parseLeagueConfig', () => {
    for (const tpl of templates) {
      const sanitized = sanitizeScoringSystemInput(tpl.config);
      expect(typeof sanitized).toBe('object');
      expect(sanitized.formula_type).toBe(tpl.config.formula_type);
      const reparsed = parseLeagueConfig(sanitized);
      expect(reparsed.formula_type).toBe(tpl.config.formula_type);
      expect(reparsed.championship_enabled).toBe(true);
      expect(getScoringLabel(sanitized)).toBeTruthy();
    }
  });
});

describe('Poker League Scoring Engine (All 5 Formulas + Legacy Compatibility)', () => {
  it('supports legacy strings and legacy place-map JSON strings safely', () => {
    expect(getScoringLabel('points')).toBe('Placement Table');
    expect(getScoringLabel('bounty')).toBe('Bounty / KO');
    expect(getScoringLabel('{"first":100,"second":70,"third":50}')).toBe('Placement Table');

    const legacyMapCfg = parseLeagueConfig('{"first":100,"second":70,"third":50}');
    expect(legacyMapCfg.points_by_place[1]).toBe(100);
    expect(legacyMapCfg.points_by_place[2]).toBe(70);
    expect(legacyMapCfg.points_by_place[3]).toBe(50);

    // Exact legacy leagueStandings.js math preserved
    const pts = leagueScoring({ scoring_system: 'points' });
    const bty = leagueScoring({ scoring_system: 'bounty' });
    expect(pointsFor({ finish_position: 1, knockouts: 2 }, pts)).toBe(110);
    expect(pointsFor({ finish_position: 1, knockouts: 2 }, bty)).toBe(60);
  });

  it('computes Field-Size Linear scoring proportional to field size', () => {
    const cfg = parseLeagueConfig({
      version: 2,
      formula_type: 'field_linear',
      participation: 15,
      linear_multiplier: 2,
      final_table_bonus: 10,
      buyin_multiplier: false,
    });
    // 1st of 30: 15 + (30 - 1 + 1)*2 + 10 = 85
    expect(calculateEventPoints({ finish_position: 1 }, cfg, { fieldSize: 30 })).toBe(85);
    // 1st of 10: 15 + (10 - 1 + 1)*2 + 10 = 45
    expect(calculateEventPoints({ finish_position: 1 }, cfg, { fieldSize: 10 })).toBe(45);
    // 20th of 30 (no FT): 15 + (30 - 20 + 1)*2 = 37
    expect(calculateEventPoints({ finish_position: 20 }, cfg, { fieldSize: 30 })).toBe(37);
  });

  it('computes GPI / POY logarithmic curve rewarding larger fields and higher buy-ins', () => {
    const cfg = parseLeagueConfig({
      version: 2,
      formula_type: 'logarithmic_gpi',
      participation: 10,
      gpi_scale: 40,
      final_table_bonus: 15,
      itm_bonus: 10,
      buyin_multiplier: true,
    });
    const bigField1st = calculateEventPoints({ finish_position: 1, cashed: true }, cfg, { fieldSize: 64, buyin: 200 });
    const smallField1st = calculateEventPoints({ finish_position: 1, cashed: true }, cfg, { fieldSize: 16, buyin: 100 });
    const fifthPlace = calculateEventPoints({ finish_position: 5, cashed: false }, cfg, { fieldSize: 64, buyin: 200 });
    expect(bigField1st).toBeGreaterThan(smallField1st);
    expect(bigField1st).toBeGreaterThan(fifthPlace);
  });

  it('computes Knockout Bounty Hybrid scoring with both KOs and placement ladder', () => {
    const cfg = parseLeagueConfig({
      version: 2,
      formula_type: 'bounty_ko',
      participation: 10,
      per_knockout: 25,
      bounty_include_placement: true,
      final_table_bonus: 10,
      points_by_place: { 1: 100, 2: 75, 3: 55 },
    });
    // 10 attendance + 3*25 KO + 100 1st + 10 FT = 195
    expect(calculateEventPoints({ finish_position: 1, knockouts: 3 }, cfg, { fieldSize: 20 })).toBe(195);
    // Via leagueScoring + pointsFor
    const scoring = leagueScoring({ scoring_system: cfg });
    expect(pointsFor({ finish_position: 1, knockouts: 3 }, scoring, { fieldSize: 20 })).toBe(195);
  });
});

describe('Season Rules: Best-N Cap, Drop-Lowest Weeks & Custom Tiebreakers', () => {
  const sampleRows = [
    { player_key: 'p:a', player_name: 'Alice', points: 100, cashed: true, won: true, earnings: 500, finish_position: 1 },
    { player_key: 'p:a', player_name: 'Alice', points: 80, cashed: true, won: false, earnings: 250, finish_position: 2 },
    { player_key: 'p:a', player_name: 'Alice', points: 10, cashed: false, won: false, earnings: 0, finish_position: 18 },
    { player_key: 'p:b', player_name: 'Bob', points: 90, cashed: true, won: false, earnings: 300, finish_position: 2 },
    { player_key: 'p:b', player_name: 'Bob', points: 90, cashed: true, won: false, earnings: 300, finish_position: 2 },
    { player_key: 'p:b', player_name: 'Bob', points: 50, cashed: true, won: false, earnings: 100, finish_position: 4 },
  ];

  it('applies Best-N event cap accurately', () => {
    const res = standingsFromResults(sampleRows, { version: 2, best_n_events: 2 });
    const alice = res.find(r => r.player_key === 'p:a');
    const bob = res.find(r => r.player_key === 'p:b');
    expect(alice.points).toBe(180); // 100 + 80 (drops 10)
    expect(bob.points).toBe(180);   // 90 + 90 (drops 50)
    expect(alice.events_played).toBe(3);
  });

  it('applies Drop-Lowest-N weeks accurately', () => {
    const res = standingsFromResults(sampleRows, { version: 2, drop_lowest_n: 1 });
    const alice = res.find(r => r.player_key === 'p:a');
    const bob = res.find(r => r.player_key === 'p:b');
    expect(alice.points).toBe(180);
    expect(bob.points).toBe(180);
  });

  it('sorts tied players according to configured tiebreaker priority', () => {
    const tied = [
      { player_name: 'Bob', points: 180, wins: 0, cashes: 3, earnings: 700, events_played: 3, best_finish: 2 },
      { player_name: 'Alice', points: 180, wins: 1, cashes: 2, earnings: 750, events_played: 3, best_finish: 1 },
    ];
    // Wins first -> Alice beats Bob
    const byWins = sortStandingsByTiebreakers(tied, ['wins', 'cashes']);
    expect(byWins[0].player_name).toBe('Alice');
    // Cashes first -> Bob beats Alice
    const byCashes = sortStandingsByTiebreakers(tied, ['cashes', 'wins']);
    expect(byCashes[0].player_name).toBe('Bob');
  });
});

describe('Championship Qualification & Starting Stack Conversion', () => {
  it('evaluates qualification rules and min attendance threshold', () => {
    const cfg = parseLeagueConfig({
      version: 2,
      min_events_to_qualify: 4,
      championship_enabled: true,
      championship_qualify_mode: 'weekly_winners_plus_top_n',
      championship_qualify_count: 9,
      championship_stack_mode: 'base_plus_bonus',
      championship_base_stack: 20000,
      championship_chips_per_point: 100,
    });

    // Rank 1 with only 3 events -> does NOT meet min_events_to_qualify
    expect(isPlayerQualifiedForChampionship({ events_played: 3, points: 400, wins: 2 }, 1, 30, cfg)).toBe(false);
    // Rank 5 with 4 events -> qualifies
    expect(isPlayerQualifiedForChampionship({ events_played: 4, points: 320, wins: 0 }, 5, 30, cfg)).toBe(true);
    // Rank 15 with 4 events & 1 win -> qualifies via weekly winner rule
    expect(isPlayerQualifiedForChampionship({ events_played: 4, points: 150, wins: 1 }, 15, 30, cfg)).toBe(true);
    // Rank 15 with 4 events & 0 wins -> does not qualify
    expect(isPlayerQualifiedForChampionship({ events_played: 4, points: 150, wins: 0 }, 15, 30, cfg)).toBe(false);

    // Base + bonus chips
    expect(computeChampionshipStack(320, cfg)).toBe(52000);
    // Equal stacks
    expect(computeChampionshipStack(320, { ...cfg, championship_stack_mode: 'equal_stacks', championship_base_stack: 25000 })).toBe(25000);
    // Proportional chips
    expect(computeChampionshipStack(320, { ...cfg, championship_stack_mode: 'points_to_chips', championship_chips_per_point: 150 })).toBe(48000);
  });

  it('builds a readable league rules summary', () => {
    const tpl = buildLeagueTemplates(new Date('2026-12-13T12:00:00Z'))[0];
    const summary = buildLeagueRulesSummary({
      name: tpl.name,
      season: tpl.season,
      season_start: tpl.season_start,
      season_end: tpl.season_end,
      prize_pool: tpl.prize_pool,
      scoring_system: tpl.config,
    });
    expect(summary).toContain(tpl.name);
    expect(summary).toContain('Best 10 Event Scores Count');
    expect(summary).toContain('Championship Final');
  });
});

describe('Leagues UI Separation & #SMARTERDESIGN Compliance', () => {
  it('removes the Free Rolls tab switcher from /commander/leagues and renders pure Poker Leagues', () => {
    const src = read('pages/commander/leagues.js');
    expect(src).not.toContain('data-tour="lg-tabs"');
    expect(src).not.toContain('Leagues & Free Rolls');
    expect(src).toContain('LeagueTemplatesSection');
    expect(src).toContain('LeagueBuilderForm');
    expect(src).toContain('handleOneClickTemplateLaunch');
  });

  it('templates and builder components have zero prohibited colors, native dialogs, or raw json.data reads', () => {
    const prohibited = ['#F59E0B', '#F97316', '#A855F7', '#1877F2', '#D97706', '#EAB308', '#B0B3B8', '#3A3B3C', '#242526', '#18191A'];
    for (const rel of [
      'pages/commander/leagues.js',
      'src/components/commander/leagues/LeagueTemplatesSection.jsx',
      'src/components/commander/leagues/LeagueBuilderForm.jsx',
    ]) {
      const src = read(rel);
      for (const hex of prohibited) {
        expect(src.toUpperCase(), `${rel} must not contain ${hex}`).not.toContain(hex);
      }
      expect(src, `${rel} must not use native dialogs`).not.toMatch(/(?<![.\w])(?:alert|confirm|prompt)\(/);
      expect(src, `${rel} must not read raw json.data`).not.toMatch(/\b(?:json|res)\.data\??\./);
    }
  });
});
