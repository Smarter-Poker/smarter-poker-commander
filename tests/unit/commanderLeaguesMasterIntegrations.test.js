/**
 * Poker Leagues Phase 3 Master Integrations Suite (Lane 2: Cage, Reports, TD & Devices)
 *
 * Covers:
 *  1. Restricted League Escrow Liability & Regulatory Audit CSV Bundle (`leagueEscrow.js`)
 *  2. Centralized Audit Export API (`pages/api/exports/league-audit.js`) & Revenue/Daily Reports
 *  3. Public Venue Offerings Leagues Feed (`pages/api/public/venue-offerings.js`)
 *  4. Digital Member Pass League Standing & Champion Titles (`pages/api/public/member-pass.js`)
 *  5. Pinned Single-League TV Wallboard (`pages/commander/displays/leaderboard.js`) & Displays Hub
 *  6. Bilingual Public Embed, Sponsor Banner & Points Available Tonight (`league-embed.js`)
 *  7. Live TD League Context Strip (`TdLeagueContextStrip.jsx`), Clock Extras, Kiosk & Player Tablet
 */
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { call, harness, staffHeader, staffRow } from './helpers/w2cHarness';
import {
  buildLeagueAuditCsvBundle,
  buildLeagueTvBoard,
  computeLeagueEscrowReconciliation,
  computePointsAvailableTonight,
  formatLeagueSecondaryAwardLeader,
  leagueMatchesVenue,
  loadVenueLeagueEscrowSummary,
  parseLeaguePrizeTaxTag,
} from '../../src/lib/commander/leagueEscrow';
import {
  buildProjectedLeaguePointsPreview,
  matchTournamentToActiveLeagues,
} from '../../src/components/commander/leagues/TdLeagueContextStrip';
import { loadClockExtras } from '../../src/lib/commander/clockExtras';
import { createMemberPassToken } from '../../src/lib/commander/memberPassToken';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: leagueAuditHandler, leagueAuditFileName } = await import('../../pages/api/exports/league-audit');
const { default: revenueReportHandler } = await import('../../pages/api/reports/revenue');
const { default: dailyReportHandler } = await import('../../pages/api/reports/daily');
const { default: venueOfferingsHandler } = await import('../../pages/api/public/venue-offerings');
const { default: memberPassHandler } = await import('../../pages/api/public/member-pass');
const { default: publicLeagueStandingsHandler } = await import('../../pages/api/public/league-standings');

const repoRoot = path.resolve(__dirname, '../..');
const readRepoFile = (relPath) => fs.readFileSync(path.join(repoRoot, relPath), 'utf8');

const VENUE_A = 1996;
const VENUE_B = 2042;
const LEAGUE_MAIN = '11111111-1111-4111-8111-111111111101';
const LEAGUE_GUARANTEED = '11111111-1111-4111-8111-111111111102';
const LEAGUE_PRACTICE = '11111111-1111-4111-8111-111111111103';
const LEAGUE_OTHER_VENUE = '11111111-1111-4111-8111-111111111199';
const MEMBER_UUID = '22222222-2222-4222-8222-222222222201';
const USER_UUID = '33333333-3333-4333-8333-333333333301';

