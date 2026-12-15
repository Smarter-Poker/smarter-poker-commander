/**
 * Restricted League Escrow Liability & Regulatory Audit Package Helper
 *
 * Keeps player-funded league prize pools (buy-in withholdings and paid season
 * membership dues) strictly segregated from house rake, time billing, and
 * membership revenue across Cage, Revenue, Z-Report, and Export surfaces.
 */
import { readAllPages, sortRows } from './pagedRead';
import { calculateEventPoints, getScoringLabel, parseLeagueConfig } from './leagueConfig';
import { prizePlaceTitle, prizeTextOf } from './leaderboardPrizes';
import { leagueTvFunding } from './seasonUi';

export const LEAGUE_ESCROW_LEAGUE_COLUMNS =
  'id, name, season, status, venue_id, venues, prize_pool, scoring_system, season_start, season_end, start_date, end_date, created_at';

export const LEAGUE_ESCROW_EVENT_RESULT_COLUMNS =
  'id, league_id, tournament_id, venue_id, player_key, player_name, finish_position, points, cashed, won, knockouts, early_bird, event_date, multiplier, withheld_amount, created_at, updated_at';

export const LEAGUE_ESCROW_MEMBERSHIP_COLUMNS =
  'id, league_id, venue_id, player_key, player_name, team_name, enrolled, dues_paid, dues_amount, dues_paid_at, dues_receipt_ref, created_at, updated_at';

export const LEAGUE_ESCROW_AUDIT_COLUMNS =
  'id, league_id, venue_id, action, actor_id, actor_name, summary, payload, created_at';

export const LEAGUE_ESCROW_ADJUSTMENT_COLUMNS =
  'id, league_id, venue_id, player_key, player_name, adjustment_type, points_delta, events_delta, wins_delta, cashes_delta, earnings_delta, knockouts_delta, reason, staff_name, created_at';

function roundMoney(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

function chunkList(items, size = 100) {
  const arr = Array.isArray(items) ? items : [];
  const out = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}

export function leagueMatchesVenue(league, venueId) {
  if (!league || venueId === null || venueId === undefined || venueId === '') return false;
  const target = String(venueId);
  if (league.venue_id !== null && league.venue_id !== undefined && String(league.venue_id) === target) {
    return true;
  }
  return Array.isArray(league.venues) && league.venues.some((v) => String(v) === target);
}

/**
 * Extracts `[league-prize:<leagueId>:<place>]` marker from `commander_tax_events.notes`
 * so Tax Compliance and accounting exports can identify League Season Prize W-2G / 1099 rows.
 */
export function parseLeaguePrizeTaxTag(notes) {
  const raw = String(notes || '');
  const match = raw.match(/\[league-prize:([^:\]\s]+):(\d+)\]/i);
  if (!match) return null;
  const place = Number(match[2]);
  return {
    league_id: match[1].trim(),
    place: Number.isFinite(place) && place > 0 ? place : null,
    label: 'League Season Prize',
  };
}

function timestampInWindow(isoOrDate, sinceMs, untilMs) {
  if (!Number.isFinite(sinceMs) && !Number.isFinite(untilMs)) return true;
  if (!isoOrDate) return false;
  const raw = String(isoOrDate).trim();
  if (!raw) return false;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return false;
  if (Number.isFinite(sinceMs) && ms < sinceMs) return false;
  if (Number.isFinite(untilMs) && ms >= untilMs) return false;
  return true;
}

/**
 * Pure reconciliation of Restricted League Escrow Liability across one or more leagues.
 * Practice leagues hold no real money and are excluded from financial escrow totals.
 */
