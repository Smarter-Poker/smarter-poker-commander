/**
 * Commander Poker Leagues — Phase 3 Master Core Suite Unit & Contract Tests
 *
 * Covers:
 *  - New leagueConfig rules (max_cash_hours_per_day, leader_bounty_bonus,
 *    best_flight_per_day, semi_final_enabled, parent_league_id, locked rulebook digest)
 *  - Hybrid cash-game member identity via metadata.member_id + daily anti-camping cap
 *  - Double-header best_flight_per_day collapsing & Top-3 Leader Bounty scoring
 *  - RG self-exclusion marketing firewall on attendanceInsights, season?view=insights,
 *    sendLeagueAlerts, and sendLeagueNightReminders (fail-closed)
 *  - Regional multi-venue circuit standings rollup
 *  - Venue social feed league_recap formatter & PII redaction
 *  - Single-query RPC rollup + viewer-scoped ETag / 304 Not Modified on public endpoints
 *  - Season API new views (rulebook, regional) and actions (generate_schedule,
 *    log_offline_event, publish_social_recap, print-station thermal queueing)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  parseLeagueConfig,
  sanitizeScoringSystemInput,
  calculateEventPoints,
  buildLeagueRulesSummary,
  buildLeagueRulesSummaryEs,
  computeLockedRulesDigest,
} from '../../src/lib/commander/leagueConfig';
import {
  hybridPointRows,
  standingsFromResults,
  scoreEventForLeague,
} from '../../src/lib/commander/leagueStandings';
import {
  attendanceInsights,
  rankBoard,
  loadRegionalCircuitStandings,
} from '../../src/lib/commander/leagueBoard';
import {
  leagueAlertsFor,
  sendLeagueNightReminders,
} from '../../src/lib/commander/leagueAlerts';
import {
  SUPPORTED_SOCIAL_EVENTS,
  formatSocialEventPost,
} from '../../src/lib/commander/socialAutoPost';

describe('1. leagueConfig Phase 3 rules & locked rulebook digest', () => {
  it('parses and sanitizes Phase 3 configuration fields with safe bounds', () => {
    const raw = {
      formula_type: 'placement_table',
      max_cash_hours_per_day: 6.5,
      leader_bounty_bonus: 25,
      best_flight_per_day: true,
      semi_final_enabled: true,
      semi_final_qualify_count: 36,
      parent_league_id: '11111111-2222-3333-4444-555555555555',
    };
    const cfg = parseLeagueConfig(raw);
    expect(cfg.max_cash_hours_per_day).toBe(6.5);
    expect(cfg.leader_bounty_bonus).toBe(25);
    expect(cfg.best_flight_per_day).toBe(true);
    expect(cfg.semi_final_enabled).toBe(true);
    expect(cfg.semi_final_qualify_count).toBe(36);
    expect(cfg.parent_league_id).toBe('11111111-2222-3333-4444-555555555555');

    const sanitized = sanitizeScoringSystemInput({
      ...raw,
      max_cash_hours_per_day: 99, // clamped to 24
      parent_league_id: 'not-a-uuid', // rejected to null
    });
    expect(sanitized.max_cash_hours_per_day).toBe(24);
    expect(sanitized.parent_league_id).toBeNull();
  });

  it('awards leader_bounty_bonus points per Top-3 leader elimination', () => {
    const cfg = parseLeagueConfig({
      formula_type: 'placement_table',
      participation: 10,
      per_knockout: 5,
      leader_bounty_bonus: 20,
      points_by_place: { 1: 100 },
    });
    const base = calculateEventPoints({ finish_position: 4, knockouts: 2, leader_knockouts: 0 }, cfg, { fieldSize: 20 });
    const withLeaderKo = calculateEventPoints({ finish_position: 4, knockouts: 2, leader_knockouts: 1 }, cfg, { fieldSize: 20 });
    expect(withLeaderKo - base).toBe(20);
  });

  it('renders English & Spanish rule summaries and deterministic locked rulebook digest', () => {
    const league = {
      name: 'Texas Regional League',
      season: 'Winter 2026',
      season_start: '2026-10-01',
      season_end: '2026-12-31',
      prize_pool: 10000,
      scoring_system: {
        formula_type: 'placement_table',
        best_flight_per_day: true,
        leader_bounty_bonus: 15,
        cash_points_per_hour: 5,
        max_cash_hours_per_day: 6,
        semi_final_enabled: true,
        semi_final_qualify_count: 27,
      },
    };
    const en = buildLeagueRulesSummary(league);
    const es = buildLeagueRulesSummaryEs(league);
    expect(en).toContain('Double-Header Rule');
    expect(en).toContain('Leader Bounty: +15');
    expect(en).toContain('Max 6 Hrs/Day');
    expect(en).toContain('Top 27 Advance To Semi-Final');
    expect(es).toContain('Regla De Doble Turno');
    expect(es).toContain('Recompensa Al Líder: +15');
    expect(es).toContain('Máx 6 Horas/Día');
    expect(es).toContain('Los Mejores 27 Avanzan A Las Semifinales');

    const d1 = computeLockedRulesDigest(league);
    const d2 = computeLockedRulesDigest({
      ...league,
      scoring_system: {
        ...league.scoring_system,
        rules_locked: true,
        player_aliases: { 'n:dup': 'p:1' },
        cancelled_weeks: [{ date: '2026-11-26', reason: 'Holiday' }],
      },
    });
    expect(d1).toMatch(/^LG-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
    expect(d2).toBe(d1); // Season-state mutations do not alter the locked rules digest

    const dChanged = computeLockedRulesDigest({ ...league, prize_pool: 12000 });
    expect(dChanged).not.toBe(d1);
  });
});

describe('2. Hybrid cash-game identity, daily cap, double-header & leader bounties', () => {
  it('resolves member_id from session metadata and enforces max_cash_hours_per_day per business day', async () => {
    const sessions = [
      {
        id: 's1',
        player_id: null,
        player_name: 'Carlos Rivera',
        metadata: { member_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' },
        check_in_at: '2026-12-10T18:00:00.000Z',
        total_time_minutes: 240, // 4h
        status: 'completed',
      },
      {
        id: 's2',
        player_id: null,
        player_name: 'Carlos Rivera',
        metadata: { member_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' },
        check_in_at: '2026-12-10T23:00:00.000Z',
        total_time_minutes: 300, // +5h = 9h same business day -> capped at 6h
        status: 'completed',
      },
      {
        id: 's3',
        player_id: null,
        player_name: 'Carlos Rivera',
        metadata: { member_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' },
        check_in_at: '2026-12-12T19:00:00.000Z',
        total_time_minutes: 120, // 2h on another business day -> full 2h
        status: 'completed',
      },
    ];

    let returnedSessions = false;
    const fakeSb = {
      from(table) {
        const q = {
          select: () => q,
          eq: () => q,
          gte: () => q,
          lte: () => q,
          lt: () => q,
          gt: () => q,
          order: () => q,
          limit: async () => {
            if (table === 'commander_player_sessions' && !returnedSessions) {
              returnedSessions = true;
              return { data: sessions, error: null };
            }
            return { data: [], error: null };
          },
          maybeSingle: async () => ({ data: { timezone: 'America/Chicago', settings: {} }, error: null }),
        };
        return q;
      },
    };

    const league = {
      id: 'L1',
      venue_id: 1996,
      season_start: '2026-12-01',
      season_end: '2026-12-31',
    };
    const cfg = parseLeagueConfig({
      formula_type: 'placement_table',
      cash_points_per_hour: 10,
      max_cash_hours_per_day: 6,
    });

    const rows = await hybridPointRows(fakeSb, league, cfg, null);
    // All 3 sessions resolve to m:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee, NOT n:carlos rivera
    expect(rows.every(r => r.player_key === 'm:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')).toBe(true);
    // Day 1 capped at 6h * 10 = 60 pts; Day 2 = 2h * 10 = 20 pts; total = 80 pts (instead of uncapped 110)
    const totalPts = rows.reduce((s, r) => s + r.points_delta, 0);
    expect(totalPts).toBe(80);
  });

  it('collapses multiple same-day flights to best score when best_flight_per_day is enabled', () => {
    const results = [
      { tournament_id: 'f1', player_key: 'p:1', player_name: 'Dana', points: 45, event_date: '2026-12-10', finish_position: 6, cashed: false, won: false },
      { tournament_id: 'f2', player_key: 'p:1', player_name: 'Dana', points: 110, event_date: '2026-12-10', finish_position: 1, cashed: true, won: true },
      { tournament_id: 'f3', player_key: 'p:1', player_name: 'Dana', points: 60, event_date: '2026-12-17', finish_position: 4, cashed: true, won: false },
    ];
    const collapsed = standingsFromResults(results, parseLeagueConfig({ formula_type: 'placement_table', best_flight_per_day: true }));
    expect(collapsed).toHaveLength(1);
    expect(collapsed[0].points).toBe(170); // 110 (best of Dec 10) + 60 (Dec 17)

    const allCounted = standingsFromResults(results, parseLeagueConfig({ formula_type: 'placement_table', best_flight_per_day: false }));
    expect(allCounted[0].points).toBe(215);
  });

  it('awards Leader Bounty bonus in scoreEventForLeague when eliminated_by knocks out a Top-3 leader', () => {
    const cfg = parseLeagueConfig({
      formula_type: 'placement_table',
      participation: 10,
      per_knockout: 5,
      leader_bounty_bonus: 30,
      points_by_place: { 1: 100, 2: 75 },
    });
    const tournament = {
      id: 't100',
      venue_id: 1996,
      status: 'completed',
      buyin_amount: 100,
      scheduled_start: '2026-12-14T01:00:00Z',
    };
    const entries = [
      { id: 'e-slayer', player_id: 'u-slayer', player_name: 'Slayer', status: 'eliminated', finish_position: 1, bounties_collected: 1 },
      { id: 'e-leader', player_id: 'u-leader', player_name: 'Season Leader', status: 'eliminated', finish_position: 2, eliminated_by: 'e-slayer' },
    ];
    const scored = scoreEventForLeague({
      league: { id: 'L1', venue_id: 1996, season_start: '2026-12-01', season_end: '2026-12-31' },
      cfg,
      tournament,
      entries,
      leaderKeys: new Set(['p:u-leader']),
      dateKey: '2026-12-13',
    });
    const slayerRow = scored.find(r => r.player_key === 'p:u-slayer');
    // 10 participation + 100 1st + 5 KO + 30 Leader Bounty = 145 (+ any FT bonus if set, default FT bonus in parseLeagueConfig is 10 -> check exact delta)
    const withoutLeader = scoreEventForLeague({
      league: { id: 'L1', venue_id: 1996, season_start: '2026-12-01', season_end: '2026-12-31' },
      cfg,
      tournament,
      entries,
      leaderKeys: new Set(),
      dateKey: '2026-12-13',
    }).find(r => r.player_key === 'p:u-slayer');
    expect(slayerRow.points - withoutLeader.points).toBe(30);
  });
});

describe('3. RG self-exclusion marketing protection, playoff stage & regional rollup', () => {
  it('filters self-excluded players out of attendanceInsights.at_risk_regulars', () => {
    const rows = [
      // Events 1, 2, 3 played by both Regular and Excluded; Events 4 & 5 missed by both
      { tournament_id: 't1', player_key: 'm:reg', player_name: 'Safe Regular', event_date: '2026-11-01' },
      { tournament_id: 't2', player_key: 'm:reg', player_name: 'Safe Regular', event_date: '2026-11-08' },
      { tournament_id: 't3', player_key: 'm:reg', player_name: 'Safe Regular', event_date: '2026-11-15' },
      { tournament_id: 't1', player_key: 'm:excl', player_name: 'Self Excluded', event_date: '2026-11-01' },
      { tournament_id: 't2', player_key: 'm:excl', player_name: 'Self Excluded', event_date: '2026-11-08' },
      { tournament_id: 't3', player_key: 'm:excl', player_name: 'Self Excluded', event_date: '2026-11-15' },
      { tournament_id: 't4', player_key: 'm:active', player_name: 'Active Player', event_date: '2026-11-22' },
      { tournament_id: 't5', player_key: 'm:active', player_name: 'Active Player', event_date: '2026-11-29' },
    ];
    const insights = attendanceInsights(rows, { excludedKeys: new Set(['m:excl']) });
    expect(insights.at_risk_regulars.map(r => r.player_key)).toEqual(['m:reg']);
  });

  it('marks semi_final_qualified accurately on rankBoard', () => {
    const cfg = parseLeagueConfig({
      formula_type: 'placement_table',
      championship_enabled: true,
      championship_qualify_mode: 'top_n_points',
      championship_qualify_count: 1,
      semi_final_enabled: true,
      semi_final_qualify_count: 2,
      min_events_to_qualify: 2,
    });
    const ranked = rankBoard([
      { player_key: 'p:1', player_name: 'P1', points: 200, events_played: 3 },
      { player_key: 'p:2', player_name: 'P2', points: 150, events_played: 2 },
      { player_key: 'p:3', player_name: 'P3', points: 120, events_played: 3 },
    ], cfg);
    expect(ranked[0].qualified).toBe(true);
    expect(ranked[0].semi_final_qualified).toBe(true);
    expect(ranked[1].qualified).toBe(false);
    expect(ranked[1].semi_final_qualified).toBe(true);
    expect(ranked[2].semi_final_qualified).toBe(false);
  });

  it('aggregates parent + feeder leagues in loadRegionalCircuitStandings while excluding practice leagues', async () => {
    const fakeSb = {
      from(table) {
        if (table === 'commander_self_exclusions') {
          const exQ = {
            select: () => exQ,
            is: () => exQ,
            or: () => exQ,
            gt: () => exQ,
            order: () => exQ,
            limit: async () => ({ data: [], error: null }),
          };
          return exQ;
        }
        if (table === 'commander_leagues') {
          let isParent = false;
          const q = {
            select: () => q,
            eq: (col, val) => { if (col === 'id' && val === 'L-parent') isParent = true; return q; },
            neq: () => q,
            maybeSingle: async () => ({
              data: isParent
                ? { id: 'L-parent', name: 'Texas Circuit', venue_id: 101, venues: [101], season: '2026', scoring_system: { formula_type: 'placement_table' } }
                : null,
              error: null,
            }),
            limit: async () => ({
              data: [
                { id: 'L-austin', name: 'Austin Feeder', venue_id: 101, status: 'active', scoring_system: { parent_league_id: 'L-parent' } },
                { id: 'L-practice', name: 'Practice Feeder', venue_id: 102, status: 'active', scoring_system: { parent_league_id: 'L-parent', practice: true } },
              ],
              error: null,
            }),
          };
          return q;
        }
        let returnedStandings = false;
        const q = {
          select: () => q,
          neq: (col, val) => { expect([col, val]).toEqual(['commander_unlisted', true]); return q; },
          in: (col, ids) => {
            expect(ids).toEqual(['L-parent', 'L-austin']);
            return q;
          },
          gt: () => q,
          order: () => q,
          limit: async () => {
            if (returnedStandings) return { data: [], error: null };
            returnedStandings = true;
            return {
              data: [
                { id: 'r1', league_id: 'L-parent', player_key: 'p:u1', player_id: 'u1', player_name: 'Alex', points: 120, events_played: 2, wins: 1, cashes: 2 },
                { id: 'r2', league_id: 'L-austin', player_key: 'p:u1', player_id: 'u1', player_name: 'Alex', points: 95, events_played: 2, wins: 0, cashes: 1 },
                { id: 'r3', league_id: 'L-austin', player_key: 'p:u2', player_id: 'u2', player_name: 'Blair', points: 180, events_played: 3, wins: 1, cashes: 2 },
              ],
              error: null,
            };
          },
        };
        return q;
      },
    };
    const rollup = await loadRegionalCircuitStandings(fakeSb, 'L-parent');
    expect(rollup.feeder_leagues).toHaveLength(1);
    expect(rollup.standings[0]).toMatchObject({ rank: 1, player_key: 'p:u1', points: 215, events_played: 4, feeder_count: 2 });
    expect(rollup.standings[1]).toMatchObject({ rank: 2, player_key: 'p:u2', points: 180, feeder_count: 1 });
  });
});

describe('4. Post-event recap alerts, RG-safe reminders & venue social feed recap', () => {
  it('emits event_recap alert when player participated without triggering cut/clinch transitions', () => {
    const alerts = leagueAlertsFor(
      { rank: 8, previous_rank: 9, points: 240, points_from_cut: null, clinched: false },
      { cutN: 18, maxPerEvent: 120, eventsRemaining: 5, seasonDues: 0, duesPaid: null, leagueName: 'Thursday League', playedThisEvent: true, eventPoints: 65 }
    );
    expect(alerts.some(a => a.type === 'event_recap' && a.message.includes('+65 Pts'))).toBe(true);
  });

  it('sendLeagueNightReminders fails closed when board exclusion_check_failed is true', async () => {
    const fakeSb = {
      from() {
        const q = {
          select: () => q,
          neq: (col, val) => { expect([col, val]).toEqual(['commander_unlisted', true]); return q; },
          eq: () => q,
          in: () => q,
          order: () => q,
          limit: async () => ({ data: [], error: null }),
          range: async () => ({ data: [], error: null }),
          maybeSingle: async () => ({
            data: { id: 'L1', name: 'Test League', venue_id: 1996, status: 'active', scoring_system: { formula_type: 'placement_table' } },
            error: null,
          }),
        };
        return q;
      },
    };
    const res = await sendLeagueNightReminders(fakeSb, { id: 'L1' }, { id: 'T1', name: 'Week 5' });
    expect(res).toEqual({ sent: 0 });
  });

  it('formats league_recap social post with redacted player names and deterministic dedup key', () => {
    expect(SUPPORTED_SOCIAL_EVENTS).toContain('league_recap');
    const post = formatSocialEventPost('league_recap', {
      venue_id: 1996,
      league_id: 'L-99',
      league_name: 'Prime Championship League',
      season: 'Q4 2026',
      week: 6,
      planned_events: 12,
      prize_pool: 5000,
      sponsor_name: 'Lone Star Brewing',
      standings: [
        { player_name: 'Michael Jordan', points: 480 },
        { player_name: 'Serena Williams', points: 430 },
      ],
    });
    expect(post.content).toContain('Michael J.');
    expect(post.content).not.toContain('Michael Jordan');
    expect(post.content).toContain('Serena W.');
    expect(post.content).toContain('Presented By Lone Star Brewing');
    expect(post.metadata.commander_event_key).toBe('league_recap:L-99:w6');
  });
});

describe('5. Season, Active & Public-Standings API Phase 3 execution', () => {
  const LEAGUE_ID = '11111111-2222-3333-4444-555555555555';
  const STAFF = { id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', user_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', role: 'owner', venue_id: 1996, display_name: 'Dan Owner', venue_name: 'Lodge Card Club' };

  function makeRes() {
    const headers = {};
    const res = {
      statusCode: 200,
      body: null,
      headersSent: false,
      setHeader(k, v) { headers[k.toLowerCase()] = v; },
      getHeader(k) { return headers[k.toLowerCase()]; },
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; this.headersSent = true; return this; },
      end() { this.headersSent = true; return this; },
    };
    return res;
  }

  beforeEach(() => {
    vi.resetModules();
    vi.doUnmock('../../src/lib/commander/leagueBoard');
    vi.doUnmock('../../src/lib/commander/auth');
    vi.doUnmock('../../src/lib/commander/selfExclusionGuard');
    vi.doUnmock('../../src/lib/commander/leagueStandings');
    vi.doUnmock('../../src/lib/supabaseServerClient');
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
  });

  it('includes log_offline_event in STANDINGS_CHANGING_ACTIONS', async () => {
    const mod = await import('../../pages/api/leagues/[id]/season.js');
    expect(mod.STANDINGS_CHANGING_ACTIONS).toContain('log_offline_event');
  });

  it('active.js uses commander_league_summaries RPC, computes accrued_prize_pool, and supports ETag 304', async () => {
    const rpcSpy = vi.fn(async () => ({
      data: [{
        league_id: LEAGUE_ID,
        player_count: 42,
        events_count: 6,
        withheld_total: 1200,
        dues_total: 300,
        accrued_prize_pool: 1500,
        last_updated_at: '2026-12-14T15:00:00.000Z',
      }],
      error: null,
    }));
    vi.doMock('../../src/lib/supabaseServerClient', () => ({
      createClient: () => ({
        rpc: rpcSpy,
        from(table) {
          const q = {
            select: () => q,
            neq: (col, val) => { expect([col, val]).toEqual(['commander_unlisted', true]); return q; },
            eq: () => q,
            or: () => q,
            in: () => q,
            order: () => q,
            limit: async () => ({
              data: table === 'commander_leagues'
                ? [{ id: LEAGUE_ID, name: 'Austin Weekly', venue_id: 1996, status: 'active', prize_pool: 5000, scoring_system: { formula_type: 'placement_table', funding_source: 'withholding', withholding_pct: 10, public_standings: true } }]
                : [{ id: 1996, name: 'Lodge Card Club', city: 'Austin', state: 'TX' }],
              error: null,
            }),
          };
          return q;
        },
      }),
    }));

    const { default: handler } = await import('../../pages/api/leagues/active.js');
    const res1 = makeRes();
    await handler({ method: 'GET', query: { venue_id: '1996' }, headers: {} }, res1);
    expect(res1.statusCode).toBe(200);
    expect(rpcSpy).toHaveBeenCalledWith('commander_league_summaries', { p_league_ids: [LEAGUE_ID] });
    expect(res1.body.data.leagues[0]).toMatchObject({
      id: LEAGUE_ID,
      player_count: 42,
      events_count: 6,
      accrued_prize_pool: 1500,
    });
    const etag = res1.getHeader('etag');
    expect(etag).toBeTruthy();

    const res2 = makeRes();
    await handler({ method: 'GET', query: { venue_id: '1996' }, headers: { 'if-none-match': etag } }, res2);
    expect(res2.statusCode).toBe(304);
  });

  it('public-standings.js scopes ETag by viewer auth state (Vary: Authorization, Cookie) and honors If-None-Match', async () => {
    vi.doMock('../../src/lib/commander/leagueBoard', async (importOriginal) => {
      const actual = await importOriginal();
      return {
        ...actual,
        loadLeagueBoard: async () => ({
        league: { id: LEAGUE_ID, name: 'Austin Weekly', status: 'active', venue_id: 1996 },
        config: { public_standings: true, practice: false, sponsor: null },
        standings: [{ rank: 1, player_key: 'p:u1', player_id: 'u1', player_name: 'Jane Doe', points: 320, events_played: 4 }],
        team_standings: [],
        events: [],
        summary: { total_players: 1, total_events: 4, planned_events: 12, events_remaining: 8, prize_pool: 2000, accrued_prize_pool: 2000, exclusion_check_failed: false },
        payout_ladder: [],
        secondary_awards: {},
        hall_of_fame: [],
        finalization: { finalized: false, review_until: null },
        removed: [],
      }),
      };
    });
    vi.doMock('../../src/lib/commander/auth', async (importOriginal) => {
      const actual = await importOriginal();
      return {
        ...actual,
        getUser: async (req) => (req.headers?.authorization === 'Bearer valid-jwt' ? { id: 'u1' } : null),
      };
    });
    vi.doMock('../../src/lib/supabaseServerClient', () => ({
      createClient: () => ({
        from: () => ({
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: 1996, name: 'Lodge', city: 'Austin', state: 'TX' }, error: null }) }) }),
        }),
      }),
    }));

    const { default: handler } = await import('../../pages/api/leagues/[id]/public-standings.js');
    const anonRes = makeRes();
    await handler({ method: 'GET', query: { id: LEAGUE_ID }, headers: {} }, anonRes);
    expect(anonRes.statusCode).toBe(200);
    expect(anonRes.getHeader('vary')).toContain('Authorization');
    expect(anonRes.body.data.standings[0].player_name).toBe('Jane D.');
    const anonEtag = anonRes.getHeader('etag');
    expect(anonEtag).toContain('lg-pub-');

    // Signed-in viewer sending anon ETag MUST NOT receive 304; must receive full name + distinct auth ETag
    const authRes = makeRes();
    await handler({ method: 'GET', query: { id: LEAGUE_ID }, headers: { authorization: 'Bearer valid-jwt', 'if-none-match': anonEtag } }, authRes);
    expect(authRes.statusCode).toBe(200);
    expect(authRes.body.data.standings[0].player_name).toBe('Jane Doe');
    const authEtag = authRes.getHeader('etag');
    expect(authEtag).toContain('lg-pub-');
    expect(authEtag).not.toBe(anonEtag);

    // Matching auth ETag returns 304
    const auth304 = makeRes();
    await handler({ method: 'GET', query: { id: LEAGUE_ID }, headers: { authorization: 'Bearer valid-jwt', 'if-none-match': authEtag } }, auth304);
    expect(auth304.statusCode).toBe(304);
  });

  it('season.js serves rulebook digest, RG-safe insights, generate_schedule, log_offline_event, and print-station queueing', async () => {
    const insertedTournaments = [];
    const insertedAdjustments = [];
    const insertedPrintJobs = [];
    const insertedCash = [];
    const rpcCalls = [];
    const MEMBER_FOR_DUES = 'aaaaaaaa-0000-4000-8000-0000000000d1';
    let throwExclusion = false;

    vi.doMock('../../src/lib/commander/auth', async (importOriginal) => {
      const actual = await importOriginal();
      return {
        ...actual,
        guardStaff: async () => STAFF,
      };
    });
    vi.doMock('../../src/lib/commander/selfExclusionGuard', () => ({
      getExcludedPlayerIdsForVenue: async () => {
        if (throwExclusion) throw new Error('RG DB down');
        return ['excl-member-1'];
      },
    }));
    vi.doMock('../../src/lib/commander/leagueStandings', async (importOriginal) => {
      const actual = await importOriginal();
      return {
        ...actual,
        rebuildLeagueStandings: vi.fn(async () => {}),
      };
    });
    vi.doMock('../../src/lib/supabaseServerClient', () => ({
      createClient: () => ({
        rpc: async (name, args) => {
          rpcCalls.push([name, args]);
          return { data: args.p_member_id === MEMBER_FOR_DUES ? `[MEMBER:${MEMBER_FOR_DUES}]` : '', error: null };
        },
        from(table) {
          if (table === 'commander_leagues') {
            const q = {
              select: () => q,
              eq: () => q,
              maybeSingle: async () => ({
                data: {
                  id: LEAGUE_ID,
                  name: 'Thursday Night League',
                  season: 'Winter 2026',
                  venue_id: 1996,
                  venues: [1996],
                  status: 'active',
                  season_start: '2026-10-01',
                  season_end: '2026-12-31',
                  prize_pool: 5000,
                  scoring_system: {
                    formula_type: 'placement_table',
                    participation: 10,
                    per_knockout: 5,
                    season_dues: 25,
                    rules_locked: true,
                    points_by_place: { 1: 100, 2: 75, 3: 60 },
                  },
                },
                error: null,
              }),
            };
            return q;
          }
          if (table === 'commander_league_event_results') {
            let returned = false;
            const q = {
              select: () => q,
              neq: (col, val) => { expect([col, val]).toEqual(['commander_unlisted', true]); return q; },
              eq: () => q,
              gt: () => q,
              order: () => q,
              limit: async () => {
                if (returned) return { data: [], error: null };
                returned = true;
                return {
                  data: [
                    { id: 'r1', tournament_id: 't1', player_key: 'm:safe-1', member_id: 'safe-1', player_name: 'Safe Regular', event_date: '2026-11-01' },
                    { id: 'r2', tournament_id: 't2', player_key: 'm:safe-1', member_id: 'safe-1', player_name: 'Safe Regular', event_date: '2026-11-08' },
                    { id: 'r2b', tournament_id: 't3', player_key: 'm:safe-1', member_id: 'safe-1', player_name: 'Safe Regular', event_date: '2026-11-15' },
                    { id: 'r3', tournament_id: 't1', player_key: 'm:excl-member-1', member_id: 'excl-member-1', player_name: 'Excluded Patron', event_date: '2026-11-01' },
                    { id: 'r4', tournament_id: 't2', player_key: 'm:excl-member-1', member_id: 'excl-member-1', player_name: 'Excluded Patron', event_date: '2026-11-08' },
                    { id: 'r4b', tournament_id: 't3', player_key: 'm:excl-member-1', member_id: 'excl-member-1', player_name: 'Excluded Patron', event_date: '2026-11-15' },
                    { id: 'r5', tournament_id: 't4', player_key: 'm:curr', member_id: 'curr', player_name: 'Current', event_date: '2026-11-22' },
                    { id: 'r6', tournament_id: 't5', player_key: 'm:curr', member_id: 'curr', player_name: 'Current', event_date: '2026-11-29' },
                  ],
                  error: null,
                };
              },
            };
            return q;
          }
          if (table === 'commander_tournaments') {
            return {
              insert(rows) {
                insertedTournaments.push(...rows);
                return {
                  select: async () => ({
                    data: rows.map((r, i) => ({ id: `t-gen-${i + 1}`, name: r.name, scheduled_start: r.scheduled_start })),
                    error: null,
                  }),
                };
              },
            };
          }
          if (table === 'commander_league_adjustments') {
            return {
              insert: async (rows) => {
                insertedAdjustments.push(...(Array.isArray(rows) ? rows : [rows]));
                return { error: null };
              },
            };
          }
          if (table === 'commander_print_jobs') {
            return {
              insert(row) {
                insertedPrintJobs.push(row);
                return {
                  select: () => ({ maybeSingle: async () => ({ data: { id: 'pj-101' }, error: null }) }),
                };
              },
            };
          }
          if (table === 'commander_cash_transactions') {
            return {
              insert(row) {
                insertedCash.push(row);
                return {
                  select: () => ({ maybeSingle: async () => ({ data: { id: 'tx-901', created_at: '2026-12-14T18:00:00Z' }, error: null }) }),
                };
              },
            };
          }
          if (table === 'commander_league_memberships') {
            const q = {
              select: () => q,
              eq: () => q,
              maybeSingle: async () => ({ data: null, error: null }),
              upsert: async () => ({ error: null }),
            };
            return q;
          }
          if (table === 'commander_league_audit_log') {
            const q = {
              select: () => q,
              eq: () => q,
              in: () => q,
              order: () => q,
              limit: async () => ({ data: [], error: null }),
              insert: async () => ({ error: null }),
            };
            return q;
          }
          const q = {
            select: () => q,
            eq: () => q,
            maybeSingle: async () => ({ data: { timezone: 'America/Chicago', settings: {} }, error: null }),
          };
          return q;
        },
      }),
    }));

    const { default: handler } = await import('../../pages/api/leagues/[id]/season.js');

    // A. view=rulebook
    const rbRes = makeRes();
    await handler({ method: 'GET', query: { id: LEAGUE_ID, view: 'rulebook' }, headers: {} }, rbRes);
    expect(rbRes.statusCode).toBe(200);
    expect(rbRes.body.data.rules_locked).toBe(true);
    expect(rbRes.body.data.rules_digest).toMatch(/^LG-[0-9A-F]{4}-/);
    expect(rbRes.body.data.summary_es).toContain('Thursday Night League');

    // B. view=insights strips self-excluded patrons
    const insRes = makeRes();
    await handler({ method: 'GET', query: { id: LEAGUE_ID, view: 'insights' }, headers: {} }, insRes);
    expect(insRes.statusCode).toBe(200);
    expect(insRes.body.data.at_risk_regulars.map(r => r.player_key)).toEqual(['m:safe-1']);

    // C. view=insights fails closed when exclusion lookup throws
    throwExclusion = true;
    const failClosedRes = makeRes();
    await handler({ method: 'GET', query: { id: LEAGUE_ID, view: 'insights' }, headers: {} }, failClosedRes);
    expect(failClosedRes.statusCode).toBe(200);
    expect(failClosedRes.body.data.exclusion_check_failed).toBe(true);
    expect(failClosedRes.body.data.at_risk_regulars).toEqual([]);
    throwExclusion = false;

    // D. action=generate_schedule creates biweekly scheduled tournaments linked to league
    const schedRes = makeRes();
    await handler({
      method: 'POST',
      query: { id: LEAGUE_ID },
      headers: {},
      body: { action: 'generate_schedule', start_date: '2026-10-08', start_time: '19:00', count: 3, cadence: 'biweekly', buyin_amount: 80 },
    }, schedRes);
    expect(schedRes.statusCode).toBe(201);
    expect(schedRes.body.data.created).toBe(3);
    expect(insertedTournaments).toHaveLength(3);
    expect(insertedTournaments[0].status).toBe('scheduled');
    expect(insertedTournaments[0].settings.league_ids).toEqual([LEAGUE_ID]);

    // E. action=log_offline_event scores ordered finish sheet via league formula
    const offRes = makeRes();
    await handler({
      method: 'POST',
      query: { id: LEAGUE_ID },
      headers: {},
      body: {
        action: 'log_offline_event',
        event_label: 'Week 4 Bar Night',
        event_date: '2026-10-29',
        finishes: [
          { player_name: 'Mike Smith', finish_position: 1, knockouts: 3 },
          { player_name: 'Sarah Lee', finish_position: 2, knockouts: 1 },
        ],
      },
    }, offRes);
    expect(offRes.statusCode).toBe(200);
    expect(offRes.body.data.logged).toBe(2);
    expect(insertedAdjustments).toHaveLength(2);
    expect(insertedAdjustments[0].adjustment_type).toBe('offline_event');
    expect(insertedAdjustments[0].wins_delta).toBe(1);
    expect(insertedAdjustments[0].points_delta).toBeGreaterThan(insertedAdjustments[1].points_delta);

    // F. action=collect_dues queues Print Station thermal cashier receipt
    const duesRes = makeRes();
    await handler({
      method: 'POST',
      query: { id: LEAGUE_ID },
      headers: {},
      body: { action: 'collect_dues', player_name: 'Mike Smith', amount: 25, payment_method: 'cash' },
    }, duesRes);
    expect(duesRes.statusCode).toBe(200);
    expect(duesRes.body.data.receipt.print_job_id).toBe('pj-101');
    expect(insertedPrintJobs).toHaveLength(1);
    expect(insertedPrintJobs[0]).toMatchObject({
      venue_id: 1996,
      job_type: 'custom',
      status: 'queued',
      source: 'league_dues',
    });
    expect(insertedPrintJobs[0].payload.receipts[0].receipt_kind).toBe('cashier_receipt');
    // A walk-up known by name: no member, no tag, no lookup.
    expect(insertedCash[0].notes).toBe('League dues: Thursday Night League (Winter 2026)');
    expect(rpcCalls).toEqual([]);

    // 2026-12-18: a member's dues row carries the ledger tag the database decides.
    const memberDues = makeRes();
    await handler({
      method: 'POST',
      query: { id: LEAGUE_ID },
      headers: {},
      body: { action: 'collect_dues', player_key: `m:${MEMBER_FOR_DUES}`, player_name: 'Mia Member', amount: 25, payment_method: 'cash' },
    }, memberDues);
    expect(memberDues.statusCode).toBe(200);
    expect(rpcCalls).toEqual([['commander_member_cash_tag', { p_venue_id: 1996, p_member_id: MEMBER_FOR_DUES, p_player_id: null }]]);
    expect(insertedCash[1].notes).toBe(`[MEMBER:${MEMBER_FOR_DUES}] League dues: Thursday Night League (Winter 2026)`);
  });
});