describe('1. Restricted League Escrow Liability & Audit CSV Bundle (leagueEscrow.js)', () => {
  it('reconciles withheld buy-ins, paid dues, season payouts, ring-fenced escrow, and overlay exposure while excluding practice leagues', () => {
    const leagues = [
      {
        id: LEAGUE_MAIN,
        name: 'Thursday Championship League',
        season: 'Q4 2026',
        status: 'active',
        venue_id: VENUE_A,
        prize_pool: 5000,
        scoring_system: {
          version: 2,
          formula_type: 'logarithmic_gpi',
          funding_source: 'withholding',
          withholding_pct: 10,
          season_dues: 50,
          practice: false,
        },
      },
      {
        id: LEAGUE_GUARANTEED,
        name: 'Winter House Guaranteed Series',
        season: 'Winter 2026',
        status: 'completed',
        venue_id: VENUE_A,
        prize_pool: 2000,
        scoring_system: {
          version: 2,
          formula_type: 'placement_table',
          funding_source: 'house_guaranteed',
          practice: false,
        },
      },
      {
        id: LEAGUE_PRACTICE,
        name: 'Staff Sandbox Rehearsal',
        season: 'Practice',
        status: 'active',
        venue_id: VENUE_A,
        prize_pool: 10000,
        scoring_system: {
          version: 2,
          formula_type: 'placement_table',
          practice: true,
        },
      },
    ];

    const eventResults = [
      { id: 'er-1', league_id: LEAGUE_MAIN, tournament_id: 't-1', withheld_amount: 420.5 },
      { id: 'er-2', league_id: LEAGUE_MAIN, tournament_id: 't-2', withheld_amount: 579.5 },
      { id: 'er-p', league_id: LEAGUE_PRACTICE, tournament_id: 't-9', withheld_amount: 999 },
    ];

    const memberships = [
      { id: 'm-1', league_id: LEAGUE_MAIN, dues_paid: true, dues_amount: 50 },
      { id: 'm-2', league_id: LEAGUE_MAIN, dues_paid: true, dues_amount: 50 },
      { id: 'm-3', league_id: LEAGUE_MAIN, dues_paid: false, dues_amount: 50 },
      { id: 'm-p', league_id: LEAGUE_PRACTICE, dues_paid: true, dues_amount: 500 },
    ];

    const auditRows = [
      { id: 'a-1', league_id: LEAGUE_MAIN, action: 'season_payout', payload: { place: 3, amount: 300 } },
      { id: 'a-2', league_id: LEAGUE_MAIN, action: 'season_archived', payload: { amount: 9999 } },
      // House guaranteed league paid out $2,000 with $0 withheld inflows; must NOT reduce LEAGUE_MAIN restricted escrow!
      { id: 'a-3', league_id: LEAGUE_GUARANTEED, action: 'season_payout', payload: { place: 1, amount: 2000 } },
    ];

    const summary = computeLeagueEscrowReconciliation({
      leagues,
      eventResults,
      memberships,
      auditRows,
    });

    expect(summary.league_count).toBe(2);
    expect(summary.active_league_count).toBe(1);
    expect(summary.withheld_buyins).toBe(1000);
    expect(summary.dues_collected).toBe(100);
    expect(summary.gross_escrow_inflows).toBe(1100);
    expect(summary.prizes_disbursed).toBe(2300);
    // LEAGUE_MAIN holds 1100 - 300 = 800; LEAGUE_GUARANTEED holds max(0, 0 - 2000) = 0
    expect(summary.restricted_escrow_balance).toBe(800);
    // Overlay: LEAGUE_MAIN (5000 - 1100 = 3900) + LEAGUE_GUARANTEED (2000 - 0 = 2000) = 5900
    expect(summary.guaranteed_overlay_exposure).toBe(5900);

    const mainRow = summary.leagues.find((l) => l.league_id === LEAGUE_MAIN);
    expect(mainRow).toMatchObject({
      withheld_buyins: 1000,
      dues_collected: 100,
      gross_escrow_inflows: 1100,
      prizes_disbursed: 300,
      restricted_escrow_balance: 800,
      guaranteed_overlay_exposure: 3900,
      events_scored: 2,
      paid_dues_count: 2,
      payouts_count: 1,
    });
  });

  it('loads paged venue escrow with optional period windowing while preserving cumulative liability and checking DB errors', async () => {
    harness.reset({
      commander_leagues: [
        {
          id: LEAGUE_MAIN,
          name: 'Friday Deepstack League',
          season: 'S1',
          status: 'active',
          venue_id: VENUE_A,
          venues: [VENUE_A],
          prize_pool: 3000,
          scoring_system: { version: 2, funding_source: 'withholding', withholding_pct: 10 },
          created_at: '2026-11-01T12:00:00Z',
        },
      ],
      commander_league_event_results: [
        {
          id: 'er-nov',
          league_id: LEAGUE_MAIN,
          tournament_id: 't-nov',
          venue_id: VENUE_A,
          player_key: 'm:1',
          player_name: 'Alice',
          points: 100,
          knockouts: 0,
          early_bird: false,
          cashed: true,
          won: true,
          multiplier: 1,
          withheld_amount: 600,
          event_date: '2026-11-15',
          created_at: '2026-11-15T23:00:00Z',
          updated_at: '2026-11-15T23:00:00Z',
        },
        {
          id: 'er-dec',
          league_id: LEAGUE_MAIN,
          tournament_id: 't-dec',
          venue_id: VENUE_A,
          player_key: 'm:2',
          player_name: 'Bob',
          points: 85,
          knockouts: 0,
          early_bird: true,
          cashed: true,
          won: false,
          multiplier: 1,
          withheld_amount: 450,
          event_date: '2026-12-10',
          created_at: '2026-12-10T23:00:00Z',
          updated_at: '2026-12-10T23:00:00Z',
        },
      ],
      commander_league_memberships: [
        {
          id: 'mem-1',
          league_id: LEAGUE_MAIN,
          venue_id: VENUE_A,
          player_key: 'm:1',
          player_name: 'Alice',
          enrolled: true,
          dues_paid: true,
          dues_amount: 75,
          dues_paid_at: '2026-12-05T18:00:00Z',
          created_at: '2026-12-05T18:00:00Z',
          updated_at: '2026-12-05T18:00:00Z',
        },
      ],
      commander_league_audit_log: [
        {
          id: 'aud-1',
          league_id: LEAGUE_MAIN,
          venue_id: VENUE_A,
          action: 'season_payout',
          actor_name: 'Cage Lead',
          summary: 'Paid 1st',
          payload: { place: 1, amount: 250 },
          created_at: '2026-12-12T20:00:00Z',
        },
      ],
    });

    const windowed = await loadVenueLeagueEscrowSummary(harness.client(), VENUE_A, {
      sinceIso: '2026-12-01T00:00:00Z',
      untilIso: '2026-12-31T23:59:59Z',
    });

    expect(windowed.period_filtered).toBe(true);
    expect(windowed.withheld_buyins).toBe(450);
    expect(windowed.dues_collected).toBe(75);
    expect(windowed.gross_escrow_inflows).toBe(525);
    expect(windowed.prizes_disbursed).toBe(250);
    expect(windowed.cumulative.withheld_buyins).toBe(1050);
    expect(windowed.cumulative.gross_escrow_inflows).toBe(1125);
    expect(windowed.cumulative.restricted_escrow_balance).toBe(875);
    expect(leagueMatchesVenue({ venue_id: null, venues: [VENUE_A] }, VENUE_A)).toBe(true);
    expect(leagueMatchesVenue({ venue_id: VENUE_B, venues: [VENUE_B] }, VENUE_A)).toBe(false);
  });

  it('builds formula-safe multi-sheet CSV audit bundle and parses [league-prize:...] tax tags', () => {
    const bundle = buildLeagueAuditCsvBundle({
      league: {
        id: LEAGUE_MAIN,
        name: 'Thursday League',
        season: 'Q4',
        status: 'completed',
        prize_pool: 1000,
        scoring_system: { version: 2, funding_source: 'withholding' },
      },
      standings: [
        { rank: 1, player_name: '=CMD|"/C calc"!A0', points: 410, events_played: 5, wins: 2, cashes: 4, knockouts: 3, final_tables: 4, qualified: true, clinched: true, team_name: 'Sharks' },
      ],
      eventResults: [
        { league_id: LEAGUE_MAIN, event_date: '2026-12-10', tournament_id: 't-1', player_name: 'Maria Gomez', finish_position: 1, points: 120, knockouts: 2, early_bird: true, multiplier: 1.5, withheld_amount: 200 },
      ],
      adjustments: [
        { league_id: LEAGUE_MAIN, created_at: '2026-12-11T01:00:00Z', player_name: 'Maria Gomez', adjustment_type: 'manual', points_delta: -25, events_delta: 0, wins_delta: 0, cashes_delta: 0, knockouts_delta: 0, reason: 'Duplicate Merge Correction', staff_name: 'Director Dan' },
      ],
      memberships: [
        { league_id: LEAGUE_MAIN, player_name: 'Maria Gomez', team_name: 'Sharks', enrolled: true, dues_paid: true, dues_amount: 40, dues_paid_at: '2026-12-01T19:00:00Z', dues_receipt_ref: 'RCPT-101' },
      ],
      auditLog: [
        { league_id: LEAGUE_MAIN, created_at: '2026-12-14T03:00:00Z', action: 'season_payout', actor_name: 'Cashier', summary: 'Paid 1st', payload: { place: 1, amount: 240, cash_transaction_id: 'ctx-1', tax_event_id: 'tax-1' } },
      ],
    });

    expect(Object.keys(bundle.sheets)).toEqual([
      'escrow_summary',
      'standings',
      'event_results',
      'memberships',
      'adjustments',
      'audit_log',
    ]);
    // Formula injection is neutralized with leading single quote, while -25 stays numeric
    expect(bundle.sheets.standings).toContain("'=CMD|");
    expect(bundle.sheets.adjustments).toContain(',-25,');
    expect(bundle.escrow.gross_escrow_inflows).toBe(240);
    expect(bundle.escrow.prizes_disbursed).toBe(240);
    expect(bundle.escrow.restricted_escrow_balance).toBe(0);

    expect(parseLeaguePrizeTaxTag(`[league-prize:${LEAGUE_MAIN}:2] League season prize: Thursday League, place 2.`)).toEqual({
      league_id: LEAGUE_MAIN,
      place: 2,
      label: 'League Season Prize',
    });
    expect(parseLeaguePrizeTaxTag('High Hand Jackpot Payout')).toBeNull();
  });
});