export function computeLeagueEscrowReconciliation({
  leagues = [],
  eventResults = [],
  memberships = [],
  auditRows = [],
} = {}) {
  const realLeagues = (Array.isArray(leagues) ? leagues : []).filter(
    (lg) => lg && lg.id && !parseLeagueConfig(lg.scoring_system).practice
  );

  const resultsByLeague = new Map();
  for (const row of Array.isArray(eventResults) ? eventResults : []) {
    if (!row?.league_id) continue;
    const key = String(row.league_id);
    if (!resultsByLeague.has(key)) resultsByLeague.set(key, []);
    resultsByLeague.get(key).push(row);
  }

  const membersByLeague = new Map();
  for (const row of Array.isArray(memberships) ? memberships : []) {
    if (!row?.league_id) continue;
    const key = String(row.league_id);
    if (!membersByLeague.has(key)) membersByLeague.set(key, []);
    membersByLeague.get(key).push(row);
  }

  const auditsByLeague = new Map();
  for (const row of Array.isArray(auditRows) ? auditRows : []) {
    if (!row?.league_id) continue;
    const key = String(row.league_id);
    if (!auditsByLeague.has(key)) auditsByLeague.set(key, []);
    auditsByLeague.get(key).push(row);
  }

  let totalWithheld = 0;
  let totalDues = 0;
  let totalGrossInflows = 0;
  let totalDisbursed = 0;
  let totalRestrictedBalance = 0;
  let totalOverlayExposure = 0;

  const perLeague = realLeagues.map((league) => {
    const key = String(league.id);
    const cfg = parseLeagueConfig(league.scoring_system);
    const lResults = resultsByLeague.get(key) || [];
    const lMembers = membersByLeague.get(key) || [];
    const lAudits = auditsByLeague.get(key) || [];

    const withheldBuyins = roundMoney(
      lResults.reduce((sum, r) => sum + Math.max(0, Number(r?.withheld_amount) || 0), 0)
    );
    const paidMembers = lMembers.filter((m) => m && m.dues_paid === true);
    const duesCollected = roundMoney(
      paidMembers.reduce((sum, m) => sum + Math.max(0, Number(m?.dues_amount) || 0), 0)
    );
    const grossEscrowInflows = roundMoney(withheldBuyins + duesCollected);

    const payoutAudits = lAudits.filter((a) => a && a.action === 'season_payout');
    const prizesDisbursed = roundMoney(
      payoutAudits.reduce((sum, a) => {
        const amt = Number(a?.payload?.amount);
        return sum + (Number.isFinite(amt) && amt > 0 ? amt : 0);
      }, 0)
    );

    const restrictedEscrowBalance = roundMoney(Math.max(0, grossEscrowInflows - prizesDisbursed));
    const statusNorm = String(league.status || '').toLowerCase();
    const prizePool = roundMoney(Math.max(0, Number(league.prize_pool) || 0));
    const guaranteedOverlayExposure =
      ['active', 'completed'].includes(statusNorm) && prizePool > grossEscrowInflows
        ? roundMoney(prizePool - grossEscrowInflows)
        : 0;

    const distinctEvents = new Set(lResults.map((r) => r?.tournament_id).filter(Boolean));

    totalWithheld = roundMoney(totalWithheld + withheldBuyins);
    totalDues = roundMoney(totalDues + duesCollected);
    totalGrossInflows = roundMoney(totalGrossInflows + grossEscrowInflows);
    totalDisbursed = roundMoney(totalDisbursed + prizesDisbursed);
    totalRestrictedBalance = roundMoney(totalRestrictedBalance + restrictedEscrowBalance);
    totalOverlayExposure = roundMoney(totalOverlayExposure + guaranteedOverlayExposure);

    return {
      league_id: league.id,
      name: league.name || 'Poker League',
      season: league.season || '',
      status: statusNorm || 'active',
      funding_source: cfg.funding_source || 'withholding',
      season_dues_rate: roundMoney(cfg.season_dues || 0),
      withholding_pct: Number(cfg.withholding_pct) || 0,
      withholding_flat: roundMoney(cfg.withholding_flat || 0),
      scoring_label: getScoringLabel(league.scoring_system),
      prize_pool: prizePool,
      events_scored: distinctEvents.size,
      paid_dues_count: paidMembers.filter((m) => (Number(m?.dues_amount) || 0) > 0).length,
      payouts_count: payoutAudits.length,
      withheld_buyins: withheldBuyins,
      dues_collected: duesCollected,
      gross_escrow_inflows: grossEscrowInflows,
      prizes_disbursed: prizesDisbursed,
      restricted_escrow_balance: restrictedEscrowBalance,
      guaranteed_overlay_exposure: guaranteedOverlayExposure,
    };
  });

  return {
    withheld_buyins: totalWithheld,
    dues_collected: totalDues,
    gross_escrow_inflows: totalGrossInflows,
    prizes_disbursed: totalDisbursed,
    restricted_escrow_balance: totalRestrictedBalance,
    guaranteed_overlay_exposure: totalOverlayExposure,
    league_count: perLeague.length,
    active_league_count: perLeague.filter((l) => l.status === 'active').length,
    leagues: perLeague,
  };
}