describe('2. League Audit Export API & Revenue / Daily Reports Integration', () => {
  const managerA = staffRow('mgr-a', VENUE_A, 'manager');
  const cashierA = staffRow('cash-a', VENUE_A, 'cashier');
  const managerB = staffRow('mgr-b', VENUE_B, 'manager');

  beforeEach(() => {
    harness.reset({
      poker_venues: [
        { id: VENUE_A, name: 'Smarter Card Club', city: 'Austin', state: 'TX', is_active: true, timezone: 'America/Chicago' },
        { id: VENUE_B, name: 'Other Club', city: 'Dallas', state: 'TX', is_active: true, timezone: 'America/Chicago' },
      ],
      commander_venue_settings: [{ venue_id: VENUE_A, business_day_rollover_hour: 4 }],
      commander_staff: [managerA, cashierA, managerB],
      commander_leagues: [
        {
          id: LEAGUE_MAIN,
          name: 'Austin Quarterly League',
          season: 'Q4 2026',
          status: 'active',
          venue_id: VENUE_A,
          venues: [VENUE_A],
          prize_pool: 4000,
          scoring_system: { version: 2, formula_type: 'logarithmic_gpi', funding_source: 'withholding', withholding_pct: 10 },
          season_start: '2026-10-01',
          season_end: '2026-12-31',
          created_at: '2026-10-01T12:00:00Z',
        },
        {
          id: LEAGUE_OTHER_VENUE,
          name: 'Dallas Private League',
          season: 'Q4 2026',
          status: 'active',
          venue_id: VENUE_B,
          venues: [VENUE_B],
          prize_pool: 2000,
          scoring_system: { version: 2 },
          created_at: '2026-10-01T12:00:00Z',
        },
      ],
      commander_league_standings: [
        { id: 'st-1', league_id: LEAGUE_MAIN, player_key: 'm:1', player_name: 'Carlos Vega', points: 320, events_played: 4, wins: 2, cashes: 3, knockouts: 5, final_tables: 3, updated_at: '2026-12-13T00:00:00Z' },
      ],
      commander_league_event_results: [
        { id: 'er-1', league_id: LEAGUE_MAIN, tournament_id: 't-100', venue_id: VENUE_A, player_key: 'm:1', player_name: 'Carlos Vega', finish_position: 1, points: 160, cashed: true, won: true, knockouts: 3, early_bird: true, event_date: '2026-12-12', multiplier: 1, withheld_amount: 350, created_at: '2026-12-12T22:00:00Z', updated_at: '2026-12-12T22:00:00Z' },
      ],
      commander_league_memberships: [
        { id: 'lm-1', league_id: LEAGUE_MAIN, venue_id: VENUE_A, player_key: 'm:1', player_name: 'Carlos Vega', team_name: 'Aces', enrolled: true, dues_paid: true, dues_amount: 60, dues_paid_at: '2026-12-01T18:00:00Z', dues_receipt_ref: 'DUES-1', created_at: '2026-12-01T18:00:00Z', updated_at: '2026-12-01T18:00:00Z' },
      ],
      commander_league_adjustments: [],
      commander_league_audit_log: [],
      commander_cash_transactions: [],
      commander_table_sessions: [],
      commander_player_sessions: [],
      commander_games: [],
      commander_tournaments: [],
      commander_tournament_entries: [],
      commander_waitlist: [],
      commander_member_comp_log: [],
      commander_accounting_adjustments: [],
    });
  });

  it('enforces auth, MANAGER_ROLES, denyCrossVenue, and format validation on GET /api/exports/league-audit', async () => {
    // 1. Unauthenticated -> 401
    const unauth = await call(leagueAuditHandler, { method: 'GET', query: { venue_id: String(VENUE_A) } });
    expect(unauth.statusCode).toBe(401);

    // 2. Non-GET -> 405
    const postRes = await call(leagueAuditHandler, {
      method: 'POST',
      query: { venue_id: String(VENUE_A) },
      headers: await staffHeader(managerA),
    });
    expect(postRes.statusCode).toBe(405);

    // 3. Cashier role -> 403
    const cashierRes = await call(leagueAuditHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A) },
      headers: await staffHeader(cashierA),
    });
    expect(cashierRes.statusCode).toBe(403);

    // 4. Cross-venue manager -> 403
    const crossVenue = await call(leagueAuditHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_B) },
      headers: await staffHeader(managerA),
    });
    expect(crossVenue.statusCode).toBe(403);

    // 5. Cross-venue league_id -> 404
    const wrongLeague = await call(leagueAuditHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A), league_id: LEAGUE_OTHER_VENUE },
      headers: await staffHeader(managerA),
    });
    expect(wrongLeague.statusCode).toBe(404);

    // 6. Sanitized filename helper blocks header injection
    expect(leagueAuditFileName('1996"\r\nX:1', 'abc-123;evil', 'csv')).toBe('league_escrow_audit_19961_abc-123evil.csv');
  });

  it('exports complete JSON and UTF-8 CSV audit packages with SHA-256 checksum header', async () => {
    const headers = await staffHeader(managerA);
    const jsonRes = await call(leagueAuditHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A), format: 'json' },
      headers,
    });
    expect(jsonRes.statusCode).toBe(200);
    expect(jsonRes.headers['cache-control'] || jsonRes.headers['Cache-Control']).toBe('private, no-store');
    expect(jsonRes.body.success).toBe(true);
    expect(jsonRes.body.data.escrow).toMatchObject({
      withheld_buyins: 350,
      dues_collected: 60,
      gross_escrow_inflows: 410,
      prizes_disbursed: 0,
      restricted_escrow_balance: 410,
      guaranteed_overlay_exposure: 3590,
    });
    expect(jsonRes.body.data.checksum_sha256).toMatch(/^[0-9a-f]{64}$/);

    const csvRes = await call(leagueAuditHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A), league_id: LEAGUE_MAIN, format: 'csv' },
      headers,
    });
    expect(csvRes.statusCode).toBe(200);
    expect(String(csvRes.body)).toContain('# Restricted League Escrow Summary (Non-House Funds)');
    expect(String(csvRes.body)).toContain('Austin Quarterly League');
    expect(String(csvRes.body)).toContain('Carlos Vega');
  });

  it('exposes additive league_escrow reconciliation on Revenue and Daily reports without conflating house revenue', async () => {
    const headers = await staffHeader(managerA);
    const revRes = await call(revenueReportHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A), range: 'month' },
      headers,
    });
    expect(revRes.statusCode).toBe(200);
    expect(revRes.body.data.totals.total_revenue).toBe(0);
    expect(revRes.body.data.league_escrow.cumulative.restricted_escrow_balance).toBe(410);

    const dailyRes = await call(dailyReportHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A), date: '2026-12-12' },
      headers,
    });
    expect(dailyRes.statusCode).toBe(200);
    expect(dailyRes.body.data.report.league_escrow.cumulative.restricted_escrow_balance).toBe(410);
  });
});