/**
 * Reads all non-practice venue leagues and their event withholdings, paid dues,
 * and cage season payouts via paged reads (zero 1,000-row PostgREST truncation).
 *
 * When `sinceIso` or `untilIso` is supplied, top-level figures reflect activity
 * inside `[sinceIso, untilIso)` while `cumulative` always carries the live
 * balance-sheet Restricted League Escrow Liability across the venue's seasons.
 */
export async function loadVenueLeagueEscrowSummary(
  supabase,
  venueId,
  { sinceIso = null, untilIso = null, leagueId = null } = {}
) {
  const vid = Number(venueId);
  if (!supabase || !Number.isFinite(vid) || vid <= 0) {
    const empty = computeLeagueEscrowReconciliation();
    return { ...empty, period_filtered: false, cumulative: empty };
  }

  const venueFilter = `venue_id.eq.${vid},venues.cs.[${vid}]`;
  const { rows: rawLeagues } = await readAllPages(
    () => {
      let q = supabase
        .from('commander_leagues')
        .select(LEAGUE_ESCROW_LEAGUE_COLUMNS);
      if (typeof q.or === 'function') {
        q = q.or(venueFilter);
      } else {
        q = q.eq('venue_id', vid);
      }
      if (leagueId) {
        q = q.eq('id', String(leagueId));
      }
      return q;
    },
    { maxRows: 5000 }
  );

  const leagues = sortRows(
    (rawLeagues || []).filter(
      (l) => leagueMatchesVenue(l, vid) && !parseLeagueConfig(l.scoring_system).practice
    ),
    [['created_at', 'desc']]
  );

  if (leagues.length === 0) {
    const empty = computeLeagueEscrowReconciliation();
    return { ...empty, period_filtered: Boolean(sinceIso || untilIso), cumulative: empty };
  }

  const leagueIds = leagues.map((l) => l.id).filter(Boolean);
  const allEventResults = [];
  const allMemberships = [];
  const allAuditRows = [];

  for (const chunk of chunkList(leagueIds, 100)) {
    const [evRes, memRes, audRes] = await Promise.all([
      readAllPages(
        () => supabase
          .from('commander_league_event_results')
          .select(LEAGUE_ESCROW_EVENT_RESULT_COLUMNS)
          .in('league_id', chunk),
        { maxRows: 150000 }
      ),
      readAllPages(
        () => supabase
          .from('commander_league_memberships')
          .select(LEAGUE_ESCROW_MEMBERSHIP_COLUMNS)
          .in('league_id', chunk),
        { maxRows: 100000 }
      ),
      readAllPages(
        () => supabase
          .from('commander_league_audit_log')
          .select(LEAGUE_ESCROW_AUDIT_COLUMNS)
          .in('league_id', chunk)
          .eq('action', 'season_payout'),
        { maxRows: 50000 }
      ),
    ]);
    allEventResults.push(...evRes.rows);
    allMemberships.push(...memRes.rows);
    allAuditRows.push(...audRes.rows);
  }

  const cumulative = computeLeagueEscrowReconciliation({
    leagues,
    eventResults: allEventResults,
    memberships: allMemberships,
    auditRows: allAuditRows,
  });

  const sinceMs = sinceIso ? Date.parse(String(sinceIso)) : NaN;
  const untilMs = untilIso ? Date.parse(String(untilIso)) : NaN;
  const hasWindow = Number.isFinite(sinceMs) || Number.isFinite(untilMs);

  if (!hasWindow) {
    return {
      ...cumulative,
      period_filtered: false,
      cumulative,
    };
  }

  const windowedResults = allEventResults.filter((r) =>
    timestampInWindow(r?.created_at || r?.updated_at || r?.event_date, sinceMs, untilMs)
  );
  const windowedMemberships = allMemberships.filter((m) =>
    timestampInWindow(m?.dues_paid_at || m?.updated_at || m?.created_at, sinceMs, untilMs)
  );
  const windowedAudits = allAuditRows.filter((a) =>
    timestampInWindow(a?.created_at, sinceMs, untilMs)
  );

  const periodSummary = computeLeagueEscrowReconciliation({
    leagues,
    eventResults: windowedResults,
    memberships: windowedMemberships,
    auditRows: windowedAudits,
  });

  return {
    ...periodSummary,
    period_filtered: true,
    cumulative,
  };
}