describe('3. Public Venue Offerings & 4. Digital Member Pass Leagues Enrichment', () => {
  beforeEach(() => {
    harness.reset({
      poker_venues: [
        { id: VENUE_A, name: 'Austin Card House', city: 'Austin', state: 'TX', is_active: true, timezone: 'America/Chicago' },
      ],
      commander_venue_settings: [{ venue_id: VENUE_A, desk_customization: { tc_config: { member_card_theme: 'dark' } } }],
      commander_venue_reward_rules: [],
      commander_membership_plans: [],
      commander_self_exclusions: [],
      commander_members: [
        {
          id: MEMBER_UUID,
          venue_id: VENUE_A,
          user_id: USER_UUID,
          first_name: 'Elena',
          last_name: 'Navarro',
          member_number: 'ACH-777',
          membership_tier: 'gold',
          membership_status: 'active',
          membership_active: true,
          qr_code: 'CMD-1996-ACH777',
          card_version: 1,
          notes: '',
          venue: { id: VENUE_A, name: 'Austin Card House' },
        },
      ],
      commander_leagues: [
        {
          id: LEAGUE_MAIN,
          name: 'Austin POY Series',
          season: 'Winter 2026',
          status: 'active',
          organizer_id: 'secret-staff-uuid',
          venue_id: VENUE_A,
          venues: [VENUE_A],
          prize_pool: 10000,
          season_start: '2026-10-01',
          season_end: '2026-12-31',
          scoring_system: {
            version: 2,
            formula_type: 'logarithmic_gpi',
            championship_enabled: true,
            championship_qualify_mode: 'top_n_points',
            championship_qualify_count: 9,
            planned_events: 4,
          },
          created_at: '2026-10-01T00:00:00Z',
        },
        {
          id: LEAGUE_PRACTICE,
          name: 'Hidden Practice League',
          season: 'Sandbox',
          status: 'active',
          venue_id: VENUE_A,
          venues: [VENUE_A],
          prize_pool: 500,
          scoring_system: { version: 2, practice: true },
          created_at: '2026-10-02T00:00:00Z',
        },
      ],
      commander_league_standings: [
        {
          id: 'ls-elena',
          league_id: LEAGUE_MAIN,
          player_key: `m:${MEMBER_UUID}`,
          member_id: MEMBER_UUID,
          player_id: USER_UUID,
          player_name: 'Elena Navarro',
          points: 540,
          events_played: 4,
          wins: 2,
          cashes: 4,
          earnings: 4850,
          knockouts: 6,
          final_tables: 4,
        },
        {
          id: 'ls-other',
          league_id: LEAGUE_MAIN,
          player_key: 'm:other-player',
          player_name: 'David Kim',
          points: 310,
          events_played: 4,
          wins: 0,
          cashes: 2,
          earnings: 900,
          knockouts: 1,
          final_tables: 2,
        },
      ],
      commander_league_event_results: [
        { id: 'er-a', league_id: LEAGUE_MAIN, tournament_id: 't-1', player_key: `m:${MEMBER_UUID}`, player_name: 'Elena Navarro', finish_position: 1, points: 540, knockouts: 6, event_date: '2026-12-01', multiplier: 1, withheld_amount: 100 },
      ],
      commander_league_memberships: [],
      commander_league_audit_log: [
        {
          id: 'hof-1',
          league_id: '00000000-0000-4000-8000-000000000099',
          venue_id: VENUE_A,
          action: 'season_archived',
          payload: {
            league_name: 'Summer Series',
            season: 'Summer 2026',
            champion: { player_key: `m:${MEMBER_UUID}`, player_name: 'Elena Navarro', points: 610, prize: 2500 },
          },
          created_at: '2026-09-30T22:00:00Z',
        },
      ],
    });
  });

  it('surfaces active/upcoming non-practice leagues with player counts and zero PII on GET /api/public/venue-offerings', async () => {
    const res = await call(venueOfferingsHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A) },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.leagues).toEqual([
      {
        id: LEAGUE_MAIN,
        name: 'Austin POY Series',
        season: 'Winter 2026',
        status: 'active',
        prize_pool: 10000,
        season_start: '2026-10-01',
        season_end: '2026-12-31',
        scoring_label: 'GPI / POY Formula',
        player_count: 2,
      },
    ]);
    expect(JSON.stringify(res.body)).not.toContain('secret-staff-uuid');
    expect(JSON.stringify(res.body)).not.toContain('Hidden Practice League');
  });

  it('enriches valid Digital Member Pass with league standing & champion titles while stripping dollar earnings and revoking on card rotation', async () => {
    const liveToken = createMemberPassToken({ memberId: MEMBER_UUID, venueId: VENUE_A, cardVersion: 1 });
    expect(liveToken).toBeTruthy();

    const res = await call(memberPassHandler, {
      method: 'GET',
      query: { t: liveToken },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.valid).toBe(true);
    expect(res.body.data.champion_titles).toBe(1);
    expect(res.body.data.league_standing).toEqual({
      league_id: LEAGUE_MAIN,
      league_name: 'Austin POY Series',
      season: 'Winter 2026',
      rank: 1,
      total_players: 2,
      points: 540,
      qualified: true,
      clinched: true,
      titles: 1,
    });
    // Strictly non-PII: zero dollar earnings or raw internal player keys exposed
    expect(res.body.data.league_standing).not.toHaveProperty('earnings');
    expect(JSON.stringify(res.body.data.league_standings)).not.toContain('4850');
    expect(JSON.stringify(res.body.data.league_standings)).not.toContain(`m:${MEMBER_UUID}`);

    // Rotated card version -> pass invalid and zero league standings leaked
    harness.db.tables.commander_members[0].card_version = 2;
    const revokedRes = await call(memberPassHandler, {
      method: 'GET',
      query: { t: liveToken },
    });
    expect(revokedRes.statusCode).toBe(200);
    expect(revokedRes.body.data.valid).toBe(false);
    expect(revokedRes.body.data.league_standings).toEqual([]);
    expect(revokedRes.body.data.champion_titles).toBe(0);
  });
});