function escapeCsvCell(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'number') {
    return Number.isFinite(val) ? String(val) : '';
  }
  if (typeof val === 'boolean') {
    return val ? 'true' : 'false';
  }
  let text = String(val);
  // Prevent spreadsheet formula injection while keeping negative numbers intact.
  if (/^[=+\-@\t\r]/.test(text) && !/^-\d+(\.\d+)?$/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function encodeCsvSheet(headers, rows) {
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of Array.isArray(rows) ? rows : []) {
    lines.push((Array.isArray(row) ? row : []).map(escapeCsvCell).join(','));
  }
  return lines.join('\r\n');
}

/**
 * Builds a structured multi-sheet CSV & JSON audit package for one league
 * (or a venue-wide league set) suitable for CPA accounting and gaming regulators.
 */
export function buildLeagueAuditCsvBundle({
  league = null,
  standings = [],
  eventResults = [],
  adjustments = [],
  memberships = [],
  auditLog = [],
  escrow = null,
} = {}) {
  const resolvedEscrow = escrow || computeLeagueEscrowReconciliation({
    leagues: league ? [league] : [],
    eventResults,
    memberships,
    auditRows: auditLog,
  });

  const overviewRows = (resolvedEscrow.leagues && resolvedEscrow.leagues.length > 0
    ? resolvedEscrow.leagues
    : (league ? [{
      league_id: league.id || '',
      name: league.name || 'Poker League',
      season: league.season || '',
      status: league.status || 'active',
      funding_source: parseLeagueConfig(league.scoring_system).funding_source,
      scoring_label: getScoringLabel(league.scoring_system),
      prize_pool: roundMoney(league.prize_pool || 0),
      events_scored: 0,
      withheld_buyins: resolvedEscrow.withheld_buyins || 0,
      dues_collected: resolvedEscrow.dues_collected || 0,
      gross_escrow_inflows: resolvedEscrow.gross_escrow_inflows || 0,
      prizes_disbursed: resolvedEscrow.prizes_disbursed || 0,
      restricted_escrow_balance: resolvedEscrow.restricted_escrow_balance || 0,
      guaranteed_overlay_exposure: resolvedEscrow.guaranteed_overlay_exposure || 0,
    }] : [])
  ).map((l) => [
    l.league_id,
    l.name,
    l.season,
    l.status,
    l.funding_source,
    l.scoring_label,
    l.prize_pool.toFixed(2),
    l.events_scored,
    l.withheld_buyins.toFixed(2),
    l.dues_collected.toFixed(2),
    l.gross_escrow_inflows.toFixed(2),
    l.prizes_disbursed.toFixed(2),
    l.restricted_escrow_balance.toFixed(2),
    l.guaranteed_overlay_exposure.toFixed(2),
  ]);

  const standingsRows = (Array.isArray(standings) ? standings : []).map((s, idx) => [
    s.rank ?? idx + 1,
    s.player_name || 'Player',
    Number(s.points) || 0,
    Number(s.events_played) || 0,
    Number(s.wins) || 0,
    Number(s.cashes) || 0,
    Number(s.knockouts) || 0,
    Number(s.final_tables) || 0,
    Boolean(s.qualified),
    Boolean(s.clinched),
    s.team_name || '',
  ]);

  const orderedResults = sortRows([...(Array.isArray(eventResults) ? eventResults : [])], [
    ['event_date', 'desc'],
    ['finish_position', 'asc'],
  ]);
  const eventResultRows = orderedResults.map((r) => [
    r.league_id || league?.id || '',
    r.event_date || '',
    r.tournament_id || '',
    r.player_name || 'Player',
    r.finish_position ?? '',
    Number(r.points) || 0,
    Number(r.knockouts) || 0,
    Boolean(r.early_bird),
    Number(r.multiplier) || 1,
    roundMoney(r.withheld_amount || 0).toFixed(2),
  ]);

  const orderedMemberships = sortRows([...(Array.isArray(memberships) ? memberships : [])], [
    ['player_name', 'asc'],
  ]);
  const membershipRows = orderedMemberships.map((m) => [
    m.league_id || league?.id || '',
    m.player_name || 'Player',
    m.team_name || '',
    Boolean(m.enrolled),
    Boolean(m.dues_paid),
    roundMoney(m.dues_amount || 0).toFixed(2),
    m.dues_paid_at || '',
    m.dues_receipt_ref || '',
  ]);

  const orderedAdjustments = sortRows([...(Array.isArray(adjustments) ? adjustments : [])], [
    ['created_at', 'desc'],
  ]);
  const adjustmentRows = orderedAdjustments.map((a) => [
    a.league_id || league?.id || '',
    a.created_at || '',
    a.player_name || 'Player',
    a.adjustment_type || 'manual',
    Number(a.points_delta) || 0,
    Number(a.events_delta) || 0,
    Number(a.wins_delta) || 0,
    Number(a.cashes_delta) || 0,
    Number(a.knockouts_delta) || 0,
    a.reason || '',
    a.staff_name || '',
  ]);

  const orderedAudits = sortRows([...(Array.isArray(auditLog) ? auditLog : [])], [
    ['created_at', 'desc'],
  ]);
  const auditRows = orderedAudits.map((a) => {
    const p = a?.payload && typeof a.payload === 'object' ? a.payload : {};
    return [
      a.league_id || league?.id || '',
      a.created_at || '',
      a.action || '',
      a.actor_name || '',
      a.summary || '',
      p.place ?? '',
      p.amount !== undefined && p.amount !== null ? roundMoney(p.amount).toFixed(2) : '',
      p.cash_transaction_id || '',
      p.tax_event_id || '',
    ];
  });

  const sectionDefs = [
    {
      key: 'escrow_summary',
      title: 'Restricted League Escrow Summary (Non-House Funds)',
      headers: [
        'league_id', 'league_name', 'season', 'status', 'funding_source', 'scoring_formula',
        'target_prize_pool', 'events_scored', 'withheld_buyins', 'dues_collected',
        'gross_escrow_inflows', 'prizes_disbursed', 'restricted_escrow_balance',
        'guaranteed_overlay_exposure',
      ],
      rows: overviewRows,
    },
    {
      key: 'standings',
      title: 'Season Standings',
      headers: [
        'rank', 'player_name', 'points', 'events_played', 'wins', 'cashes',
        'knockouts', 'final_tables', 'qualified', 'clinched', 'team_name',
      ],
      rows: standingsRows,
    },
    {
      key: 'event_results',
      title: 'Scored Event Results & Buy-In Withholdings',
      headers: [
        'league_id', 'event_date', 'tournament_id', 'player_name', 'finish_position',
        'points', 'knockouts', 'early_bird', 'multiplier', 'withheld_amount',
      ],
      rows: eventResultRows,
    },
    {
      key: 'memberships',
      title: 'Season Memberships & Paid Dues',
      headers: [
        'league_id', 'player_name', 'team_name', 'enrolled', 'dues_paid',
        'dues_amount', 'dues_paid_at', 'dues_receipt_ref',
      ],
      rows: membershipRows,
    },
    {
      key: 'adjustments',
      title: 'Audited Score Adjustments',
      headers: [
        'league_id', 'created_at', 'player_name', 'adjustment_type', 'points_delta',
        'events_delta', 'wins_delta', 'cashes_delta', 'knockouts_delta', 'reason', 'staff_name',
      ],
      rows: adjustmentRows,
    },
    {
      key: 'audit_log',
      title: 'League & Season Payout Audit Log',
      headers: [
        'league_id', 'created_at', 'action', 'actor_name', 'summary',
        'payout_place', 'payout_amount', 'cash_transaction_id', 'tax_event_id',
      ],
      rows: auditRows,
    },
  ];

  const sections = sectionDefs.map((sec) => ({
    ...sec,
    row_count: sec.rows.length,
    csv: encodeCsvSheet(sec.headers, sec.rows),
  }));

  const sheets = Object.fromEntries(sections.map((s) => [s.key, s.csv]));
  const combinedCsv = sections
    .map((s) => `# ${s.title}\r\n${s.csv}`)
    .join('\r\n\r\n');

  return {
    escrow: resolvedEscrow,
    sections,
    sheets,
    combined_csv: combinedCsv,
  };
}