describe('5. Pinned Single-League TV Wallboard & 6. Bilingual Public Embed', () => {
  it('builds pinned single-league TV board with Cut Line rank/points and Secondary Award leader', () => {
    const awardLabel = formatLeagueSecondaryAwardLeader({
      bounty_hunter: { player_name: 'Marcus Cole', knockouts: 14 },
      monthly_leader: { player_name: 'Elena Navarro', points: 220 },
    });
    expect(awardLabel).toBe('Bounty Leader: Marcus Cole (14 KOs)');

    const tvBoard = buildLeagueTvBoard(
      {
        league: {
          id: LEAGUE_MAIN,
          name: 'Thursday Bounty Series',
          scoring_system: {
            version: 2,
            formula_type: 'bounty_ko',
            sponsor: { name: 'Lone Star Brewing' },
          },
        },
        summary: {
          total_players: 24,
          scoring_label: 'Bounty / KO',
          cut_line_rank: 9,
          cut_line_points: 185,
          prize_pool: 3200,
        },
        secondary_awards: {
          bounty_hunter: { player_name: 'Marcus Cole', knockouts: 14 },
        },
        payout_ladder: [
          { place: 1, amount: 1600 },
          { place: 2, amount: 960 },
          { place: 3, amount: 640 },
        ],
        standings: Array.from({ length: 12 }, (_, idx) => ({
          rank: idx + 1,
          player_name: `Player ${idx + 1}`,
          points: 400 - idx * 25,
          events_played: 5,
          wins: idx === 0 ? 2 : 0,
          cashes: 2,
          clinched: idx < 2,
          rank_delta: idx === 0 ? 1 : 0,
        })),
      },
      null,
      { pinned: true }
    );

    expect(tvBoard.pinned).toBe(true);
    expect(tvBoard.cutLineRank).toBe(9);
    expect(tvBoard.cutLinePoints).toBe(185);
    expect(tvBoard.cutLineLabel).toBe('Cut Line: Top 9 (185 Pts)');
    expect(tvBoard.secondaryAwardLabel).toBe('Bounty Leader: Marcus Cole (14 KOs)');
    expect(tvBoard.subtitle).toContain('Cut Line: Top 9 (185 Pts)');
    expect(tvBoard.subtitle).toContain('Bounty Leader: Marcus Cole (14 KOs)');
    expect(tvBoard.subtitle).toContain('Presented By Lone Star Brewing');
    expect(tvBoard.entries[8].cutAfter).toBe(true);
    expect(tvBoard.entries[7].cutAfter).toBe(false);
  });

  it('computes Points Available Tonight and serves sanitized scoring_rules + cut_line_points on public league-standings feed', async () => {
    const calc = computePointsAvailableTonight(
      {
        version: 2,
        formula_type: 'field_linear',
        linear_multiplier: 2,
        participation: 15,
        early_bird_bonus: 5,
        final_table_bonus: 10,
      },
      { fieldSize: 30, buyin: 100 }
    );
    // 1st in 30-player linear: 15 attendance + (30 - 1 + 1)*2 (60) + 10 FT + 5 early bird = 90
    expect(calc.first_place_points).toBe(90);
    // 9th place (no early bird): 15 + (30 - 9 + 1)*2 (44) + 10 FT = 69
    expect(calc.final_table_points).toBe(69);
    // Show-up + early bird: 15 + 5 = 20
    expect(calc.show_up_points).toBe(20);

    harness.reset({
      commander_self_exclusions: [],
      commander_leagues: [
        {
          id: LEAGUE_MAIN,
          venue_id: VENUE_A,
          venues: [VENUE_A],
          name: 'Bilingual Pub League',
          season: 'S2',
          status: 'active',
          prize_pool: 1500,
          scoring_system: {
            version: 2,
            formula_type: 'field_linear',
            public_standings: true,
            championship_enabled: true,
            championship_qualify_mode: 'top_n_points',
            championship_qualify_count: 2,
            sponsor: { name: 'Casa Azul', logo_url: 'https://example.com/logo.png', url: 'https://example.com' },
            player_aliases: { 'n:old': 'm:secret-id' },
          },
        },
      ],
      commander_league_standings: [
        { id: 's1', league_id: LEAGUE_MAIN, player_key: 'm:1', player_name: 'Sofia Morales', points: 250, events_played: 4, wins: 1 },
        { id: 's2', league_id: LEAGUE_MAIN, player_key: 'm:2', player_name: 'Luis Ortega', points: 190, events_played: 4, wins: 0 },
        { id: 's3', league_id: LEAGUE_MAIN, player_key: 'm:3', player_name: 'Mateo Cruz', points: 140, events_played: 3, wins: 0 },
      ],
      commander_league_event_results: [],
      commander_league_memberships: [],
      commander_league_audit_log: [],
    });

    const feedRes = await call(publicLeagueStandingsHandler, {
      method: 'GET',
      query: { league_id: LEAGUE_MAIN },
    });
    expect(feedRes.statusCode).toBe(200);
    expect(feedRes.body.data.league.venue_id).toBe(VENUE_A);
    expect(feedRes.body.data.summary.cut_line_rank).toBe(2);
    expect(feedRes.body.data.summary.cut_line_points).toBe(190);
    expect(feedRes.body.data.league.sponsor).toMatchObject({
      name: 'Casa Azul',
      logo_url: 'https://example.com/logo.png',
      url: 'https://example.com',
    });
    // Server-owned player_aliases must NEVER leak in scoring_rules
    expect(feedRes.body.data.league.scoring_rules).not.toHaveProperty('player_aliases');
    expect(JSON.stringify(feedRes.body)).not.toContain('m:secret-id');
  });
});

describe('7. Live TD League Context Strip, Clock Extras & Device Surface Wiring', () => {
  it('matches active tournaments to leagues and previews 1st-9th points + Equal-Split vs Chip-Leader chop impact', () => {
    const leagues = [
      {
        id: LEAGUE_PRACTICE,
        name: 'Practice Sandbox',
        status: 'active',
        season_start: '2026-10-01',
        season_end: '2026-12-31',
        scoring_system: { version: 2, practice: true },
      },
      {
        id: LEAGUE_MAIN,
        name: 'PLO High Roller League',
        status: 'active',
        season_start: '2026-10-01',
        season_end: '2026-12-31',
        scoring_system: {
          version: 2,
          formula_type: 'placement_table',
          event_filter: 'matching_game_type',
          game_variant: 'PLO',
          min_players_for_points: 8,
          participation: 10,
          final_table_bonus: 15,
          itm_bonus: 10,
          deal_chop_rule: 'chip_leader_order',
          points_by_place: { 1: 100, 2: 70, 3: 50, 4: 40, 5: 30, 6: 25, 7: 20, 8: 15, 9: 10 },
        },
      },
    ];

    const nlhTourney = { id: 't-nlh', status: 'registration', variant: 'NLH', buyin_amount: 150 };
    const ploTourney = { id: 't-plo', status: 'registration', variant: 'PLO', buyin_amount: 200 };

    expect(matchTournamentToActiveLeagues(leagues, nlhTourney, { dateKey: '2026-12-14', fieldSize: 2 })).toEqual([]);
    const matchedPlo = matchTournamentToActiveLeagues(leagues, ploTourney, { dateKey: '2026-12-14', fieldSize: 2 });
    expect(matchedPlo).toHaveLength(1);
    expect(matchedPlo[0].league.id).toBe(LEAGUE_MAIN);

    const preview = buildProjectedLeaguePointsPreview(matchedPlo[0].config, {
      fieldSize: 24,
      buyin: 200,
      payingPlaces: 3,
      chopWays: 3,
    });
    expect(preview.ladder).toHaveLength(9);
    // 1st: 100 place + 10 participation + 15 FT + 10 ITM = 135
    expect(preview.ladder[0].points).toBe(135);
    // 2nd: 70 + 10 + 15 + 10 = 105; 3rd: 50 + 10 + 15 + 10 = 85
    // Equal 3-way chop avg: (135 + 105 + 85) / 3 = 108.33 -> 108
    expect(preview.chop.equal_split_points).toBe(108);
    // Chip-leader 3-way chop: leader gets 135, others split (70+50)/2 = 60 + 35 fixed = 95
    expect(preview.chop.chip_leader_points).toBe(135);
    expect(preview.chop.chip_leader_rest_points).toBe(95);
  });

  it('enriches clockExtras league_standings with cut_line_rank, cut_line_points, and 9-place points_ladder', async () => {
    harness.reset({
      poker_venues: [{ id: VENUE_A, name: 'Austin Room', timezone: 'America/Chicago' }],
      commander_venue_settings: [{ venue_id: VENUE_A, business_day_rollover_hour: 4 }],
      commander_leagues: [
        {
          id: LEAGUE_MAIN,
          name: 'Nightly Series',
          venue_id: VENUE_A,
          venues: [VENUE_A],
          status: 'active',
          season_start: '2026-10-01',
          season_end: '2026-12-31',
          created_at: '2026-10-01T00:00:00Z',
          scoring_system: {
            version: 2,
            formula_type: 'placement_table',
            public_standings: true,
            championship_enabled: true,
            championship_qualify_mode: 'top_n_points',
            championship_qualify_count: 2,
            participation: 10,
            points_by_place: { 1: 100, 2: 70, 3: 50, 4: 40, 5: 30, 6: 25, 7: 20, 8: 15, 9: 10 },
          },
        },
      ],
      commander_league_standings: [
        { id: 'c1', league_id: LEAGUE_MAIN, player_name: 'Nina Brooks', points: 300, wins: 2, cashes: 3, earnings: 500, events_played: 4 },
        { id: 'c2', league_id: LEAGUE_MAIN, player_name: 'Omar Diaz', points: 210, wins: 1, cashes: 2, earnings: 300, events_played: 4 },
        { id: 'c3', league_id: LEAGUE_MAIN, player_name: 'Paul Chen', points: 150, wins: 0, cashes: 1, earnings: 100, events_played: 4 },
      ],
    });

    const extras = await loadClockExtras(harness.client(), {
      tournament: {
        id: 't-live-1',
        venue_id: VENUE_A,
        status: 'running',
        scheduled_start: '2026-12-14T19:00:00Z',
        current_entries: 22,
        buyin_amount: 120,
      },
      tiles: ['league_standings'],
      fullNames: false,
    });

    expect(extras.league).toMatchObject({
      league_id: LEAGUE_MAIN,
      name: 'Nightly Series',
      scoring_label: 'Placement Table',
      cut_line_rank: 2,
      cut_line_points: 210,
    });
    expect(extras.league.points_ladder).toHaveLength(9);
    expect(extras.league.points_ladder[0]).toEqual({ place: 1, points: 110 });
    expect(extras.league.standings[0]).toEqual({ rank: 1, name: 'Nina B.', points: 300 });
  });

  it('verifies clean integration wiring across TD, Kiosk, Player Tablet, Tax Compliance, Cashier, Exports, and Displays', () => {
    expect(readRepoFile('pages/commander/td/[tournamentId]/register.js')).toContain('mode="register"');
    expect(readRepoFile('pages/commander/td/[tournamentId]/payouts.js')).toContain('mode="payouts"');
    expect(readRepoFile('pages/commander/td/[tournamentId]/players.js')).toContain('mode="players"');
    expect(readRepoFile('pages/commander/td/[tournamentId]/results.js')).toContain('mode="results"');

    expect(readRepoFile('pages/commander/kiosk.js')).toContain('MemberLeagueBadges');
    expect(readRepoFile('src/components/commander/kiosk/KioskAccountPanel.jsx')).toContain('MemberLeagueBadges');
    expect(readRepoFile('pages/commander/pass/[token].js')).toContain('digital-member-pass-league-strip');

    // Unauthenticated Player Tablet drawer must NEVER import commanderFetch
    const tabletDrawer = readRepoFile('src/components/commander/player/PlayerTableLeaguesDrawer.jsx');
    expect(tabletDrawer).not.toContain('commanderFetch');
    expect(tabletDrawer).toContain('/api/commander/leagues/active');
    expect(tabletDrawer).toContain('/public-standings');
    expect(readRepoFile('pages/commander/player/[tableNumber].js')).toContain('PlayerTableLeaguesDrawer');

    expect(readRepoFile('pages/commander/reports/tax-compliance.js')).toContain('League Season Prize');
    expect(readRepoFile('pages/commander/reports/revenue.js')).toContain('RestrictedLeagueEscrowCard');
    expect(readRepoFile('pages/commander/reports/daily-summary.js')).toContain('RestrictedLeagueEscrowCard');
    expect(readRepoFile('pages/commander/exports.js')).toContain('League Season &amp; Escrow Audit Package');
    expect(readRepoFile('src/components/commander/cashier/CashierToolsPanel.jsx')).toContain('CageLeagueEscrowPanel');
    expect(readRepoFile('pages/commander/displays/index.js')).toContain('League Standings TV');
    expect(readRepoFile('pages/commander/displays/leaderboard.js')).toContain('pinnedLeagueId');
    expect(readRepoFile('pages/commander/displays/league-embed.js')).toContain('Points Available Tonight');
  });
});