function normalizeDisplayPrizes(prizes) {
  if (!Array.isArray(prizes)) return [];
  return prizes
    .map((p, idx) => {
      if (typeof p === 'number' || typeof p === 'string') {
        return {
          place: idx + 1,
          label: prizePlaceTitle(idx + 1),
          amount: Number(p) || 0,
          text: typeof p === 'string' && !Number(p) ? p : '',
        };
      }
      if (p && typeof p === 'object') {
        const amt = Number(p.amount ?? p.prize_amount ?? p.value ?? 0) || 0;
        const place = p.place ?? p.rank ?? p.position ?? idx + 1;
        const label = prizePlaceTitle(p.label || place, p.position ?? idx + 1);
        return {
          place,
          label,
          amount: amt,
          text: prizeTextOf(p, p.label || p.place) || p.description || '',
        };
      }
      return null;
    })
    .filter(Boolean);
}

/**
 * Formats the top active secondary award leader from a league board response
 * for the TV wallboard header/subtitle. Pure.
 */
export function formatLeagueSecondaryAwardLeader(secondaryAwards) {
  if (!secondaryAwards || typeof secondaryAwards !== 'object') return null;
  if (secondaryAwards.bounty_hunter?.player_name && Number(secondaryAwards.bounty_hunter.knockouts) > 0) {
    return `Bounty Leader: ${secondaryAwards.bounty_hunter.player_name} (${secondaryAwards.bounty_hunter.knockouts} KOs)`;
  }
  if (secondaryAwards.monthly_leader?.player_name && Number(secondaryAwards.monthly_leader.points) > 0) {
    return `Monthly Leader: ${secondaryAwards.monthly_leader.player_name} (${secondaryAwards.monthly_leader.points} Pts)`;
  }
  if (secondaryAwards.iron_man?.player_name && Number(secondaryAwards.iron_man.events_played) > 0) {
    return `Iron Man: ${secondaryAwards.iron_man.player_name} (${secondaryAwards.iron_man.events_played} Events)`;
  }
  if (secondaryAwards.final_table_machine?.player_name && Number(secondaryAwards.final_table_machine.final_tables) > 0) {
    return `Final Table Leader: ${secondaryAwards.final_table_machine.player_name} (${secondaryAwards.final_table_machine.final_tables} FTs)`;
  }
  if (secondaryAwards.biggest_climber?.player_name && Number(secondaryAwards.biggest_climber.rank_delta) > 0) {
    return `Biggest Climber: ${secondaryAwards.biggest_climber.player_name} (+${secondaryAwards.biggest_climber.rank_delta})`;
  }
  return null;
}

/**
 * Builds a TV board object for one league from `/api/commander/leagues/[id]/standings`,
 * including Cut Line rank/points and Secondary Award leader metadata. Pure.
 */
export function buildLeagueTvBoard(standingsPayload, fallbackLeague = null, { pinned = false } = {}) {
  const payload = standingsPayload && typeof standingsPayload === 'object' ? standingsPayload : {};
  const lg = payload.league && typeof payload.league === 'object' ? payload.league : (fallbackLeague || {});
  const standings = Array.isArray(payload.standings) ? payload.standings : [];
  const stSummary = payload.summary && typeof payload.summary === 'object' ? payload.summary : {};
  const cutRank = Number(stSummary.cut_line_rank) || null;
  const cutPoints = stSummary.cut_line_points !== undefined && stSummary.cut_line_points !== null
    ? Number(stSummary.cut_line_points)
    : (cutRank && standings[cutRank - 1] ? Number(standings[cutRank - 1].points || 0) : null);
  const scoringSource = lg.scoring_system ?? fallbackLeague?.scoring_system;
  const sponsor = parseLeagueConfig(scoringSource).sponsor || payload.config?.sponsor || null;
  const funding = leagueTvFunding(payload, lg);
  const secondaryAwardLabel = formatLeagueSecondaryAwardLeader(payload.secondary_awards);
  const cutLineLabel = cutRank
    ? `Cut Line: Top ${cutRank}${Number.isFinite(cutPoints) ? ` (${cutPoints.toLocaleString()} Pts)` : ''}`
    : null;
  const scoringLabel = stSummary.scoring_label || getScoringLabel(scoringSource);
  const maxPts = Math.max(...standings.map((s) => Number(s.points || 0)), 1);

  const subtitleParts = [
    `${Number(stSummary.total_players || standings.length)} Players`,
    scoringLabel,
    cutLineLabel,
    secondaryAwardLabel,
    funding.pool ? `$${Number(funding.pool).toLocaleString()} Prize Pool` : null,
    sponsor?.name ? `Presented By ${sponsor.name}` : null,
  ].filter(Boolean);

  return {
    id: `league-${lg.id || fallbackLeague?.id || 'pinned'}`,
    leagueId: lg.id || fallbackLeague?.id || null,
    pinned: Boolean(pinned),
    title: lg.name || fallbackLeague?.name || 'Poker League Standings',
    subtitle: subtitleParts.join(' · '),
    cutLineRank: cutRank,
    cutLinePoints: Number.isFinite(cutPoints) ? cutPoints : null,
    cutLineLabel,
    secondaryAwardLabel,
    scoreHeader: 'POINTS',
    source: 'league',
    prizePoolTotal: funding.pool,
    prizes: funding.ladder || normalizeDisplayPrizes(lg.prizes || fallbackLeague?.prizes),
    entries: standings.slice(0, 12).map((s, i) => ({
      rank: s.rank || i + 1,
      name: s.player_name || 'Player',
      avatar: s.avatar_url,
      score: Number(s.points || 0),
      scoreDisplay: Number(s.points || 0).toLocaleString(),
      detail: [
        s.events_played ? `${s.events_played} ${Number(s.events_played) === 1 ? 'Event' : 'Events'}` : null,
        s.wins ? `${s.wins} ${Number(s.wins) === 1 ? 'Win' : 'Wins'}` : null,
        s.cashes ? `${s.cashes} ${Number(s.cashes) === 1 ? 'Cash' : 'Cashes'}` : null,
        s.earnings ? `$${Number(s.earnings).toLocaleString()}` : null,
      ].filter(Boolean).join(' · '),
      barPct: Math.round((Number(s.points || 0) / maxPts) * 100),
      clinched: Boolean(s.clinched),
      rankDelta: Number(s.rank_delta) || 0,
      cutAfter: Boolean(cutRank) && (s.rank || i + 1) === cutRank && standings.length > cutRank,
    })),
  };
}

/**
 * Pure calculator for the public embed's "Points Available Tonight" pill.
 */
export function computePointsAvailableTonight(
  scoringRules,
  { fieldSize = 27, buyin = 100 } = {}
) {
  const cfg = parseLeagueConfig(scoringRules);
  const field = Math.max(9, Number(fieldSize) || 27);
  const ctx = { fieldSize: field, buyin: Math.max(0, Number(buyin) || 100), multiplier: 1 };

  const firstPlace = calculateEventPoints(
    { finish_position: 1, knockouts: cfg.per_knockout > 0 ? 4 : 0, cashed: true, early_bird: cfg.early_bird_bonus > 0, entries: 1 },
    cfg,
    ctx
  );
  const finalTableNinth = calculateEventPoints(
    { finish_position: 9, knockouts: 0, cashed: false, early_bird: false, entries: 1 },
    cfg,
    ctx
  );
  const attendanceFloor = calculateEventPoints(
    { finish_position: null, knockouts: 0, cashed: false, early_bird: cfg.early_bird_bonus > 0, entries: 1 },
    cfg,
    ctx
  );

  return {
    field_size: field,
    first_place_points: firstPlace,
    final_table_points: finalTableNinth,
    show_up_points: attendanceFloor,
    early_bird_bonus: Number(cfg.early_bird_bonus) || 0,
    per_knockout: Number(cfg.per_knockout) || 0,
  };
}
