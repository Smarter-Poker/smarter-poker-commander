/**
 * League Season Operations API (2026-12-13, leagues phase 2)
 *
 * GET  /api/commander/leagues/[id]/season?view=...
 *   audit        - the league audit trail, newest first
 *   adjustments  - manual adjustments, imports and voids
 *   members      - the roster: enrollment, teams, dues
 *   events       - every finished room event in the season, scored or not,
 *                  with its exclusion / multiplier override
 *   insights     - turnout trend, average field, at-risk regulars
 *   breakdown    - one player's event-by-event points (?player_key=)
 *   payouts      - the season prize ladder and what the cage has paid
 *
 * POST /api/commander/leagues/[id]/season  { action, ... }
 *   adjust, void_adjustment, import_standings, merge_players,
 *   event_override, enroll, unenroll, set_team, lock_rules, unlock_rules,
 *   preview_rules, link_schedule, seed_championship, archive_season,
 *   collect_dues, pay_place
 *
 * Every write is staff-only, venue-scoped, role-checked, recorded in
 * commander_league_audit_log and followed by a standings rebuild, so a
 * $5,000 season race can always be explained line by line.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';
import { nameKey } from '../../../../src/lib/commander/playerIdentity';
import {
  parseLeagueConfig,
  sanitizeScoringSystemInput,
  resolvePlayerAlias,
  rulesWithSeasonState,
  calculateEventPoints,
  buildLeagueRulesSummary,
  buildLeagueRulesSummaryEs,
  computeLockedRulesDigest,
  addDaysIso,
  EVENT_MULTIPLIERS,
} from '../../../../src/lib/commander/leagueConfig';
import {
  buildLeagueIntegrityAudit,
  computeLiveProjectedStandings,
  parseLeagueCsvImport,
  summarizeSponsorRoi,
  invalidateLeagueBoardCache,
  broadcastLeagueUpdate,
} from '../../../../src/lib/commander/leaguePhase6';
import {
  buildPreFinaleReadinessGate,
  buildSeasonHealthMetrics,
  buildBiggestMoversAndBubbleWatch,
  buildAllTimeVenueLeaderboard,
  selectBroadcastSegment,
  isWithinEarlyBirdWindow,
  invalidateDbBoardSnapshot,
  normalizeExcludedIdsSet,
} from '../../../../src/lib/commander/leaguePhase7';
import { sendPushNotification } from '../../../../src/lib/commander/pushNotifications';
import {
  loadEffectivePlayerNotificationPrefs,
  isPushNotificationAllowed,
  isChannelNotificationOptedOut,
} from '../../../../src/lib/commander/playerNotificationPrefs';
import { readHallOfFame } from '../../../../src/lib/commander/leagueBoard';
import {
  applyTournamentToLeagues,
  rebuildLeagueStandings,
  scoreEventForLeague,
  standingsFromResults,
  sortStandingsByTiebreakers,
  readLeagueScoringInputs,
  seasonWindowIso,
  readMemberKeys,
  seasonTournamentIds,
} from '../../../../src/lib/commander/leagueStandings';
import { loadLeagueBoard, attendanceInsights, loadRegionalCircuitStandings } from '../../../../src/lib/commander/leagueBoard';
import {
  loadLeagueForStaff,
  requireRole,
  writeLeagueAudit,
  approveLockedChange,
  sendError,
  cleanText,
  staffName,
  staffUuid,
  leagueHomeVenue,
  LEAGUE_MANAGER_ROLES,
  LEAGUE_SUPERVISOR_ROLES,
} from '../../../../src/lib/commander/leagueOps';
import { uniqueViolationKind } from '../../../../src/lib/commander/dbErrors';
import { recordPromoPayout } from '../../../../src/lib/commander/cageTags';
import { resolveMemberCashTag, placeMemberTag, memberTagOf } from '../../../../src/lib/commander/cashMemberTag';
import {
  checkExpiredIdStop, readIdExpiredOverrideReason, recordExpiredIdOverride, withIdExpiredOverrideMarker, OVERRIDE_NOT_RECORDED,
} from '../../../../src/lib/commander/expiredIdStop';
import { resolveApprovingStaff } from '../../../../src/lib/commander/dualCustody';
import { isReportable } from '../../../../src/lib/commander/w2gRules';
import { evaluatePromoPayout1099Gate } from '../../../../src/lib/commander/promo1099MiscAggregator';
import { businessDateKey, zonedTimeToDate, formatDateKey } from '../../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../../src/lib/commander/venueTimeZone';
import { snakeSeatOrder } from '../../../../src/lib/commander/leagueSeeding';
import { removedFromBoard, collusionSignals, nextAlternate, disputesFromAudit, finalizationState, payoutPlan } from '../../../../src/lib/commander/leagueIntegrity';
import { getExcludedPlayerIdsForVenue } from '../../../../src/lib/commander/selfExclusionGuard';
import { weeklyOccurrences, skipDateSet } from '../../../../src/lib/commander/weeklySchedule';
import { publishVenueSocialEvent } from '../../../../src/lib/commander/socialAutoPost';
import { sendLeagueNightReminders } from '../../../../src/lib/commander/leagueAlerts';
import { duesReceiptPayload } from '../../../../src/lib/commander/seasonUi';
import { entryIdentity } from '../../../../src/lib/commander/playerIdentity';
import { templateRules } from '../templates';
import { normalizeCashTxPaymentMethod } from '../../../../src/lib/commander/paymentMethods';
import { sameOperatorVenueIds, verifySharedVenueOperator } from '../../../../src/lib/commander/crossVenueVouchers';
import { CASHIER_VIEW_ROLES } from '../../../../src/lib/commander/roleGuard';
import { isClubJaqkProtectedDemoMutation } from '../../../../src/lib/commander/clubJaqkDemo24x7';

const LEAGUE_FINANCE_VIEW_ROLES = ['owner', 'manager', 'admin', 'gm', 'dualrate', 'cashier'];
const LEAGUE_TAX_EXPORT_ROLES = ['owner', 'manager', 'admin', 'gm', 'cashier'];

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('leagues/[id]/season');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_RE = /^[pmn]:.{1,200}$/;
const MAX_IMPORT_ROWS = 2000;

function intOr(v, d = 0, min = -1000000, max = 1000000) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return d;
  return Math.min(max, Math.max(min, n));
}

function moneyOr(v, d = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : d;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'GET Or POST Allowed');
    }
    const staff = await guardStaff(req, res);
    if (!staff) return;
    const league = await loadLeagueForStaff(getSupabase(), res, req.query.id, staff);
    if (!league) return;

    if (req.method === 'GET') return await handleView(req, res, league, staff);
    return await handleAction(req, res, league, staff);
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('[leagues/season]', err?.message || err);
    if (!res.headersSent) return sendError(res, 500, 'SERVER_ERROR', 'League Season Request Failed');
  }
}

// ───────────────────────────────────────────────────────────── views ──

async function handleView(req, res, league, staff) {
  const sb = getSupabase();
  const view = String(req.query.view || '');
  const cfg = parseLeagueConfig(league.scoring_system);

  if (view === 'audit') {
    const { data, error } = await sb.from('commander_league_audit_log')
      .select('id, action, actor_name, summary, payload, created_at')
      .eq('league_id', league.id)
      .order('created_at', { ascending: false })
      .limit(500);
    if (error) throw error;
    return res.status(200).json({ success: true, data: { audit: data || [] } });
  }

  if (view === 'adjustments') {
    const { rows } = await readAllPages(
      () => sb.from('commander_league_adjustments')
        .select('id, player_key, player_name, adjustment_type, points_delta, events_delta, wins_delta, cashes_delta, earnings_delta, knockouts_delta, reason, staff_name, created_at')
        .eq('league_id', league.id),
      { maxRows: 20000 }
    );
    rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    return res.status(200).json({ success: true, data: { adjustments: rows } });
  }

  if (view === 'members') {
    const { rows } = await readAllPages(
      () => sb.from('commander_league_memberships')
        .select('id, player_key, player_id, member_id, player_name, team_name, enrolled, dues_paid, dues_amount, dues_paid_at, dues_receipt_ref, created_at').neq('commander_unlisted', true)
        .eq('league_id', league.id),
      { maxRows: 20000 }
    );
    rows.sort((a, b) => String(a.player_name || '').localeCompare(String(b.player_name || '')));
    return res.status(200).json({ success: true, data: { members: rows, config: { enrollment_mode: cfg.enrollment_mode, season_dues: cfg.season_dues, teams_enabled: cfg.teams_enabled, team_max_size: cfg.team_max_size } } });
  }

  if (view === 'events') {
    return res.status(200).json({ success: true, data: { events: await seasonEvents(sb, league) } });
  }

  if (view === 'insights') {
    const { rows } = await readAllPages(
      () => sb.from('commander_league_event_results')
        .select('id, tournament_id, player_key, player_id, member_id, player_name, event_date').neq('commander_unlisted', true)
        .eq('league_id', league.id),
      { maxRows: 100000 }
    );
    const venues = [...new Set([league.venue_id, ...(Array.isArray(league.venues) ? league.venues : [])].map(Number).filter(v => Number.isFinite(v) && v > 0))];
    const excludedIds = new Set();
    let exclusionFailed = false;
    for (const v of venues) {
      try {
        const ids = await getExcludedPlayerIdsForVenue(sb, v);
        for (const id of ids || []) excludedIds.add(String(id));
      } catch {
        exclusionFailed = true;
      }
    }
    if (exclusionFailed) {
      const base = attendanceInsights(rows, { aliases: cfg.player_aliases });
      return res.status(200).json({ success: true, data: { ...base, at_risk_regulars: [], exclusion_check_failed: true } });
    }
    const enriched = rows.map(r => ({
      ...r,
      player_key: resolvePlayerAlias(r.player_key, cfg.player_aliases),
      player_id: r.player_id || (String(r.player_key || '').startsWith('p:') ? String(r.player_key).slice(2) : null),
      member_id: r.member_id || (String(r.player_key || '').startsWith('m:') ? String(r.player_key).slice(2) : null),
    }));
    const removed = removedFromBoard(enriched, { excludedIds: [...excludedIds], movedOut: cfg.moved_out || {} });
    const excludedKeys = new Set(removed.keys());
    for (const id of excludedIds) {
      excludedKeys.add(resolvePlayerAlias(`p:${id}`, cfg.player_aliases));
      excludedKeys.add(resolvePlayerAlias(`m:${id}`, cfg.player_aliases));
    }
    return res.status(200).json({ success: true, data: attendanceInsights(rows, { aliases: cfg.player_aliases, excludedKeys }) });
  }

  if (view === 'breakdown') {
    const key = String(req.query.player_key || '');
    if (!KEY_RE.test(key)) return sendError(res, 400, 'VALIDATION_ERROR', 'Player Required');
    const [{ rows: evRows }, { rows: adjRows }] = await Promise.all([
      readAllPages(() => sb.from('commander_league_event_results')
        .select('id, tournament_id, finish_position, points, knockouts, cashed, won, earnings, event_date, multiplier, early_bird').neq('commander_unlisted', true)
        .eq('league_id', league.id).eq('player_key', key), { maxRows: 5000 }),
      readAllPages(() => sb.from('commander_league_adjustments')
        .select('id, adjustment_type, points_delta, reason, staff_name, created_at')
        .eq('league_id', league.id).eq('player_key', key), { maxRows: 5000 }),
    ]);
    const tIds = [...new Set(evRows.map(r => r.tournament_id))];
    const names = new Map();
    for (let i = 0; i < tIds.length; i += 100) {
      const { data, error } = await sb.from('commander_tournaments').select('id, name').in('id', tIds.slice(i, i + 100));
      if (error) throw error;
      for (const t of data || []) names.set(t.id, t.name);
    }
    // Which scores count under Best-N / Drop-Lowest.
    const sorted = [...evRows].sort((a, b) => (Number(b.points) || 0) - (Number(a.points) || 0));
    let countedN = sorted.length;
    if (cfg.best_n_events > 0) countedN = Math.min(sorted.length, cfg.best_n_events);
    else if (cfg.drop_lowest_n > 0) countedN = Math.max(0, sorted.length - cfg.drop_lowest_n);
    const counted = new Set(sorted.slice(0, countedN).map(r => r.id));
    const events = evRows
      .map(r => ({ ...r, tournament_name: names.get(r.tournament_id) || 'Tournament', counted: counted.has(r.id) }))
      .sort((a, b) => String(b.event_date || '').localeCompare(String(a.event_date || '')));
    return res.status(200).json({ success: true, data: { events, adjustments: adjRows } });
  }

  if (view === 'payouts') {
    if (!requireRole(res, staff, CASHIER_VIEW_ROLES, 'Viewing Season Payouts')) return;
    const board = await loadLeagueBoard(sb, league, { sync: false, forSettlement: true });
    const plan = payoutPlan(board);
    const { data: paid, error } = await sb.from('commander_league_audit_log')
      .select('id, payload, created_at, actor_name')
      .eq('league_id', league.id)
      .eq('action', 'season_payout')
      .order('created_at', { ascending: true })
      .limit(200);
    if (error) throw error;
    const paidByPlace = new Map((paid || []).map(p => [Number(p.payload?.place), { ...p.payload, paid_at: p.created_at, paid_by: p.actor_name }]));
    return res.status(200).json({
      success: true,
      data: {
        pool: board.summary.prize_pool,
        accrued: board.summary.accrued_prize_pool,
        // The same plan the cage pays from: after finalization these are the
        // reviewed names and amounts, not today's live board.
        ladder: plan.map(r => ({ ...r, paid: paidByPlace.get(r.place) || null })),
        finalized: Boolean(board.finalization.finalized),
        season_completed: ['completed', 'closed'].includes(String(league.status)),
      },
    });
  }

  if (view === 'revenue') {
    if (!requireRole(res, staff, LEAGUE_FINANCE_VIEW_ROLES, 'Viewing League Financial Revenue')) return;
    return res.status(200).json({ success: true, data: await revenueView(sb, league) });
  }
  if (view === 'checklist') {
    return res.status(200).json({ success: true, data: await checklistView(sb, league) });
  }
  if (view === 'payout_export') {
    if (!requireRole(res, staff, LEAGUE_TAX_EXPORT_ROLES, 'Exporting Season Payouts')) return;
    return res.status(200).json({ success: true, data: await payoutExportView(sb, league) });
  }

  if (view === 'integrity') {
    if (!requireRole(res, staff, LEAGUE_FINANCE_VIEW_ROLES, 'Viewing League Financial And Collusion Integrity')) return;
    return res.status(200).json({ success: true, data: await integrityView(sb, league) });
  }

  if (view === 'regional') {
    const homeVenue = leagueHomeVenue(league, staff);
    if (cfg.parent_league_id && String(cfg.parent_league_id) !== String(league.id)) {
      const { data: parentLeague, error: pErr } = await sb
        .from('commander_leagues')
        .select('id, venue_id, venues')
        .eq('id', cfg.parent_league_id)
        .maybeSingle();
      if (pErr) throw pErr;
      if (parentLeague) {
        const parentVenue = parentLeague.venue_id
          ?? (Array.isArray(parentLeague.venues) ? Number(parentLeague.venues[0]) : null);
        if (homeVenue && parentVenue && Number(homeVenue) !== Number(parentVenue)) {
          const shared = await verifySharedVenueOperator(sb, homeVenue, parentVenue);
          if (!shared.ok) {
            return sendError(res, shared.error.status, shared.error.code, shared.error.message);
          }
        }
      }
    }
    const regional = await loadRegionalCircuitStandings(sb, league.id);
    if (regional?.exclusion_check_failed) {
      return sendError(res, 503, 'RG_CHECK_UNAVAILABLE', 'Self-Exclusion Check Unavailable');
    }
    return res.status(200).json({ success: true, data: regional });
  }

  if (view === 'rulebook') {
    return res.status(200).json({
      success: true,
      data: {
        league_id: league.id,
        name: league.name,
        season: league.season || '',
        rules_locked: Boolean(cfg.rules_locked),
        rules_digest: computeLockedRulesDigest(league),
        summary_en: buildLeagueRulesSummary(league),
        summary_es: buildLeagueRulesSummaryEs(league),
        funding_source: cfg.funding_source,
        withholding_pct: cfg.withholding_pct,
        withholding_flat: cfg.withholding_flat,
        season_dues: cfg.season_dues,
        dispute_window_hours: cfg.dispute_window_hours,
      },
    });
  }

  if (view === 'integrity') {
    const board = await loadLeagueBoard(sb, league, { sync: false, limit: 2000, includeIntegrity: false });
    const { rows: adjRows } = await readAllPages(
      () => sb.from('commander_league_adjustments')
        .select('id, player_key, player_name, points_delta, reason')
        .eq('league_id', league.id),
      { maxRows: 5000 }
    );
    const audit = buildLeagueIntegrityAudit({
      standings: board?.standings || [],
      eventRows: board?.event_rows || [],
      adjustments: adjRows || [],
      aliases: cfg.player_aliases || {},
    });
    return res.status(200).json({ success: true, data: audit });
  }

  if (view === 'sponsor_roi') {
    if (!requireRole(res, staff, LEAGUE_FINANCE_VIEW_ROLES, 'Viewing League Sponsor ROI')) return;
    const legacy = summarizeSponsorRoi(cfg);
    const { data: rpcRows, error: rpcErr } = await sb.rpc('commander_league_sponsor_roi', { p_league_id: league.id });
    if (rpcErr) {
      return res.status(200).json({ success: true, data: legacy });
    }
    const mergedSurfaces = { ...(legacy.surfaces || {}) };
    let totalImpressions = Number(legacy.total_impressions) || 0;
    let totalClicks = Number(legacy.total_clicks) || 0;
    for (const row of rpcRows || []) {
      const surf = String(row.surface || 'hub');
      const imp = Number(row.impressions) || 0;
      const clk = Number(row.clicks) || 0;
      const prev = mergedSurfaces[surf] || { impressions: 0, clicks: 0, ctr_pct: 0 };
      const nextImp = (Number(prev.impressions) || 0) + imp;
      const nextClk = (Number(prev.clicks) || 0) + clk;
      mergedSurfaces[surf] = {
        impressions: nextImp,
        clicks: nextClk,
        ctr_pct: nextImp > 0 ? Math.round((nextClk / nextImp) * 1000) / 10 : 0,
      };
      totalImpressions += imp;
      totalClicks += clk;
    }
    return res.status(200).json({
      success: true,
      data: {
        ...legacy,
        total_impressions: totalImpressions,
        total_clicks: totalClicks,
        ctr_pct: totalImpressions > 0 ? Math.round((totalClicks / totalImpressions) * 1000) / 10 : 0,
        surfaces: mergedSurfaces,
        source: 'normalized_table',
      },
    });
  }

  if (view === 'roster_requests') {
    const { data: dbReqs, error: rrErr } = await sb
      .from('commander_league_roster_requests')
      .select('id, team_name, captain_user_id, captain_name, request_type, target_player_name, replacing_player_name, notes, status, review_note, reviewed_by_staff_id, reviewed_at, created_at')
      .eq('league_id', league.id)
      .order('created_at', { ascending: false })
      .limit(200);
    if (rrErr) throw rrErr;
    const legacyReqs = Array.isArray(cfg.roster_requests) ? cfg.roster_requests : [];
    const seen = new Set((dbReqs || []).map((r) => String(r.id)));
    const combined = [...(dbReqs || []), ...legacyReqs.filter((r) => !seen.has(String(r.id)))];
    return res.status(200).json({ success: true, data: { requests: combined } });
  }

  if (view === 'readiness') {
    const [board, evList] = await Promise.all([
      loadLeagueBoard(sb, league, { sync: false, limit: 1000, includeIntegrity: true }),
      seasonEvents(sb, league),
    ]);
    const gate = buildPreFinaleReadinessGate({
      board,
      disputes: board?.disputes || [],
      unscoredEvents: evList || [],
      duesMembers: board?.memberships || [],
      payoutLadder: board?.payout_ladder || [],
      cfgInput: cfg,
    });
    return res.status(200).json({ success: true, data: gate });
  }

  if (view === 'health') {
    const board = await loadLeagueBoard(sb, league, { sync: false, limit: 1000, includeIntegrity: false });
    const health = buildSeasonHealthMetrics({
      board,
      memberships: board?.memberships || [],
      eventRows: board?.event_rows || [],
      cfgInput: cfg,
    });
    return res.status(200).json({ success: true, data: health });
  }

  if (view === 'bubble_watch') {
    const board = await loadLeagueBoard(sb, league, { sync: false, limit: 500, includeIntegrity: false });
    const bw = buildBiggestMoversAndBubbleWatch(board?.standings || [], board?.summary?.cut_line_rank, { limit: 5 });
    return res.status(200).json({ success: true, data: bw });
  }

  if (view === 'career') {
    const venueId = leagueHomeVenue(league, staff);
    let excludedSet;
    try {
      excludedSet = normalizeExcludedIdsSet(await getExcludedPlayerIdsForVenue(sb, venueId));
    } catch {
      return sendError(res, 503, 'RG_CHECK_UNAVAILABLE', 'Self-Exclusion Check Unavailable');
    }
    const venueFilter = `venue_id.eq.${Number(venueId)},venues.cs.[${Number(venueId)}]`;
    const { data: leagues, error: lErr } = await sb
      .from('commander_leagues')
      .select('id, scoring_system')
      .or(venueFilter)
      .neq('status', 'cancelled')
      .limit(200);
    if (lErr) throw lErr;
    const ids = [...new Set((leagues || []).filter((l) => !parseLeagueConfig(l.scoring_system).practice).map((l) => l.id))];
    let standingRows = [];
    for (let i = 0; i < ids.length; i += 25) {
      const { rows } = await readAllPages(
        () => sb.from('commander_league_standings')
          .select('id, league_id, player_key, player_id, member_id, player_name, points, events_played, wins, cashes, final_tables, knockouts').neq('commander_unlisted', true)
          .in('league_id', ids.slice(i, i + 25)),
        { maxRows: 25000 }
      );
      standingRows = standingRows.concat(rows || []);
    }
    const safeRows = standingRows.filter((r) => {
      const pid = r.player_id || (String(r.player_key || '').startsWith('p:') ? String(r.player_key).slice(2) : null);
      const mid = r.member_id || (String(r.player_key || '').startsWith('m:') ? String(r.player_key).slice(2) : null);
      if (pid && excludedSet.has(String(pid))) return false;
      if (mid && excludedSet.has(String(mid))) return false;
      return true;
    });
    const hallOfFame = (await readHallOfFame(sb, [venueId])).filter((h) => {
      const ck = String(h?.champion_key || '');
      const rawId = ck.startsWith('p:') || ck.startsWith('m:') ? ck.slice(2) : ck;
      return !rawId || !excludedSet.has(rawId);
    });
    const leaderboard = buildAllTimeVenueLeaderboard({ standingRows: safeRows, hallOfFame, limit: 100 });
    return res.status(200).json({
      success: true,
      data: { venue_id: venueId, seasons_counted: ids.length, leaderboard },
    });
  }

  if (view === 'live_projected') {
    const board = await loadLeagueBoard(sb, league, { sync: false, limit: 1000, includeIntegrity: false });
    const venueId = leagueHomeVenue(league, staff);
    const { data: runningList, error: runErr } = await sb
      .from('commander_tournaments')
      .select('id, name, buyin_amount, status, settings, venue_id')
      .eq('venue_id', venueId)
      .in('status', ['running', 'paused', 'final_table'])
      .order('scheduled_start', { ascending: false })
      .limit(20);
    if (runErr) throw runErr;
    const activeTournament = (runningList || []).find(
      (t) => Array.isArray(t.settings?.league_ids) && t.settings.league_ids.map(String).includes(String(league.id))
    ) || null;
    if (!activeTournament) {
      return res.status(200).json({
        success: true,
        data: { active: false, active_tournament_id: null, tournament_name: null, projected_standings: [] },
      });
    }
    const { data: liveEntries, error: entErr } = await sb
      .from('commander_tournament_entries')
      .select('id, player_id, player_name, status, current_chips, bounties_collected, metadata')
      .eq('tournament_id', activeTournament.id)
      .limit(1000);
    if (entErr) throw entErr;
    const projected = computeLiveProjectedStandings({
      board,
      activeTournament,
      liveEntries: liveEntries || [],
    });
    return res.status(200).json({ success: true, data: projected });
  }

  return sendError(res, 400, 'VALIDATION_ERROR', 'Unknown View');
}

/** Every finished event of the league's rooms in its season, scored or not. */
async function seasonEvents(sb, league) {
  const venues = [...new Set([league.venue_id, ...(Array.isArray(league.venues) ? league.venues : [])].map(Number).filter(Number.isFinite))];
  let ts = [];
  for (const v of venues) {
    const { timeZone } = await fetchVenueBusinessContext(sb, v);
    const { since, until } = seasonWindowIso(league, timeZone);
    const { rows } = await readAllPages(() => {
      let q = sb.from('commander_tournaments')
        .select('id, name, scheduled_start, ended_at, buyin_amount, status, venue_id, settings')
        .eq('venue_id', v)
        .in('status', ['completed', 'scheduled', 'registration', 'running', 'paused', 'final_table']);
      if (since) q = q.gte('scheduled_start', since);
      if (until) q = q.lte('scheduled_start', until);
      return q;
    }, { maxRows: 5000 });
    ts = ts.concat(rows);
  }
  const [{ rows: ovs }, { rows: evRows }] = await Promise.all([
    readAllPages(() => sb.from('commander_league_event_overrides')
      .select('id, tournament_id, excluded, points_multiplier, label, notes')
      .eq('league_id', league.id), { maxRows: 5000 }),
    readAllPages(() => sb.from('commander_league_event_results')
      .select('id, tournament_id, points').neq('commander_unlisted', true)
      .eq('league_id', league.id), { maxRows: 100000 }),
  ]);
  const ovBy = new Map(ovs.map(o => [o.tournament_id, o]));
  const scored = new Map();
  for (const r of evRows) {
    const s = scored.get(r.tournament_id) || { players: 0, points: 0 };
    s.players += 1;
    s.points += Number(r.points) || 0;
    scored.set(r.tournament_id, s);
  }
  return ts
    .map(t => {
      const ov = ovBy.get(t.id) || null;
      const sc = scored.get(t.id) || null;
      const linked = Array.isArray(t.settings?.league_ids) && t.settings.league_ids.map(String).includes(String(league.id));
      return {
        tournament_id: t.id,
        name: t.name,
        scheduled_start: t.scheduled_start,
        status: t.status,
        buyin: Number(t.buyin_amount) || 0,
        linked,
        excluded: Boolean(ov?.excluded),
        multiplier: Number(ov?.points_multiplier) || 1,
        label: ov?.label || '',
        scored: Boolean(sc),
        players: sc?.players || 0,
        points_awarded: sc?.points || 0,
      };
    })
    .sort((a, b) => String(b.scheduled_start || '').localeCompare(String(a.scheduled_start || '')));
}

// ─────────────────────────────────────────────────────────── actions ──

async function handleAction(req, res, league, staff) {
  const body = req.body || {};
  const action = String(body.action || '');
  if (
    ['archive_season', 'close_season'].includes(action)
    && isClubJaqkProtectedDemoMutation(req, staff, leagueHomeVenue(league, staff))
  ) {
    return res.status(403).json({
      success: false,
      code: 'DEMO_PROTECTED',
      demo_protected: true,
      error: {
        code: 'DEMO_PROTECTED',
        message: 'Closing Or Archiving The Sample League Season Is Disabled In Shared 24/7 Demo Mode.',
      },
    });
  }
  const handlers = {
    adjust: actAdjust,
    void_adjustment: actVoidAdjustment,
    import_standings: actImport,
    merge_players: actMerge,
    event_override: actEventOverride,
    enroll: actEnroll,
    unenroll: actUnenroll,
    set_team: actSetTeam,
    lock_rules: actLock,
    unlock_rules: actLock,
    preview_rules: actPreview,
    link_schedule: actLinkSchedule,
    seed_championship: actSeedChampionship,
    archive_season: actArchive,
    close_season: actArchive,
    collect_dues: actCollectDues,
    pay_place: actPayPlace,
    undo_merge: actUndoMerge,
    finalize_standings: actFinalize,
    reopen_standings: actReopen,
    resolve_dispute: actResolveDispute,
    cancel_week: actCancelWeek,
    restore_week: actRestoreWeek,
    move_player: actMovePlayer,
    championship_no_show: actNoShow,
    start_next_season: actNextSeason,
    collect_dues_bulk: actCollectDuesBulk,
    recap_shared: actRecapShared,
    generate_schedule: actGenerateSchedule,
    log_offline_event: actLogOfflineEvent,
    publish_social_recap: actPublishSocialRecap,
    send_reminders: actSendReminders,
    launch_toc_finale: actLaunchTocFinale,
    rollover_season: actRolloverSeason,
    import_csv: actImportCsv,
    merge_duplicate_alias: actMergeDuplicateAlias,
    review_roster_request: actReviewRosterRequest,
    send_segmented_broadcast: actSendSegmentedBroadcast,
    push_circuit_rules: actPushCircuitRules,
    award_early_bird: actAwardEarlyBird,
    pay_dues_comp: actPayDuesComp,
    sync_cash_session: actSyncCashSession,
  };
  const fn = handlers[action];
  if (!fn) return sendError(res, 400, 'VALIDATION_ERROR', 'Unknown League Action');
  const ROSTER_MUTATION_ACTIONS = ['enroll', 'unenroll', 'set_team', 'review_roster_request'];
  if (
    ROSTER_MUTATION_ACTIONS.includes(action)
    && ['completed', 'closed', 'cancelled'].includes(String(league.status || '').toLowerCase())
  ) {
    return sendError(res, 409, 'SEASON_FINALIZED', 'Cannot Mutate League Rosters On A Finalized Or Closed Season');
  }
  if (STANDINGS_CHANGING_ACTIONS.includes(action) && await standingsArePublished(league)) {
    return sendError(res, 409, 'STANDINGS_FINALIZED', 'The Final Standings Are Published For Review. Reopen Them First To Change Points Or Players');
  }
  try {
    return await fn(req, res, league, staff, body, action);
  } finally {
    // The public board reads a stored copy. Every action can change what it
    // shows (rules, visibility, status, players), so none has to remember to.
    invalidateLeagueBoardCache(league.id);
    await invalidateDbBoardSnapshot(getSupabase(), league.id);
  }
}

/**
 * Actions that move points, players or events on the board. Once the final
 * standings are published for review they are refused until a manager
 * reopens them (with a reason), so what players reviewed is what is paid.
 */
export const STANDINGS_CHANGING_ACTIONS = Object.freeze([
  'adjust', 'void_adjustment', 'import_standings', 'merge_players', 'undo_merge',
  'event_override', 'enroll', 'unenroll', 'set_team', 'review_roster_request',
  'cancel_week', 'restore_week', 'move_player',
  'log_offline_event', 'import_csv', 'merge_duplicate_alias', 'award_early_bird', 'sync_cash_session',
]);

async function standingsArePublished(league) {
  const { data, error } = await getSupabase().from('commander_league_audit_log')
    .select('id, action, payload, created_at')
    .eq('league_id', league.id)
    .in('action', ['standings_finalized', 'standings_reopened'])
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) throw error;
  return finalizationState(data || []).finalized;
}

async function rebuildAndReply(res, league, payload = {}) {
  const sb = getSupabase();
  await rebuildLeagueStandings(sb, league);
  invalidateLeagueBoardCache(league.id);
  await invalidateDbBoardSnapshot(sb, league.id);
  broadcastLeagueUpdate(sb, league.id, 'standings_updated').catch(() => {});
  return res.status(200).json({ success: true, data: payload });
}

function playerFromBody(body) {
  const key = typeof body.player_key === 'string' && KEY_RE.test(body.player_key) ? body.player_key : null;
  const name = cleanText(body.player_name, 120);
  const resolved = key || nameKey(name);
  if (!resolved) return null;
  const pid = typeof body.player_id === 'string' && UUID_RE.test(body.player_id) ? body.player_id : null;
  const mid = typeof body.member_id === 'string' && UUID_RE.test(body.member_id) ? body.member_id : null;
  return {
    player_key: resolved.startsWith('p:') || resolved.startsWith('m:') || resolved.startsWith('n:') ? resolved : nameKey(name),
    player_id: pid || (resolved.startsWith('p:') ? resolved.slice(2) : null),
    member_id: mid || (resolved.startsWith('m:') ? resolved.slice(2) : null),
    player_name: name || null,
  };
}

async function actAdjust(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_SUPERVISOR_ROLES, 'Adjusting League Points')) return;
  const p = playerFromBody(body);
  if (!p) return sendError(res, 400, 'VALIDATION_ERROR', 'Player Required');
  const points = intOr(body.points_delta, NaN, -100000, 100000);
  if (!Number.isFinite(points) || points === 0) return sendError(res, 400, 'VALIDATION_ERROR', 'Enter A Non-Zero Point Adjustment');
  const reason = cleanText(body.reason, 300);
  if (reason.length < 3) return sendError(res, 400, 'VALIDATION_ERROR', 'A Reason Is Required For Every Adjustment');
  const kind = ['bonus', 'penalty', 'correction'].includes(body.adjustment_type) ? body.adjustment_type : (points > 0 ? 'bonus' : 'penalty');
  const row = {
    league_id: league.id,
    venue_id: leagueHomeVenue(league, staff),
    ...p,
    adjustment_type: kind,
    points_delta: points,
    reason,
    staff_id: staffUuid(staff),
    staff_name: staffName(staff),
  };
  const { data, error } = await getSupabase().from('commander_league_adjustments').insert(row).select('id').maybeSingle();
  if (error) throw error;
  await writeLeagueAudit(getSupabase(), league, staff, 'adjustment',
    `${points > 0 ? '+' : ''}${points} pts to ${p.player_name || p.player_key}: ${reason}`,
    { adjustment_id: data?.id || null, player_key: p.player_key, before: null, after: { points_delta: points, type: kind } });
  return rebuildAndReply(res, league, { adjustment_id: data?.id || null });
}

async function actVoidAdjustment(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_MANAGER_ROLES, 'Voiding An Adjustment')) return;
  const id = String(body.adjustment_id || '');
  if (!UUID_RE.test(id)) return sendError(res, 400, 'VALIDATION_ERROR', 'Adjustment Required');
  const reason = cleanText(body.reason, 300);
  if (reason.length < 3) return sendError(res, 400, 'VALIDATION_ERROR', 'A Reason Is Required To Void');
  const sb = getSupabase();
  const { data: orig, error } = await sb.from('commander_league_adjustments').select('*').eq('id', id).eq('league_id', league.id).maybeSingle();
  if (error) throw error;
  if (!orig) return sendError(res, 404, 'NOT_FOUND', 'Adjustment Not Found');
  if (orig.adjustment_type === 'void') return sendError(res, 409, 'ALREADY_VOID', 'A Void Cannot Be Voided');
  const tag = `[VOID ${id}]`;
  const { data: prior, error: priorErr } = await sb.from('commander_league_adjustments').select('id').eq('league_id', league.id).like('reason', `${tag}%`).limit(1);
  if (priorErr) throw priorErr;
  if (prior && prior.length) return sendError(res, 409, 'ALREADY_VOID', 'This Adjustment Was Already Voided');
  // Never deleted: an equal and opposite row cancels it, and both stay on record.
  const { error: insErr } = await sb.from('commander_league_adjustments').insert({
    league_id: league.id,
    venue_id: orig.venue_id,
    player_key: orig.player_key,
    player_id: orig.player_id,
    member_id: orig.member_id,
    player_name: orig.player_name,
    adjustment_type: 'void',
    points_delta: -Number(orig.points_delta || 0),
    events_delta: -Number(orig.events_delta || 0),
    wins_delta: -Number(orig.wins_delta || 0),
    cashes_delta: -Number(orig.cashes_delta || 0),
    earnings_delta: -Number(orig.earnings_delta || 0),
    knockouts_delta: -Number(orig.knockouts_delta || 0),
    reason: `${tag} ${reason}`.slice(0, 400),
    staff_id: staffUuid(staff),
    staff_name: staffName(staff),
  });
  if (insErr) throw insErr;
  await writeLeagueAudit(sb, league, staff, 'adjustment_void', `Voided ${orig.adjustment_type} of ${orig.points_delta} pts for ${orig.player_name || orig.player_key}: ${reason}`, { adjustment_id: id, before: orig, after: null });
  return rebuildAndReply(res, league, { voided: id });
}

/** Mid-season switch: starting totals per player, recorded as 'import' adjustments. */
async function actImport(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_MANAGER_ROLES, 'Importing Starting Standings')) return;
  const sb = getSupabase();
  const homeVenue = leagueHomeVenue(league, staff);
  const crossSourceVenueId = body.source_venue_id !== undefined && body.source_venue_id !== null && body.source_venue_id !== ''
    ? Number(body.source_venue_id)
    : null;
  if (crossSourceVenueId !== null) {
    const shared = await verifySharedVenueOperator(sb, homeVenue, crossSourceVenueId);
    if (!shared.ok) return sendError(res, shared.error.status, shared.error.code, shared.error.message);
  }
  if (body.source_league_id && UUID_RE.test(String(body.source_league_id))) {
    const { data: srcLg, error: srcErr } = await sb
      .from('commander_leagues')
      .select('id, venue_id, venues')
      .eq('id', String(body.source_league_id))
      .maybeSingle();
    if (srcErr) throw srcErr;
    if (!srcLg) return sendError(res, 404, 'NOT_FOUND', 'Source League Not Found');
    const srcVenue = srcLg.venue_id ?? (Array.isArray(srcLg.venues) ? Number(srcLg.venues[0]) : null);
    const shared = await verifySharedVenueOperator(sb, homeVenue, srcVenue);
    if (!shared.ok) return sendError(res, shared.error.status, shared.error.code, shared.error.message);
  }
  const rows = Array.isArray(body.rows) ? body.rows.slice(0, MAX_IMPORT_ROWS + 1) : [];
  if (!rows.length) return sendError(res, 400, 'VALIDATION_ERROR', 'No Rows To Import');
  if (rows.length > MAX_IMPORT_ROWS) return sendError(res, 400, 'VALIDATION_ERROR', `Import At Most ${MAX_IMPORT_ROWS} Players At Once`);
  for (const r of rows) {
    if (r?.venue_id !== undefined && r?.venue_id !== null && Number(r.venue_id) !== Number(homeVenue)) {
      const shared = await verifySharedVenueOperator(sb, homeVenue, r.venue_id);
      if (!shared.ok) return sendError(res, shared.error.status, shared.error.code, shared.error.message);
    }
  }
  const cfg = parseLeagueConfig(league.scoring_system);
  const { rows: existingImports } = await readAllPages(() => sb.from('commander_league_adjustments')
    .select('id, player_key, points_delta, events_delta, wins_delta, cashes_delta, earnings_delta, knockouts_delta, adjustment_type, reason, venue_id, player_id, member_id, player_name')
    .eq('league_id', league.id).in('adjustment_type', ['import', 'void']), { maxRows: 20000 });
  const voided = new Set(existingImports.filter(r => r.adjustment_type === 'void').map(r => (String(r.reason).match(/^\[VOID ([0-9a-f-]{36})\]/i) || [])[1]).filter(Boolean));
  const live = existingImports.filter(r => r.adjustment_type === 'import' && !voided.has(r.id));
  if (live.length && !body.replace) {
    return sendError(res, 409, 'IMPORT_EXISTS', `${live.length} Imported Players Already Exist. Choose Replace To Void And Re-Import`);
  }
  const clean = [];
  const errors = [];
  rows.forEach((r, i) => {
    const name = cleanText(r?.player_name ?? r?.name, 120);
    if (!name) { errors.push(`Row ${i + 1}: Name Missing`); return; }
    const points = intOr(r?.points, NaN, -1000000, 1000000);
    if (!Number.isFinite(points)) { errors.push(`Row ${i + 1}: Points Missing`); return; }
    const key = typeof r?.player_key === 'string' && KEY_RE.test(r.player_key) ? r.player_key : nameKey(name);
    clean.push({
      league_id: league.id,
      venue_id: leagueHomeVenue(league, staff),
      player_key: resolvePlayerAlias(key, cfg.player_aliases),
      player_id: key.startsWith('p:') ? key.slice(2) : null,
      member_id: key.startsWith('m:') ? key.slice(2) : null,
      player_name: name,
      adjustment_type: 'import',
      points_delta: points,
      events_delta: intOr(r?.events_played ?? r?.events, 0, 0, 1000),
      wins_delta: intOr(r?.wins, 0, 0, 1000),
      cashes_delta: intOr(r?.cashes, 0, 0, 1000),
      earnings_delta: moneyOr(r?.earnings, 0),
      knockouts_delta: intOr(r?.knockouts, 0, 0, 10000),
      reason: cleanText(body.source_label, 120) ? `Imported starting standings (${cleanText(body.source_label, 120)})` : 'Imported starting standings',
      staff_id: staffUuid(staff),
      staff_name: staffName(staff),
    });
  });
  if (errors.length) return sendError(res, 400, 'VALIDATION_ERROR', errors.slice(0, 5).join('; '), { errors });
  if (live.length) {
    const voids = live.map(o => ({
      league_id: league.id, venue_id: o.venue_id, player_key: o.player_key, player_id: o.player_id, member_id: o.member_id, player_name: o.player_name,
      adjustment_type: 'void',
      points_delta: -Number(o.points_delta || 0), events_delta: -Number(o.events_delta || 0), wins_delta: -Number(o.wins_delta || 0),
      cashes_delta: -Number(o.cashes_delta || 0), earnings_delta: -Number(o.earnings_delta || 0), knockouts_delta: -Number(o.knockouts_delta || 0),
      reason: `[VOID ${o.id}] Replaced by a new import`, staff_id: staffUuid(staff), staff_name: staffName(staff),
    }));
    for (let i = 0; i < voids.length; i += 500) {
      const { error } = await sb.from('commander_league_adjustments').insert(voids.slice(i, i + 500));
      if (error) throw error;
    }
  }
  for (let i = 0; i < clean.length; i += 500) {
    const { error } = await sb.from('commander_league_adjustments').insert(clean.slice(i, i + 500));
    if (error) throw error;
  }
  await writeLeagueAudit(sb, league, staff, 'import_standings', `Imported starting standings for ${clean.length} players${live.length ? ` (replaced ${live.length})` : ''}`, { count: clean.length, replaced: live.length, total_points: clean.reduce((s, r) => s + r.points_delta, 0) });
  return rebuildAndReply(res, league, { imported: clean.length, replaced: live.length });
}

/** Combine duplicate records (walk-in, member card, app account) onto one player. */
async function actMerge(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_SUPERVISOR_ROLES, 'Merging Players')) return;
  const to = String(body.to_key || '');
  const fromKeys = (Array.isArray(body.from_keys) ? body.from_keys : []).map(String).filter(k => KEY_RE.test(k) && k !== to);
  if (!KEY_RE.test(to) || !fromKeys.length) return sendError(res, 400, 'VALIDATION_ERROR', 'Choose The Player To Keep And At Least One Duplicate');
  const sb = getSupabase();
  const cfg = parseLeagueConfig(league.scoring_system);
  const aliases = { ...cfg.player_aliases };
  for (const f of fromKeys) aliases[f] = to;
  // Re-point anything already aliased to a merged key.
  for (const [k, v] of Object.entries(aliases)) if (fromKeys.includes(v)) aliases[k] = to;
  if (resolvePlayerAlias(to, aliases) !== to) return sendError(res, 400, 'VALIDATION_ERROR', 'That Merge Would Create A Loop');

  // Event rows: move to the kept key; where both played the same event, the
  // re-score below keeps one row (the engine collapses the event again).
  const { rows: evRows } = await readAllPages(() => sb.from('commander_league_event_results')
    .select('id, tournament_id, player_key').eq('league_id', league.id).in('player_key', [to, ...fromKeys]), { maxRows: 20000 });
  const keptEvents = new Set(evRows.filter(r => r.player_key === to).map(r => r.tournament_id));
  const touchedEvents = new Set(evRows.filter(r => r.player_key !== to).map(r => r.tournament_id));
  for (const r of evRows.filter(r => r.player_key !== to)) {
    if (keptEvents.has(r.tournament_id)) {
      const { error } = await sb.from('commander_league_event_results').delete().eq('id', r.id);
      if (error) throw error;
    } else {
      const { error } = await sb.from('commander_league_event_results').update({ player_key: to }).eq('id', r.id);
      if (error) throw error;
      keptEvents.add(r.tournament_id);
    }
  }
  const { rows: movedAdj } = await readAllPages(() => sb.from('commander_league_adjustments')
    .select('id, player_key').eq('league_id', league.id).in('player_key', fromKeys), { maxRows: 5000 });
  const { error: adjErr } = await sb.from('commander_league_adjustments').update({ player_key: to }).eq('league_id', league.id).in('player_key', fromKeys);
  if (adjErr) throw adjErr;
  const { rows: mems } = await readAllPages(() => sb.from('commander_league_memberships')
    .select('id, player_key, dues_paid, dues_amount, team_name').eq('league_id', league.id).in('player_key', [to, ...fromKeys]), { maxRows: 1000 });
  // The first duplicate becomes the kept roster row when the kept player has
  // none; every further duplicate is folded into it (never left enrolled
  // under its old key).
  let keptMember = mems.find(m => m.player_key === to) || null;
  const memberChanges = mems.filter(m => m.player_key !== to).map(m => ({ id: m.id, player_key: m.player_key }));
  for (const m of mems.filter(m => m.player_key !== to)) {
    if (keptMember) {
      // Keep paid dues and team from the duplicate when the kept record lacks them.
      const patch = {};
      if (m.dues_paid && !keptMember.dues_paid) Object.assign(patch, { dues_paid: true, dues_amount: m.dues_amount });
      if (m.team_name && !keptMember.team_name) patch.team_name = m.team_name;
      if (Object.keys(patch).length) {
        const { error } = await sb.from('commander_league_memberships').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', keptMember.id);
        if (error) throw error;
      }
      const { error } = await sb.from('commander_league_memberships').update({ enrolled: false, updated_at: new Date().toISOString() }).eq('id', m.id);
      if (error) throw error;
    } else {
      const { error } = await sb.from('commander_league_memberships').update({ player_key: to, updated_at: new Date().toISOString() }).eq('id', m.id);
      if (error) throw error;
      keptMember = { ...m, player_key: to };
    }
  }
  const { error: stErr } = await sb.from('commander_league_standings').delete().eq('league_id', league.id).in('player_key', fromKeys);
  if (stErr) throw stErr;
  const nextSystem = { ...(typeof league.scoring_system === 'object' && league.scoring_system ? league.scoring_system : sanitizeScoringSystemInput(league.scoring_system)), player_aliases: aliases };
  const { error: lgErr } = await sb.from('commander_leagues').update({ scoring_system: sanitizeScoringSystemInput(nextSystem) }).eq('id', league.id);
  if (lgErr) throw lgErr;
  const merged = { ...league, scoring_system: sanitizeScoringSystemInput(nextSystem) };
  // Re-score the events the duplicates played so finishing order collapses correctly.
  for (const tid of touchedEvents) {
    await applyTournamentToLeagues(sb, tid, { onlyLeague: merged, rebuild: false });
  }
  await writeLeagueAudit(sb, league, staff, 'merge_players', `Merged ${fromKeys.length} duplicate record${fromKeys.length === 1 ? '' : 's'} into ${cleanText(body.to_name, 120) || to}`, { to_key: to, from_keys: fromKeys, events_rescored: touchedEvents.size, moved_adjustments: movedAdj, member_changes: memberChanges, touched_events: [...touchedEvents] });
  return rebuildAndReply(res, merged, { merged: fromKeys.length, events_rescored: touchedEvents.size });
}

async function actEventOverride(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_SUPERVISOR_ROLES, 'Changing A Scored Event')) return;
  const tid = String(body.tournament_id || '');
  if (!UUID_RE.test(tid)) return sendError(res, 400, 'VALIDATION_ERROR', 'Event Required');
  const sb = getSupabase();
  const { data: t, error: tErr } = await sb.from('commander_tournaments').select('id, venue_id, name').eq('id', tid).maybeSingle();
  if (tErr) throw tErr;
  const venues = [league.venue_id, ...(Array.isArray(league.venues) ? league.venues : [])].map(String);
  if (!t || !venues.includes(String(t.venue_id))) return sendError(res, 404, 'NOT_FOUND', 'Event Not Found In This League');
  const cfg = parseLeagueConfig(league.scoring_system);
  if (cfg.rules_locked) {
    const approver = await approveLockedChange(res, league, staff, body.manager_pin);
    if (!approver) return;
  }
  const mult = Number(body.multiplier ?? 1);
  if (!EVENT_MULTIPLIERS.includes(mult)) return sendError(res, 400, 'VALIDATION_ERROR', `Multiplier Must Be One Of ${EVENT_MULTIPLIERS.join(', ')}`);
  const { data: before, error: bErr } = await sb.from('commander_league_event_overrides').select('excluded, points_multiplier, label').eq('league_id', league.id).eq('tournament_id', tid).maybeSingle();
  if (bErr) throw bErr;
  const after = { excluded: Boolean(body.excluded), points_multiplier: mult, label: cleanText(body.label, 40) || null, notes: cleanText(body.notes, 300) || null };
  const { error } = await sb.from('commander_league_event_overrides').upsert({
    league_id: league.id, tournament_id: tid, venue_id: Number(t.venue_id), ...after,
    updated_by: staffUuid(staff), updated_at: new Date().toISOString(),
  }, { onConflict: 'league_id,tournament_id' });
  if (error) throw error;
  await applyTournamentToLeagues(sb, tid, { onlyLeague: league, rebuild: false });
  await writeLeagueAudit(sb, league, staff, after.excluded ? 'event_excluded' : 'event_override',
    `${t.name}: ${after.excluded ? 'excluded from scoring' : `counts at ${mult}x${after.label ? ` (${after.label})` : ''}`}`,
    { tournament_id: tid, before, after });
  return rebuildAndReply(res, league, { tournament_id: tid, ...after });
}

async function memberFromCode(staff, code) {
  const c = String(code || '').trim().slice(0, 120);
  if (!c) return null;
  const venueId = Number(staff.venue_id);
  const sb = getSupabase();
  for (const col of ['qr_code', 'member_number']) {
    const { data, error } = await sb.from('commander_members')
      .select('id, user_id, first_name, last_name').neq('commander_unlisted', true).eq('venue_id', venueId).eq(col, c).limit(1);
    if (error) throw error;
    if (data && data[0]) return data[0];
  }
  return null;
}

async function actEnroll(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_SUPERVISOR_ROLES, 'Enrolling Players')) return;
  if (body.member_code) {
    // Scan a member card (QR) or type the member number at the desk.
    const m = await memberFromCode(staff, body.member_code);
    if (!m) return sendError(res, 404, 'MEMBER_NOT_FOUND', 'No Member With That Card Or Number At This Room');
    body = { ...body, player_key: m.user_id ? `p:${m.user_id}` : `m:${m.id}`, player_id: m.user_id || undefined, member_id: m.id, player_name: [m.first_name, m.last_name].filter(Boolean).join(' ') };
  }
  const p = playerFromBody(body);
  if (!p) return sendError(res, 400, 'VALIDATION_ERROR', 'Player Required');
  const cfg = parseLeagueConfig(league.scoring_system);
  const team = cleanText(body.team_name, 60) || null;
  if (team && cfg.teams_enabled) {
    const full = await teamIsFull(league, team, p.player_key, cfg.team_max_size);
    if (full) return sendError(res, 409, 'TEAM_FULL', `${team} Already Has ${cfg.team_max_size} Players`);
  }
  const { error } = await getSupabase().from('commander_league_memberships').upsert({
    league_id: league.id, venue_id: leagueHomeVenue(league, staff),
    ...p, enrolled: true, ...(team ? { team_name: team } : {}), updated_at: new Date().toISOString(),
  }, { onConflict: 'league_id,player_key' });
  if (error) throw error;
  await writeLeagueAudit(getSupabase(), league, staff, 'enroll', `Enrolled ${p.player_name || p.player_key}${team ? ` on ${team}` : ''}`, { player_key: p.player_key, team });
  // Opt-in leagues re-score so this player's earlier finishes this season count.
  if (cfg.enrollment_mode !== 'auto') {
    const { syncLeagueWithFinishedEvents } = await import('../../../../src/lib/commander/leagueStandings');
    await syncLeagueWithFinishedEvents(getSupabase(), league, { forceRecompute: true });
    return res.status(200).json({ success: true, data: { enrolled: p.player_key } });
  }
  return rebuildAndReply(res, league, { enrolled: p.player_key });
}

async function teamIsFull(league, team, exceptKey, max) {
  const { data, error } = await getSupabase().from('commander_league_memberships')
    .select('player_key').eq('league_id', league.id).eq('team_name', team).eq('enrolled', true).limit(50);
  if (error) throw error;
  return (data || []).filter(r => r.player_key !== exceptKey).length >= max;
}

async function actUnenroll(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_SUPERVISOR_ROLES, 'Removing Players')) return;
  const key = String(body.player_key || '');
  if (!KEY_RE.test(key)) return sendError(res, 400, 'VALIDATION_ERROR', 'Player Required');
  const { error } = await getSupabase().from('commander_league_memberships').update({ enrolled: false, updated_at: new Date().toISOString() }).eq('league_id', league.id).eq('player_key', key);
  if (error) throw error;
  await writeLeagueAudit(getSupabase(), league, staff, 'unenroll', `Removed ${cleanText(body.player_name, 120) || key} from the roster`, { player_key: key });
  const cfg = parseLeagueConfig(league.scoring_system);
  if (cfg.enrollment_mode !== 'auto') {
    const { syncLeagueWithFinishedEvents } = await import('../../../../src/lib/commander/leagueStandings');
    await syncLeagueWithFinishedEvents(getSupabase(), league, { forceRecompute: true });
  }
  return res.status(200).json({ success: true, data: { removed: key } });
}

async function actSetTeam(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_SUPERVISOR_ROLES, 'Assigning Teams')) return;
  const p = playerFromBody(body);
  if (!p) return sendError(res, 400, 'VALIDATION_ERROR', 'Player Required');
  const cfg = parseLeagueConfig(league.scoring_system);
  const team = cleanText(body.team_name, 60) || null;
  if (team && await teamIsFull(league, team, p.player_key, cfg.team_max_size)) {
    return sendError(res, 409, 'TEAM_FULL', `${team} Already Has ${cfg.team_max_size} Players`);
  }
  const { error } = await getSupabase().from('commander_league_memberships').upsert({
    league_id: league.id, venue_id: leagueHomeVenue(league, staff),
    ...p, team_name: team, enrolled: true, updated_at: new Date().toISOString(),
  }, { onConflict: 'league_id,player_key' });
  if (error) throw error;
  await writeLeagueAudit(getSupabase(), league, staff, 'set_team', `${p.player_name || p.player_key} ${team ? `joined ${team}` : 'left their team'}`, { player_key: p.player_key, team });
  return rebuildAndReply(res, league, { team });
}

async function actLock(req, res, league, staff, body, action) {
  const lock = action === 'lock_rules';
  if (!lock) {
    const approver = await approveLockedChange(res, league, staff, body.manager_pin);
    if (!approver) return;
  } else if (!requireRole(res, staff, LEAGUE_SUPERVISOR_ROLES, 'Locking League Rules')) {
    return;
  }
  const base = typeof league.scoring_system === 'object' && league.scoring_system ? league.scoring_system : sanitizeScoringSystemInput(league.scoring_system);
  const next = sanitizeScoringSystemInput({ ...(typeof base === 'object' ? base : {}), rules_locked: lock });
  const { error } = await getSupabase().from('commander_leagues').update({ scoring_system: next }).eq('id', league.id);
  if (error) throw error;
  await writeLeagueAudit(getSupabase(), league, staff, lock ? 'rules_locked' : 'rules_unlocked', lock ? 'Scoring rules locked (manager PIN now required to change them)' : 'Scoring rules unlocked');
  return res.status(200).json({ success: true, data: { rules_locked: lock } });
}

/**
 * Impact preview: re-score every scored event under proposed rules, in
 * memory, and say who moves. Nothing is written.
 */
async function actPreview(req, res, league, staff, body) {
  // The preview scores exactly what saving would score: the proposed rules
  // with this league's merges and moves, its roster (opt-in and paid
  // leagues score members only) and every season event, not only the ones
  // already scored.
  const proposed = rulesWithSeasonState(body.scoring_system, league.scoring_system);
  const sb = getSupabase();
  const current = await readLeagueScoringInputs(sb, league);
  const currentRanked = sortStandingsByTiebreakers(standingsFromResults(current.rows, current.cfg, { adjustments: current.adjustments }), current.cfg.tiebreakers);
  const season = await seasonTournamentIds(sb, league);
  const tIds = [...new Set([...current.rows.map(r => r.tournament_id), ...season.ids])];
  const nextCfg = parseLeagueConfig(proposed);
  const nextLeague = { ...league, scoring_system: proposed };
  const nextMembers = await readMemberKeys(sb, nextLeague, nextCfg);
  const newRows = [];
  const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, leagueHomeVenue(league, staff));
  for (const tid of tIds) {
    const { data: t, error } = await sb.from('commander_tournaments')
      .select('id, venue_id, status, scheduled_start, actual_start, ended_at, buyin_amount, tournament_type, variant, name, settings')
      .eq('id', tid).maybeSingle();
    if (error) throw error;
    if (!t) continue;
    const { rows: entries } = await readAllPages(() => sb.from('commander_tournament_entries')
      .select('id, player_id, player_name, metadata, status, finish_position, payout_amount, bounties_collected, registered_at, created_at, is_reentry')
      .eq('tournament_id', tid), { maxRows: 50000 });
    const { data: ov, error: ovErr } = await sb.from('commander_league_event_overrides').select('excluded, points_multiplier').eq('league_id', league.id).eq('tournament_id', tid).maybeSingle();
    if (ovErr) throw ovErr;
    const dateKey = businessDateKey(new Date(t.scheduled_start || t.actual_start || t.ended_at || Date.now()), timeZone, rolloverHour);
    const scored = scoreEventForLeague({ league: nextLeague, cfg: nextCfg, tournament: t, entries, memberKeys: nextMembers, override: ov, dateKey });
    if (scored) newRows.push(...scored);
  }
  const nextRanked = sortStandingsByTiebreakers(standingsFromResults(newRows, nextCfg, { adjustments: current.adjustments }), nextCfg.tiebreakers);
  const before = new Map(currentRanked.map((s, i) => [s.player_key, { rank: i + 1, points: s.points }]));
  const changes = nextRanked.map((s, i) => {
    const b = before.get(s.player_key) || { rank: null, points: 0 };
    return { player_key: s.player_key, player_name: s.player_name, rank_before: b.rank, rank_after: i + 1, points_before: b.points, points_after: s.points };
  }).filter(c => c.rank_before !== c.rank_after || c.points_before !== c.points_after);
  return res.status(200).json({
    success: true,
    data: {
      events_rescored: tIds.length,
      events_scored_after: new Set(newRows.map(r => r.tournament_id)).size,
      players_changed: changes.length,
      leader_before: currentRanked[0]?.player_name || null,
      leader_after: nextRanked[0]?.player_name || null,
      changes: changes.sort((a, b) => Math.abs((b.rank_before || 0) - b.rank_after) - Math.abs((a.rank_before || 0) - a.rank_after)).slice(0, 50),
      rules_locked: parseLeagueConfig(league.scoring_system).rules_locked,
    },
  });
}

/** Tag the tournaments a season schedule created so they count for this league. */
async function actLinkSchedule(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_SUPERVISOR_ROLES, 'Scheduling League Events')) return;
  const ids = (Array.isArray(body.tournament_ids) ? body.tournament_ids : []).map(String).filter(id => UUID_RE.test(id)).slice(0, 60);
  if (!ids.length) return sendError(res, 400, 'VALIDATION_ERROR', 'No Events To Link');
  const sb = getSupabase();
  const { data: ts, error } = await sb.from('commander_tournaments').select('id, venue_id, name, settings, scheduled_start').in('id', ids);
  if (error) throw error;
  const venues = [league.venue_id, ...(Array.isArray(league.venues) ? league.venues : [])].map(String);
  let linked = 0;
  for (const t of ts || []) {
    if (!venues.includes(String(t.venue_id))) continue;
    const settings = t.settings && typeof t.settings === 'object' && !Array.isArray(t.settings) ? t.settings : {};
    const list = Array.isArray(settings.league_ids) ? settings.league_ids.map(String) : [];
    if (list.includes(String(league.id))) { linked += 1; continue; }
    const { error: uErr } = await sb.from('commander_tournaments').update({ settings: { ...settings, league_ids: [...list, String(league.id)] } }).eq('id', t.id);
    if (uErr) throw uErr;
    linked += 1;
  }
  const first = (ts || []).map(t => t.scheduled_start).filter(Boolean).sort()[0] || null;
  await writeLeagueAudit(sb, league, staff, 'schedule_generated', `Season schedule: ${linked} events created and linked${first ? ` from ${String(first).slice(0, 10)}` : ''}`, { tournament_ids: ids, schedule_group_id: cleanText(body.schedule_group_id, 64) || null });
  return res.status(200).json({ success: true, data: { linked } });
}

const SEATING_REFUSALS = {
  tournament_not_found: [404, 'NOT_FOUND', 'Championship Event Not Found'],
  event_over: [409, 'EVENT_OVER', 'The Final Is Already Over'],
  event_started: [409, 'EVENT_STARTED', 'Seat Qualifiers Before The Final Starts'],
  already_seeded: [409, 'ALREADY_SEEDED', 'Qualifiers Are Already Seated In This Event'],
  not_active: [404, 'NOT_FOUND', 'That Seat Is Not Active'],
};

/**
 * The only way this file puts a player into the Championship Final. One
 * database transaction (commander_seat_league_qualifiers): a qualifier who
 * already holds a live entry keeps it, everyone is seated or nobody is, and
 * releaseEntryId frees a no-show's seat in the same step that fills it.
 * Returns the seated entries in row order, or null once a refusal is sent.
 */
export async function seatLeagueQualifiers(sb, res, { tournamentId, leagueId, rows, releaseEntryId = null }) {
  const { data, error } = await sb.rpc('commander_seat_league_qualifiers', {
    p_tournament_id: tournamentId, p_league_id: leagueId, p_rows: rows, p_release_entry_id: releaseEntryId,
  });
  if (error) {
    if (uniqueViolationKind(error) === 'seat') {
      sendError(res, 409, 'SEAT_OCCUPIED', 'A Seat The Draw Needs Is Already Taken By Another Player. Nobody Was Seated. Clear The Table Draw And Try Again');
      return null;
    }
    throw error;
  }
  const refusal = SEATING_REFUSALS[data?.status];
  if (refusal) {
    sendError(res, ...refusal);
    return null;
  }
  if (data?.status !== 'ok' || !Array.isArray(data.entries) || data.entries.length !== rows.length) {
    throw new Error(`commander_seat_league_qualifiers answered ${data?.status || 'nothing'}`);
  }
  return data.entries;
}

/**
 * Seat the qualifiers in the Championship Final the director created:
 * one entry each with their earned stack, seated by rank-based snake
 * seeding (#1, #2, #3 on different tables) or a random draw.
 */
async function actSeedChampionship(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_MANAGER_ROLES.concat(['td']), 'Launching The Championship Final')) return;
  const tid = String(body.tournament_id || '');
  if (!UUID_RE.test(tid)) return sendError(res, 400, 'VALIDATION_ERROR', 'Championship Event Required');
  const sb = getSupabase();
  const { data: t, error } = await sb.from('commander_tournaments').select('id, venue_id, name, status, starting_chips, settings').eq('id', tid).maybeSingle();
  if (error) throw error;
  if (!t || String(t.venue_id) !== String(staff.venue_id ?? league.venue_id)) return sendError(res, 404, 'NOT_FOUND', 'Championship Event Not Found');
  if (['running', 'completed', 'cancelled'].includes(String(t.status))) return sendError(res, 409, 'EVENT_STARTED', 'Seat Qualifiers Before The Final Starts');
  const cfg = parseLeagueConfig(league.scoring_system);
  if (!cfg.championship_enabled) return sendError(res, 409, 'NO_CHAMPIONSHIP', 'Turn On The Championship Final In The League Rules First');
  const board = await loadLeagueBoard(sb, league, { sync: true });
  if (board.summary.exclusion_check_failed) return sendError(res, 503, 'EXCLUSION_CHECK_UNAVAILABLE', 'The Self-Exclusion Check Is Unavailable. Seating Is Held Until It Answers');
  const qualifiers = board.standings.filter(s => s.qualified);
  if (!qualifiers.length) return sendError(res, 409, 'NO_QUALIFIERS', 'No Players Have Qualified Yet');
  const perTable = Math.min(10, Math.max(2, intOr(body.seats_per_table, 9, 2, 10)));
  const mode = body.seeding === 'random' ? 'random' : 'snake';
  const seats = snakeSeatOrder(qualifiers.length, perTable, mode);
  const rows = qualifiers.map((q, i) => ({
    player_id: q.player_id || null,
    member_id: q.member_id || null,
    player_name: q.player_name || 'Qualifier',
    table_number: seats[i].table,
    seat_number: seats[i].seat,
    chips: Math.max(1, Math.round(Number(q.championship_chips) || Number(t.starting_chips) || 1)),
    metadata: { league_rank: q.rank, league_points: q.points, seeding: mode },
  }));
  const seating = await seatLeagueQualifiers(sb, res, { tournamentId: tid, leagueId: league.id, rows });
  if (!seating) return;
  const seated = seating.map((e, i) => ({ ...e, rank: qualifiers[i].rank }));
  const alreadyRegistered = seated.filter(e => e.adopted).length;
  await writeLeagueAudit(sb, league, staff, 'championship_seeded', `${qualifiers.length} qualifiers seated in ${t.name} by ${mode === 'snake' ? 'rank-based snake seeding' : 'random draw'}`, {
    tournament_id: tid, seeding: mode, seats_per_table: perTable,
    already_registered: alreadyRegistered,
    qualifiers: seated.map(r => ({ name: r.player_name, table: r.table_number, seat: r.seat_number, chips: r.current_chips, rank: r.rank, ...(r.adopted ? { already_registered: true } : {}) })),
  });
  return res.status(200).json({ success: true, data: { seated: seated.length, already_registered: alreadyRegistered, seeding: mode, assignments: seated.map(r => ({ player_name: r.player_name, rank: r.rank, table: r.table_number, seat: r.seat_number, chips: r.current_chips })) } });
}

/** Lock the season into the Hall of Fame. One snapshot per league, never rewritten. */
async function actArchive(req, res, league, staff) {
  if (!requireRole(res, staff, LEAGUE_MANAGER_ROLES, 'Archiving A Season')) return;
  const sb = getSupabase();
  const { data: prior, error } = await sb.from('commander_league_audit_log').select('id').eq('league_id', league.id).eq('action', 'season_archived').limit(1);
  if (error) throw error;
  if (prior && prior.length) return sendError(res, 409, 'ALREADY_ARCHIVED', 'This Season Is Already In The Hall Of Fame');
  const board = await loadLeagueBoard(sb, league, { sync: true });
  if (!board.standings.length) return sendError(res, 409, 'NO_STANDINGS', 'There Are No Standings To Archive');
  // The Hall of Fame records the standings players reviewed, so the champion
  // it names is the champion the cage pays.
  if (!board.finalization.finalized || !Array.isArray(board.finalization.snapshot) || !board.finalization.snapshot.length) {
    return sendError(res, 409, 'NOT_FINALIZED', 'Publish The Final Standings Before Archiving The Season');
  }
  const finalRows = board.finalization.snapshot;
  const liveByKey = new Map(board.standings.map(s => [s.player_key, s]));
  const plan = payoutPlan(board);
  const champ = finalRows[0];
  const prizeFor = (place) => plan.find(p => p.place === place)?.amount || 0;
  const snapshot = {
    league_name: league.name,
    season: league.season || '',
    season_start: league.season_start,
    season_end: league.season_end,
    champion: { player_key: champ.player_key, player_name: champ.player_name, points: champ.points, prize: prizeFor(1) },
    podium: finalRows.slice(0, 3).map(s => ({ rank: s.rank, player_key: s.player_key, player_name: s.player_name, points: s.points, prize: prizeFor(Number(s.rank)) })),
    standings: finalRows.map(s => {
      const live = liveByKey.get(s.player_key) || {};
      return { rank: s.rank, player_key: s.player_key, player_name: s.player_name, points: s.points, events_played: live.events_played ?? null, wins: live.wins ?? null, cashes: live.cashes ?? null, knockouts: live.knockouts ?? null };
    }),
    payouts: plan,
    summary: board.summary,
    awards: board.secondary_awards,
    practice: Boolean(board.config.practice),
  };
  await writeLeagueAudit(sb, league, staff, 'season_archived', `Season archived: ${champ.player_name} champion with ${champ.points} pts`, snapshot);
  if (!['completed', 'closed'].includes(String(league.status))) {
    const { error: uErr } = await sb.from('commander_leagues').update({ status: 'completed' }).eq('id', league.id);
    if (uErr) throw uErr;
  }
  return res.status(200).json({ success: true, data: { champion: snapshot.champion, podium: snapshot.podium } });
}

/** Season dues at the cage: a ledger row, a receipt reference and a paid badge. */
const DUES_ROLES = ['owner', 'manager', 'admin', 'dualrate', 'floor', 'cashier', 'td'];

/**
 * The cage ledger's [MEMBER:<id>] tag for a league player's cage row
 * (2026-12-18), decided by the database's one rule through the shared
 * cashMemberTag.js path: this venue's member when the player names one, else
 * the single member of this venue on the player's account, else nothing. A
 * walk-up known only by name has no member to tag and makes no call. An error
 * throws, so the collection stops before any money is recorded.
 */
function leagueMemberTag(sb, venueId, p) {
  return resolveMemberCashTag(sb, venueId, { memberId: p.member_id || null, playerId: p.player_id || null });
}

/** One player's dues at the cage. Returns { ok, receipt } or { ok: false, status, code, message }. */
async function collectDuesFor(league, staff, body) {
  const p = playerFromBody(body);
  if (!p) return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: 'Player Required' };
  const cfg = parseLeagueConfig(league.scoring_system);
  const amount = moneyOr(body.amount ?? cfg.season_dues, 0);
  if (!(amount > 0) || amount > 100000) return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: 'Enter The Dues Amount' };
  const method = normalizeCashTxPaymentMethod(body.payment_method);
  const sb = getSupabase();
  const { data: mem, error: mErr } = await sb.from('commander_league_memberships').select('id, dues_paid').eq('league_id', league.id).eq('player_key', p.player_key).maybeSingle();
  if (mErr) throw mErr;
  if (mem?.dues_paid) return { ok: false, status: 409, code: 'DUES_PAID', message: 'Dues Are Already Paid For This Player' };
  const venueId = leagueHomeVenue(league, staff);
  const memberTag = await leagueMemberTag(sb, venueId, p);
  // Expired-ID stop for Title 31 cash (2026-12-22, expiredIdStop.js), before any write.
  const overrideReason = readIdExpiredOverrideReason(body);
  const approving = overrideReason.supplied ? await resolveApprovingStaff({ headers: {}, body }, staff) : { staff };
  if (approving.error) return { ok: false, status: approving.error.status, code: 'MANAGER_APPROVAL_REQUIRED', message: approving.error.message };
  const idStop = await checkExpiredIdStop(sb, {
    venueId, memberId: memberTagOf(memberTag), type: 'membership', paymentMethods: [method], body, approvingStaff: approving.staff,
    recordedKey: `league-dues:${league.id}:${p.player_key}`.slice(0, 200),
  });
  if (!idStop.ok) return { ok: false, status: idStop.status, code: idStop.code, message: idStop.message };
  let duesNotes = placeMemberTag(`League dues: ${league.name}${league.season ? ` (${league.season})` : ''}`, memberTag, { maxLength: 500 });
  if (idStop.override) {
    if (!(await recordExpiredIdOverride(idStop.override, {
      venueId, amount, type: 'membership', operationKey: `league-dues:${league.id}:${p.player_key}`, route: 'league_dues',
    }))) {
      return { ok: false, status: OVERRIDE_NOT_RECORDED.status, code: OVERRIDE_NOT_RECORDED.code, message: OVERRIDE_NOT_RECORDED.message };
    }
    duesNotes = withIdExpiredOverrideMarker(duesNotes, 500);
  }
  const { data: tx, error: txErr } = await sb.from('commander_cash_transactions').insert({
    venue_id: venueId,
    player_name: p.player_name || 'League Member',
    type: 'membership',
    amount,
    payment_method: method,
    processed_by: staffUuid(staff),
    notes: duesNotes,
    idempotency_key: `league-dues:${league.id}:${p.player_key}`.slice(0, 200),
  }).select('id, created_at').maybeSingle();
  let cageTx = tx;
  let recovered = false;
  if (txErr && String(txErr.code) === '23505') {
    // The cage already holds these dues but the roster was never marked paid
    // (checked above): an earlier attempt stopped part way. Finish it against
    // the existing cage row, never take the money a second time.
    const { data: prior, error: priorErr } = await sb.from('commander_cash_transactions').select('id, created_at, amount')
      .eq('idempotency_key', `league-dues:${league.id}:${p.player_key}`.slice(0, 200)).limit(1);
    if (priorErr) throw priorErr;
    if (!prior || !prior.length) return { ok: false, status: 409, code: 'DUES_PAID', message: 'Dues Were Already Recorded At The Cage For This Player' };
    cageTx = prior[0];
    recovered = true;
  } else if (txErr) {
    throw txErr;
  }
  const { error: upErr } = await sb.from('commander_league_memberships').upsert({
    league_id: league.id, venue_id: venueId, ...p, enrolled: true,
    dues_paid: true, dues_amount: recovered ? Number(cageTx.amount) || amount : amount, dues_paid_at: new Date().toISOString(),
    dues_receipt_ref: cageTx?.id || null, updated_at: new Date().toISOString(),
  }, { onConflict: 'league_id,player_key' });
  if (upErr) throw upErr;
  await writeLeagueAudit(sb, league, staff, 'dues_collected', `Season dues $${amount.toFixed(2)} collected from ${p.player_name || p.player_key} (${method})`, { player_key: p.player_key, amount, payment_method: method, cash_transaction_id: cageTx?.id || null, recovered });
  const receipt = {
    transaction_id: cageTx?.id || null,
    at: cageTx?.created_at || new Date().toISOString(),
    league: league.name,
    season: league.season || '',
    player_name: p.player_name || 'League Member',
    amount,
    payment_method: method,
    staff: staffName(staff),
  };
  const printJobId = await queueLeaguePrintJob(sb, {
    venue_id: venueId,
    job_type: 'custom',
    status: 'queued',
    source: 'league_dues',
    title: 'League Dues Receipt',
    receipt_count: 1,
    created_by: staffUuid(staff),
    payload: {
      receipts: [{ receipt_kind: 'cashier_receipt', ...duesReceiptPayload(receipt, staff?.venue_name) }],
    },
  });
  return {
    ok: true,
    receipt: { ...receipt, print_job_id: printJobId },
  };
}

async function refreshAfterDues(league) {
  const sb = getSupabase();
  if (parseLeagueConfig(league.scoring_system).enrollment_mode === 'paid_only') {
    const { syncLeagueWithFinishedEvents } = await import('../../../../src/lib/commander/leagueStandings');
    await syncLeagueWithFinishedEvents(sb, league, { forceRecompute: true });
  } else {
    await rebuildLeagueStandings(sb, league);
  }
}

async function actCollectDues(req, res, league, staff, body) {
  if (!requireRole(res, staff, DUES_ROLES, 'Collecting League Dues')) return;
  if (parseLeagueConfig(league.scoring_system).practice) return sendError(res, 409, 'PRACTICE_LEAGUE', 'A Practice League Takes No Dues');
  const r = await collectDuesFor(league, staff, body);
  if (!r.ok) return sendError(res, r.status, r.code, r.message);
  await refreshAfterDues(league);
  return res.status(200).json({ success: true, data: { receipt: r.receipt } });
}

/** Dues for a whole table or a list at once; each player is its own cage row and receipt. */
async function actCollectDuesBulk(req, res, league, staff, body) {
  if (!requireRole(res, staff, DUES_ROLES, 'Collecting League Dues')) return;
  if (parseLeagueConfig(league.scoring_system).practice) return sendError(res, 409, 'PRACTICE_LEAGUE', 'A Practice League Takes No Dues');
  const players = (Array.isArray(body.players) ? body.players : []).slice(0, 60);
  if (!players.length) return sendError(res, 400, 'VALIDATION_ERROR', 'Choose The Players Paying Dues');
  const receipts = [];
  const skipped = [];
  for (const pl of players) {
    const r = await collectDuesFor(league, staff, { ...pl, amount: body.amount, payment_method: body.payment_method });
    if (r.ok) receipts.push(r.receipt); else skipped.push({ player_name: pl.player_name || pl.player_key, reason: r.message });
  }
  if (receipts.length) await refreshAfterDues(league);
  return res.status(200).json({ success: true, data: { receipts, skipped } });
}

/**
 * Pay one place of the season prize ladder through the cage: a cage payout
 * row (idempotent per league and place), a tax event when the amount is
 * reportable, and the audit record. Only after the season is completed.
 */
async function actPayPlace(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_MANAGER_ROLES, 'Paying Season Prizes')) return;
  if (parseLeagueConfig(league.scoring_system).practice) return sendError(res, 409, 'PRACTICE_LEAGUE', 'A Practice League Pays No Prizes');
  if (!['completed', 'closed'].includes(String(league.status))) return sendError(res, 409, 'SEASON_OPEN', 'Complete The Season Before Paying Season Prizes');
  const place = intOr(body.place, 0, 1, 100);
  if (!place) return sendError(res, 400, 'VALIDATION_ERROR', 'Place Required');
  const sb = getSupabase();
  const { data: prior, error: pErr } = await sb.from('commander_league_audit_log').select('id, payload').eq('league_id', league.id).eq('action', 'season_payout');
  if (pErr) throw pErr;
  if ((prior || []).some(p => Number(p.payload?.place) === place)) return sendError(res, 409, 'ALREADY_PAID', `Place ${place} Was Already Paid`);
  const board = await loadLeagueBoard(sb, league, { sync: false, forSettlement: true });
  if (board.summary.exclusion_check_failed) return sendError(res, 503, 'EXCLUSION_CHECK_UNAVAILABLE', 'The Self-Exclusion Check Is Unavailable. Payouts Are Held Until It Answers');
  if (!board.finalization.finalized) return sendError(res, 409, 'NOT_FINALIZED', 'Finalize The Standings First So Players Can Review Them');
  if (board.finalization.window_open) return sendError(res, 409, 'REVIEW_WINDOW_OPEN', `Players Can Review The Final Standings Until ${new Date(board.finalization.review_until).toLocaleString('en-US')}`);
  if (board.finalization.open_disputes > 0) return sendError(res, 409, 'OPEN_DISPUTES', 'Resolve Every Open Dispute Before Paying');
  // Pay exactly what the players reviewed: the one prize plan the payouts
  // view also shows, so the name on the button is the name the cage pays.
  const row = payoutPlan(board).find(r => r.place === place);
  if (!row || !row.player_key || !(row.amount > 0)) return sendError(res, 409, 'NOTHING_TO_PAY', 'No Prize Is Owed For That Place');
  if (row.withheld) return sendError(res, 409, 'PLAYER_REMOVED', `${row.player_name || 'This Player'} Has Come Off The Board (Self-Excluded, Banned Or Moved). This Prize Is Held For A Manager Decision`);
  const venueId = leagueHomeVenue(league, staff);
  // The prize row carries the winner's member tag (2026-12-18), as the
  // database's promotion payouts do: placed last, after "[PROMO PAYOUT]".
  const winnerKey = String(row.player_key);
  const winnerMemberId = winnerKey.startsWith('m:') ? winnerKey.slice(2) : null;
  const winnerPlayerId = winnerKey.startsWith('p:') ? winnerKey.slice(2) : null;
  const paymentMethod = normalizeCashTxPaymentMethod(body.payment_method);
  const cageRecordedKey = `promo-payout:league:${league.id}:place:${place}`;

  let winnerMemberTag = '';
  try {
    winnerMemberTag = await leagueMemberTag(sb, venueId, {
      member_id: winnerMemberId,
      player_id: winnerPlayerId,
    });
  } catch (tagErr) {
    console.error('[leagues/season] winner member tag lookup failed:', tagErr?.message || tagErr);
    return sendError(res, 503, 'MEMBER_CHECK_UNAVAILABLE', 'Could Not Verify League Winner Member Record');
  }

  // Expired-ID stop for Title 31 cash (expiredIdStop.js) BEFORE any cage or tax write
  const idOverrideReason = readIdExpiredOverrideReason(body);
  const approving = idOverrideReason.supplied ? await resolveApprovingStaff(req, staff) : { staff };
  if (approving.error) {
    return sendError(res, approving.error.status, 'MANAGER_APPROVAL_REQUIRED', approving.error.message);
  }
  const idStop = await checkExpiredIdStop(sb, {
    venueId,
    memberId: memberTagOf(winnerMemberTag) || winnerMemberId,
    type: 'cash_out',
    paymentMethods: [paymentMethod],
    body,
    approvingStaff: approving.staff,
    recordedKey: cageRecordedKey,
  });
  if (!idStop.ok) {
    return sendError(res, idStop.status, idStop.code, idStop.message);
  }
  if (idStop.override) {
    if (!(await recordExpiredIdOverride(idStop.override, {
      venueId,
      amount: row.amount,
      type: 'cash_out',
      operationKey: cageRecordedKey,
      route: 'league_season_payout',
      req,
    }))) {
      return sendError(res, OVERRIDE_NOT_RECORDED.status, OVERRIDE_NOT_RECORDED.code, OVERRIDE_NOT_RECORDED.message);
    }
  }

  const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
  const dateKey = businessDateKey(new Date(), timeZone, rolloverHour);
  const w2gReportable = isReportable('promotion', row.amount, dateKey);

  // IRS Form 1099-MISC pre-payout encrypted W-9 gate (>= $600.00 YTD) BEFORE any cage or tax write
  let w9OverrideAuditDigest = null;
  if (row.amount > 0 && (!w2gReportable || body.enforce_1099_misc_gate === true)) {
    const w9Gate = await evaluatePromoPayout1099Gate(sb, {
      venueId,
      memberId: memberTagOf(winnerMemberTag) || winnerMemberId || null,
      playerId: winnerPlayerId,
      playerName: row.player_name || 'League Winner',
      proposedAmountUsd: row.amount,
      rawTin: body.w9_tin || body.tin || null,
      overrideReason: body.w9_override_reason || null,
      staffId: staffUuid(staff) || staff.id || null,
      staffName: staffName(staff),
      staffRole: staff.role || null,
      targetId: `${league.id}:place:${place}`,
    });
    if (w9Gate.blocked) {
      return res.status(w9Gate.status).json({
        success: false,
        code: w9Gate.code,
        summary: w9Gate.summary,
        error: {
          code: w9Gate.code,
          message: w9Gate.error,
        },
        data: {
          summary: w9Gate.summary,
        },
      });
    }
    if (w9Gate.override_applied && w9Gate.audit_witness_digest) {
      w9OverrideAuditDigest = w9Gate.audit_witness_digest;
    }
  }

  let payoutLabel = `League season prize: ${league.name}${league.season ? ` (${league.season})` : ''}, place ${place}`;
  if (idStop.override) {
    payoutLabel = withIdExpiredOverrideMarker(payoutLabel, 400);
  }
  const ledger = await recordPromoPayout(sb, {
    venueId,
    memberId: winnerKey.startsWith('m:') ? winnerKey.slice(2) : null,
    playerId: winnerKey.startsWith('p:') ? winnerKey.slice(2) : null,
    amount: row.amount,
    playerName: row.player_name,
    label: payoutLabel,
    sourceKey: `league:${league.id}:place:${place}`,
    staffId: staffUuid(staff),
    paymentMethod,
  });
  if (ledger.error) throw ledger.error;
  let cashTxId = ledger.row?.id || null;
  if (ledger.duplicate) {
    // The cage row exists but this place has no payout record (checked
    // above), so an earlier attempt stopped part way. Finish it against the
    // existing cage row instead of refusing forever.
    const { data: tx, error: txErr } = await sb.from('commander_cash_transactions').select('id')
      .eq('idempotency_key', `promo-payout:league:${league.id}:place:${place}`).limit(1);
    if (txErr) throw txErr;
    cashTxId = tx?.[0]?.id || null;
  }
  let taxEventId = null;
  const taxMarker = `[league-prize:${league.id}:${place}]`;
  if (w2gReportable) {
    const { data: priorTax, error: ptErr } = await sb.from('commander_tax_events').select('id')
      .eq('venue_id', venueId).like('notes', `${taxMarker}%`).limit(1);
    if (ptErr) throw ptErr;
    taxEventId = priorTax?.[0]?.id || null;
  }
  if (!taxEventId && w2gReportable) {
    const pid = row.player_key.startsWith('p:') ? row.player_key.slice(2) : null;
    const { data: te, error: teErr } = await sb.from('commander_tax_events').insert({
      venue_id: venueId,
      player_id: pid,
      event_type: 'promotion',
      event_date: dateKey,
      gross_amount: row.amount,
      buy_in: 0,
      net_amount: row.amount,
      withholding_required: false,
      withholding_amount: 0,
      w2g_generated: false,
      notes: `${taxMarker} ${pid ? '' : `[Player: ${String(row.player_name || 'Player').replace(/[\[\]\r\n]/g, ' ')}] `}League season prize: ${league.name}, place ${place}. Record the taxpayer ID on the Tax Compliance page.`.slice(0, 500),
    }).select('id').maybeSingle();
    if (teErr) throw teErr;
    taxEventId = te?.id || null;
  }
  await writeLeagueAudit(sb, league, staff, 'season_payout', `Paid place ${place}: $${row.amount.toLocaleString()} to ${row.player_name}${taxEventId ? ' (tax event recorded)' : ''}`, {
    place,
    player_key: row.player_key,
    player_name: row.player_name,
    amount: row.amount,
    cash_transaction_id: cashTxId,
    tax_event_id: taxEventId,
    recovered: Boolean(ledger.duplicate),
    ...(w9OverrideAuditDigest ? { w9_override_audit_sha256: w9OverrideAuditDigest } : {}),
  });
  const printJobId = await queueLeaguePrintJob(sb, {
    venue_id: venueId,
    job_type: 'payout',
    status: 'queued',
    source: 'league_payout',
    title: 'League Season Prize Payout',
    receipt_count: 1,
    created_by: staffUuid(staff),
    payload: {
      receipts: [{
        actionType: 'payout',
        venueName: staff?.venue_name || 'Club Commander',
        title: 'League Season Prize Payout',
        playerName: row.player_name,
        amount: row.amount,
        tournamentName: `${league.name}${league.season ? ` (${league.season})` : ''}`,
        place,
        referenceId: cashTxId || `league:${league.id}:place:${place}`,
        staffName: staffName(staff),
        timestamp: new Date().toISOString(),
      }],
    },
  });
  return res.status(200).json({ success: true, data: { place, amount: row.amount, player_name: row.player_name, cash_transaction_id: cashTxId, tax_event_id: taxEventId, print_job_id: printJobId } });
}


// ───────────────────────────────────────────── integrity (leagues phase 3) ──

async function saveScoring(sb, league, patch) {
  const base = typeof league.scoring_system === 'object' && league.scoring_system ? league.scoring_system : {};
  const next = sanitizeScoringSystemInput({ ...base, ...patch });
  const { error } = await sb.from('commander_leagues').update({ scoring_system: next }).eq('id', league.id);
  if (error) throw error;
  return { ...league, scoring_system: next };
}

/** Put a merge back: the duplicate's events, adjustments and roster row return to it. */
async function actUndoMerge(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_MANAGER_ROLES, 'Undoing A Merge')) return;
  const from = String(body.from_key || '');
  if (!KEY_RE.test(from)) return sendError(res, 400, 'VALIDATION_ERROR', 'Choose The Merged Record To Restore');
  const sb = getSupabase();
  const cfg = parseLeagueConfig(league.scoring_system);
  if (!cfg.player_aliases[from]) return sendError(res, 404, 'NOT_MERGED', 'That Record Is Not Merged');
  const { data: merges, error } = await sb.from('commander_league_audit_log')
    .select('id, payload, created_at').eq('league_id', league.id).eq('action', 'merge_players')
    .order('created_at', { ascending: false }).limit(200);
  if (error) throw error;
  const rec = (merges || []).find(m => Array.isArray(m.payload?.from_keys) && m.payload.from_keys.includes(from));
  for (const a of (rec?.payload?.moved_adjustments || []).filter(a => a.player_key === from)) {
    const { error: e } = await sb.from('commander_league_adjustments').update({ player_key: from }).eq('id', a.id).eq('league_id', league.id);
    if (e) throw e;
  }
  for (const m of (rec?.payload?.member_changes || []).filter(m => m.player_key === from)) {
    const { error: e } = await sb.from('commander_league_memberships').update({ player_key: from, enrolled: true, updated_at: new Date().toISOString() }).eq('id', m.id).eq('league_id', league.id);
    if (e && String(e.code) !== '23505') throw e;
  }
  const aliases = { ...cfg.player_aliases };
  delete aliases[from];
  const restored = await saveScoring(sb, league, { player_aliases: aliases });
  // Re-score the season from the entries so each person's finishes land on their own record again.
  const { syncLeagueWithFinishedEvents } = await import('../../../../src/lib/commander/leagueStandings');
  await syncLeagueWithFinishedEvents(sb, restored, { forceRecompute: true });
  await writeLeagueAudit(sb, league, staff, 'merge_undone', `Merge undone: ${cleanText(body.from_name, 120) || from} is a separate player again`, { from_key: from, merge_audit_id: rec?.id || null });
  return res.status(200).json({ success: true, data: { restored: from } });
}

/** Freeze the final standings and open the player review window before any payout. */
async function actFinalize(req, res, league, staff) {
  if (!requireRole(res, staff, LEAGUE_MANAGER_ROLES, 'Finalizing Standings')) return;
  const sb = getSupabase();
  const board = await loadLeagueBoard(sb, league, { sync: true });
  if (board.summary.exclusion_check_failed) return sendError(res, 503, 'EXCLUSION_CHECK_UNAVAILABLE', 'The Self-Exclusion Check Is Unavailable. Try Again Shortly');
  if (!board.standings.length) return sendError(res, 409, 'NO_STANDINGS', 'There Are No Standings To Finalize');
  const cfg = parseLeagueConfig(league.scoring_system);
  const reviewUntil = new Date(Date.now() + (Number(cfg.dispute_window_hours) || 0) * 3600000).toISOString();
  await writeLeagueAudit(sb, league, staff, 'standings_finalized', `Final standings published for review until ${new Date(reviewUntil).toLocaleString('en-US')}`, {
    review_until: reviewUntil,
    standings: board.standings.map(s => ({ rank: s.rank, player_key: s.player_key, player_name: s.player_name, points: s.points })),
    // Amounts are frozen with the names: players review what each place
    // pays, and a later pool or ladder edit cannot change it unseen.
    payouts: board.payout_ladder.map(r => ({ place: r.place, pct: r.pct, amount: r.amount, player_key: r.player_key, player_name: r.player_name })),
    prize_pool: board.summary.prize_pool,
    cut_line_tie: board.summary.cut_line_tie,
  });
  return res.status(200).json({ success: true, data: { review_until: reviewUntil } });
}

async function actReopen(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_MANAGER_ROLES, 'Reopening Standings')) return;
  const reason = cleanText(body.reason, 300);
  if (reason.length < 3) return sendError(res, 400, 'VALIDATION_ERROR', 'A Reason Is Required To Reopen');
  await writeLeagueAudit(getSupabase(), league, staff, 'standings_reopened', `Final standings reopened: ${reason}`, { reason });
  return res.status(200).json({ success: true, data: { reopened: true } });
}

async function actResolveDispute(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_SUPERVISOR_ROLES, 'Resolving A Dispute')) return;
  const id = String(body.dispute_id || '');
  const resolution = cleanText(body.resolution, 500);
  if (!UUID_RE.test(id) || resolution.length < 3) return sendError(res, 400, 'VALIDATION_ERROR', 'Choose The Dispute And Write The Resolution');
  const sb = getSupabase();
  const { data, error } = await sb.from('commander_league_audit_log').select('id, action, payload, summary, created_at')
    .eq('league_id', league.id).in('action', ['dispute_opened', 'dispute_resolved']).limit(1000);
  if (error) throw error;
  const d = disputesFromAudit(data || []).find(x => x.id === id);
  if (!d) return sendError(res, 404, 'NOT_FOUND', 'Dispute Not Found');
  if (d.status !== 'open') return sendError(res, 409, 'ALREADY_RESOLVED', 'That Dispute Is Already Resolved');
  await writeLeagueAudit(sb, league, staff, 'dispute_resolved', `Dispute from ${d.player_name} resolved: ${resolution}`, { dispute_id: id, player_key: d.player_key, resolution });
  return res.status(200).json({ success: true, data: { resolved: id } });
}

async function actCancelWeek(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_SUPERVISOR_ROLES, 'Cancelling A League Week')) return;
  const date = String(body.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return sendError(res, 400, 'VALIDATION_ERROR', 'Choose The Date Of The Cancelled Week');
  const reason = cleanText(body.reason, 120) || 'Cancelled';
  const cfg = parseLeagueConfig(league.scoring_system);
  if (cfg.cancelled_weeks.some(w => w.date === date)) return sendError(res, 409, 'ALREADY_CANCELLED', 'That Week Is Already Cancelled');
  const sb = getSupabase();
  await saveScoring(sb, league, { cancelled_weeks: [...cfg.cancelled_weeks, { date, reason }] });
  await writeLeagueAudit(sb, league, staff, 'week_cancelled', `Week of ${date} cancelled: ${reason}. Events left in the season reduced by one`, { date, reason });
  return res.status(200).json({ success: true, data: { cancelled: date } });
}

async function actRestoreWeek(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_SUPERVISOR_ROLES, 'Restoring A League Week')) return;
  const date = String(body.date || '');
  const cfg = parseLeagueConfig(league.scoring_system);
  if (!cfg.cancelled_weeks.some(w => w.date === date)) return sendError(res, 404, 'NOT_CANCELLED', 'That Week Is Not Cancelled');
  const sb = getSupabase();
  await saveScoring(sb, league, { cancelled_weeks: cfg.cancelled_weeks.filter(w => w.date !== date) });
  await writeLeagueAudit(sb, league, staff, 'week_restored', `Week of ${date} back on the schedule`, { date });
  return res.status(200).json({ success: true, data: { restored: date } });
}

/** Move a player to another division league, carrying their totals if the room says so. */
async function actMovePlayer(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_MANAGER_ROLES, 'Moving A Player To Another Division')) return;
  const key = String(body.player_key || '');
  const toId = String(body.to_league_id || '');
  if (!KEY_RE.test(key) || !UUID_RE.test(toId) || toId === league.id) return sendError(res, 400, 'VALIDATION_ERROR', 'Choose The Player And The Division To Move Them To');
  const sb = getSupabase();
  const target = await loadLeagueForStaff(sb, res, toId, staff);
  if (!target) return;
  const sourceHomeVenue = leagueHomeVenue(league, staff);
  const targetHomeVenue = leagueHomeVenue(target, null);
  if (sourceHomeVenue && targetHomeVenue && Number(sourceHomeVenue) !== Number(targetHomeVenue)) {
    const shared = await verifySharedVenueOperator(sb, sourceHomeVenue, targetHomeVenue);
    if (!shared.ok) return sendError(res, shared.error.status, shared.error.code, shared.error.message);
  }
  const { data: st, error } = await sb.from('commander_league_standings').select('player_key, player_id, member_id, player_name, points, events_played, wins, cashes, earnings, knockouts')
    .eq('league_id', league.id).eq('player_key', key).maybeSingle();
  if (error) throw error;
  if (!st) return sendError(res, 404, 'NOT_FOUND', 'That Player Has No Standing In This League');
  const carry = body.carry_points === true;
  // Only what was earned HERE is carried: points this player once brought in
  // from the target division are still on the target's own records, so
  // carrying them back would count them twice.
  const { rows: cameFromTarget } = await readAllPages(() => sb.from('commander_league_adjustments')
    .select('id, points_delta, events_delta, wins_delta, cashes_delta, earnings_delta, knockouts_delta, reason')
    .eq('league_id', league.id).eq('player_key', key).eq('adjustment_type', 'carryover'), { maxRows: 1000 });
  const fromTag = `[from:${target.id}]`;
  const brought = carryoverTotals(cameFromTarget.filter(a => String(a.reason || '').includes(fromTag)));
  const earned = {
    points: (Number(st.points) || 0) - brought.points,
    events: (Number(st.events_played) || 0) - brought.events,
    wins: (Number(st.wins) || 0) - brought.wins,
    cashes: (Number(st.cashes) || 0) - brought.cashes,
    earnings: (Number(st.earnings) || 0) - brought.earnings,
    knockouts: (Number(st.knockouts) || 0) - brought.knockouts,
  };
  if (carry && (earned.points !== 0 || earned.events !== 0)) {
    const { error: aErr } = await sb.from('commander_league_adjustments').insert({
      league_id: target.id, venue_id: leagueHomeVenue(target, staff),
      player_key: key, player_id: st.player_id, member_id: st.member_id, player_name: st.player_name,
      // Its own type: a "Replace" starting-standings import voids imports
      // only, so it can never wipe points a player carried between divisions.
      adjustment_type: 'carryover', points_delta: earned.points, events_delta: earned.events,
      wins_delta: earned.wins, cashes_delta: earned.cashes, earnings_delta: earned.earnings,
      knockouts_delta: earned.knockouts,
      reason: `[from:${league.id}] Carried over from ${league.name}`.slice(0, 500), staff_id: staffUuid(staff), staff_name: staffName(staff),
    });
    if (aErr) throw aErr;
  }
  const { error: mErr } = await sb.from('commander_league_memberships').upsert({
    league_id: target.id, venue_id: leagueHomeVenue(target, staff),
    player_key: key, player_id: st.player_id, member_id: st.member_id, player_name: st.player_name, enrolled: true, updated_at: new Date().toISOString(),
  }, { onConflict: 'league_id,player_key' });
  if (mErr) throw mErr;
  const cfg = parseLeagueConfig(league.scoring_system);
  await saveScoring(sb, league, { moved_out: { ...cfg.moved_out, [key]: target.id } });
  // Moving back: the player is no longer "moved out" of the division they
  // are returning to, or they would stay hidden there.
  const targetCfg = parseLeagueConfig(target.scoring_system);
  if (targetCfg.moved_out && Object.prototype.hasOwnProperty.call(targetCfg.moved_out, key)) {
    const rest = { ...targetCfg.moved_out };
    delete rest[key];
    Object.assign(target, await saveScoring(sb, target, { moved_out: rest }));
  }
  await rebuildLeagueStandings(sb, target);
  await writeLeagueAudit(sb, league, staff, 'player_moved', `${st.player_name || key} moved to ${target.name}${carry ? ` with ${earned.points} pts carried over` : ''}`, { player_key: key, to_league_id: target.id, carried_points: carry ? earned.points : 0 });
  await writeLeagueAudit(sb, target, staff, 'player_joined_division', `${st.player_name || key} joined from ${league.name}${carry ? ` with ${earned.points} pts` : ''}`, { player_key: key, from_league_id: league.id });
  return res.status(200).json({ success: true, data: { moved: key, to: target.id } });
}

/** A qualifier did not show: free the seat and offer it to the next player below the cut. */
async function actNoShow(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_MANAGER_ROLES.concat(['td', 'floor']), 'Replacing A No-Show')) return;
  const tid = String(body.tournament_id || '');
  const entryId = String(body.entry_id || '');
  if (!UUID_RE.test(tid) || !entryId) return sendError(res, 400, 'VALIDATION_ERROR', 'Choose The Event And The No-Show');
  const sb = getSupabase();
  const { data: t, error: tErr } = await sb.from('commander_tournaments').select('id, venue_id, name, status, starting_chips, settings').eq('id', tid).maybeSingle();
  if (tErr) throw tErr;
  if (!t || String(t.settings?.league_championship_of) !== String(league.id)) return sendError(res, 404, 'NOT_FOUND', 'That Event Is Not This League\'s Final');
  if (['completed', 'cancelled'].includes(String(t.status))) return sendError(res, 409, 'EVENT_OVER', 'The Final Is Already Over');
  const { rows: entries } = await readAllPages(() => sb.from('commander_tournament_entries')
    .select('id, player_id, player_name, metadata, status, table_number, seat_number, current_chips').eq('tournament_id', tid), { maxRows: 5000 });
  const gone = entries.find(e => String(e.id) === entryId);
  if (!gone || gone.status === 'cancelled') return sendError(res, 404, 'NOT_FOUND', 'That Seat Is Not Active');
  // Only a seat the league seated (a qualifier or an alternate) can be
  // marked a no-show: anyone else in the Final is not this action's to cancel.
  if (String(gone.metadata?.league_qualifier_of || '') !== String(league.id)) {
    return sendError(res, 409, 'NOT_A_QUALIFIER', 'Only A Seated League Qualifier Can Be Marked A No-Show');
  }
  const board = await loadLeagueBoard(sb, league, { sync: false });
  if (board.summary.exclusion_check_failed) return sendError(res, 503, 'EXCLUSION_CHECK_UNAVAILABLE', 'The Self-Exclusion Check Is Unavailable. Seating Is Held Until It Answers');
  const seatedKeys = entries.filter(e => e.status !== 'cancelled').map(e => entryIdentity(e)?.player_key).filter(Boolean);
  const alt = nextAlternate(board.standings, seatedKeys);
  const seating = await seatLeagueQualifiers(sb, res, {
    tournamentId: tid,
    leagueId: league.id,
    releaseEntryId: gone.id,
    rows: alt ? [{
      player_id: alt.player_id || null,
      member_id: alt.member_id || null,
      player_name: alt.player_name || 'Alternate',
      table_number: gone.table_number,
      seat_number: gone.seat_number,
      chips: Math.max(1, Math.round(Number(alt.championship_chips) || Number(t.starting_chips) || 1)),
      metadata: { league_rank: alt.rank, league_points: alt.points, alternate_for: gone.id },
    }] : [],
  });
  if (!seating) return;
  const altRow = seating[0] || null;
  await writeLeagueAudit(sb, league, staff, 'championship_no_show', `${gone.player_name} did not show for ${t.name}${altRow ? `; seat went to ${altRow.player_name} (#${alt.rank})` : '; no alternate was eligible'}`, { tournament_id: tid, no_show_entry_id: gone.id, alternate: altRow });
  return res.status(200).json({ success: true, data: { no_show: gone.player_name, alternate: altRow ? { player_name: altRow.player_name, rank: alt.rank, table: altRow.table_number, seat: altRow.seat_number, chips: altRow.current_chips } : null } });
}

/** Director's integrity view: disputes, removed players, finalization and soft-play signals. */
export async function integrityView(sb, league) {
  const board = await loadLeagueBoard(sb, league, { sync: false });
  const { rows: evRows } = await readAllPages(() => sb.from('commander_league_event_results')
    .select('id, tournament_id, player_key, player_name').eq('league_id', league.id), { maxRows: 100000 });
  const cfg = parseLeagueConfig(league.scoring_system);
  const names = new Map(evRows.map(r => [r.player_key, r.player_name]));
  const tIds = [...new Set(evRows.map(r => r.tournament_id))];
  const events = [];
  for (const tid of tIds.slice(0, 120)) {
    const [{ data: t, error: tErr }, { rows: entries }] = await Promise.all([
      sb.from('commander_tournaments').select('id, settings').eq('id', tid).maybeSingle(),
      readAllPages(() => sb.from('commander_tournament_entries').select('id, player_id, player_name, metadata, status, finish_position, eliminated_by').eq('tournament_id', tid), { maxRows: 5000 }),
    ]);
    if (tErr) throw tErr;
    const keyOfEntry = new Map();
    const keyOf = (e) => {
      const id = entryIdentity(e);
      return id ? resolvePlayerAlias(id.player_key, cfg.player_aliases) : null;
    };
    for (const e of entries) keyOfEntry.set(String(e.id), keyOf(e));
    const dealIds = Array.isArray(t?.settings?.approved_deal?.players) ? t.settings.approved_deal.players.map(p => String(p.entry_id ?? p.id ?? '')) : [];
    events.push({
      tournament_id: tid,
      deal_keys: dealIds.map(id => keyOfEntry.get(id)).filter(Boolean),
      entries: entries.filter(e => e.status !== 'cancelled').map(e => ({
        player_key: keyOfEntry.get(String(e.id)),
        finish_position: Number(e.finish_position) || null,
        eliminated_by_key: e.eliminated_by ? (keyOfEntry.get(String(e.eliminated_by)) || null) : null,
      })).filter(e => e.player_key),
    });
  }
  return {
    signals: collusionSignals(events, { names }),
    disputes: board.disputes,
    removed: board.removed,
    finalization: { ...board.finalization, snapshot: undefined },
    cut_line_tie: board.summary.cut_line_tie,
    cancelled_weeks: cfg.cancelled_weeks,
    exclusion_check_failed: board.summary.exclusion_check_failed,
    merges: Object.entries(cfg.player_aliases).map(([from, to]) => ({ from_key: from, to_key: to, from_name: names.get(from) || null, to_name: names.get(to) || null })),
  };
}


// ─────────────────────────────────────────── owner tools (leagues phase 5) ──

/**
 * One click to the next season: same rules (minus season-only state), new
 * dates, the roster and teams carried over, and an audit link both ways.
 */
async function actNextSeason(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_MANAGER_ROLES, 'Starting The Next Season')) return;
  const sb = getSupabase();
  const start = String(body.season_start || '');
  const end = String(body.season_end || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || end < start) return sendError(res, 400, 'VALIDATION_ERROR', 'Enter The New Season Start And End Dates');
  const { data: prior, error: pErr } = await sb.from('commander_league_audit_log').select('id, payload').eq('league_id', league.id).eq('action', 'next_season_created').limit(1);
  if (pErr) throw pErr;
  if (prior && prior.length && !body.again) return sendError(res, 409, 'NEXT_SEASON_EXISTS', 'The Next Season Was Already Created From This League');
  const name = cleanText(body.name, 120) || league.name;
  const { data: created, error } = await sb.from('commander_leagues').insert({
    name,
    description: league.description || null,
    season: cleanText(body.season, 80) || null,
    organizer_id: staff.user_id || null,
    venue_id: league.venue_id ?? (staff.venue_id ?? null),
    venues: Array.isArray(league.venues) ? league.venues : [],
    scoring_system: templateRules(league.scoring_system),
    season_start: start,
    season_end: end,
    prize_pool: body.prize_pool !== undefined && body.prize_pool !== '' ? Math.max(0, Number(body.prize_pool) || 0) : null,
    status: 'active',
  }).select('id, name, venue_id, venues').maybeSingle();
  if (error) throw error;
  let carried = 0;
  if (body.carry_roster !== false) {
    const { rows: mem } = await readAllPages(() => sb.from('commander_league_memberships')
      .select('player_key, player_id, member_id, player_name, team_name, enrolled').eq('league_id', league.id).eq('enrolled', true), { maxRows: 20000 });
    const rows = mem.map(m => ({
      league_id: created.id, venue_id: leagueHomeVenue(created, staff),
      player_key: m.player_key, player_id: m.player_id, member_id: m.member_id, player_name: m.player_name,
      team_name: body.carry_teams === false ? null : m.team_name, enrolled: true,
    }));
    for (let i = 0; i < rows.length; i += 500) {
      const { error: iErr } = await sb.from('commander_league_memberships').insert(rows.slice(i, i + 500));
      if (iErr) throw iErr;
    }
    carried = rows.length;
  }
  await writeLeagueAudit(sb, league, staff, 'next_season_created', `Next season created: ${name}${body.season ? ` (${cleanText(body.season, 80)})` : ''}, ${carried} players carried over`, { new_league_id: created.id, carried });
  await writeLeagueAudit(sb, created, staff, 'season_started_from', `Season started from ${league.name}`, { previous_league_id: league.id, carried });
  return res.status(201).json({ success: true, data: { league: created, carried } });
}

/** Average room numbers on league nights versus other nights in the season. */
export async function revenueView(sb, league) {
  const venues = [...new Set([league.venue_id, ...(Array.isArray(league.venues) ? league.venues : [])].filter(v => v !== null && v !== undefined).map(Number))];
  const start = String(league.season_start || league.start_date || '').slice(0, 10);
  const end = String(league.season_end || league.end_date || '').slice(0, 10);
  if (!venues.length || !start) return { league_nights: null, other_nights: null, nights: [] };
  const { rows: evRows } = await readAllPages(() => sb.from('commander_league_event_results')
    .select('id, event_date').eq('league_id', league.id), { maxRows: 100000 });
  const leagueDates = new Set(evRows.map(r => r.event_date).filter(Boolean));
  const { rows: days } = await readAllPages(() => {
    let q = sb.from('commander_analytics_daily')
      .select('id, venue_id, date, cash_in, time_revenue, membership_revenue, tournament_fees, unique_players, total_play_hours, net_drop')
      .in('venue_id', venues).gte('date', start);
    if (end) q = q.lte('date', end);
    return q;
  }, { maxRows: 20000 });
  return summarizeLeagueNights(days, leagueDates);
}

/** Pure: league-night vs other-night averages. */
export function summarizeLeagueNights(days, leagueDates) {
  const pick = (d) => ({
    revenue: (Number(d.time_revenue) || 0) + (Number(d.tournament_fees) || 0) + (Number(d.membership_revenue) || 0) + (Number(d.net_drop) || 0),
    players: Number(d.unique_players) || 0,
    hours: Number(d.total_play_hours) || 0,
  });
  const byDate = new Map();
  for (const d of days || []) {
    const k = String(d.date).slice(0, 10);
    const cur = byDate.get(k) || { revenue: 0, players: 0, hours: 0 };
    const v = pick(d);
    byDate.set(k, { revenue: cur.revenue + v.revenue, players: cur.players + v.players, hours: cur.hours + v.hours });
  }
  const avg = (list) => {
    if (!list.length) return null;
    const sum = list.reduce((a, v) => ({ revenue: a.revenue + v.revenue, players: a.players + v.players, hours: a.hours + v.hours }), { revenue: 0, players: 0, hours: 0 });
    return { nights: list.length, revenue: Math.round(sum.revenue / list.length), players: Math.round((sum.players / list.length) * 10) / 10, hours: Math.round((sum.hours / list.length) * 10) / 10 };
  };
  const league = []; const other = [];
  for (const [k, v] of byDate) (leagueDates.has(k) ? league : other).push(v);
  const L = avg(league); const O = avg(other);
  return {
    league_nights: L,
    other_nights: O,
    lift_pct: L && O && O.revenue > 0 ? Math.round(((L.revenue - O.revenue) / O.revenue) * 100) : null,
    player_lift_pct: L && O && O.players > 0 ? Math.round(((L.players - O.players) / O.players) * 100) : null,
  };
}

/** The end-of-season steps and whether each is done. */
export async function checklistView(sb, league) {
  const board = await loadLeagueBoard(sb, league, { sync: false });
  const { data: rows, error } = await sb.from('commander_league_audit_log').select('id, action, payload, created_at')
    .eq('league_id', league.id).in('action', ['season_archived', 'season_payout', 'next_season_created', 'recap_shared']).limit(500);
  if (error) throw error;
  const has = (a) => (rows || []).some(r => r.action === a);
  const paid = new Set((rows || []).filter(r => r.action === 'season_payout').map(r => Number(r.payload?.place)));
  const owed = board.payout_ladder.filter(r => r.amount > 0);
  const fin = board.finalization;
  return {
    steps: [
      { id: 'finalize', label: 'Publish Final Standings For Review', done: fin.finalized },
      { id: 'review', label: 'Review Window Over And Every Question Answered', done: fin.finalized && fin.payable },
      { id: 'archive', label: 'Archive The Season To The Hall Of Fame', done: has('season_archived') },
      { id: 'pay', label: `Pay Every Prize Place Through The Cage (${paid.size} Of ${owed.length})`, done: owed.length > 0 && owed.every(r => paid.has(r.place)) },
      { id: 'recap', label: 'Share The Final Recap Card', done: has('recap_shared') },
      { id: 'next', label: 'Start The Next Season', done: has('next_season_created') },
    ],
  };
}

/** Season payouts as rows for the accounting / tax export. */
export async function payoutExportView(sb, league) {
  const { data, error } = await sb.from('commander_league_audit_log').select('id, actor_name, payload, created_at')
    .eq('league_id', league.id).eq('action', 'season_payout').order('created_at', { ascending: true }).limit(200);
  if (error) throw error;
  return {
    rows: (data || []).map(r => ({
      paid_at: r.created_at, league: league.name, season: league.season || '', place: r.payload?.place ?? null,
      player_name: r.payload?.player_name || '', amount: Number(r.payload?.amount) || 0,
      cash_transaction_id: r.payload?.cash_transaction_id || '', tax_event_id: r.payload?.tax_event_id || '', paid_by: r.actor_name || '',
    })),
  };
}

async function actRecapShared(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_SUPERVISOR_ROLES, 'Recording The Recap Card')) return;
  await writeLeagueAudit(getSupabase(), league, staff, 'recap_shared', `Recap card downloaded after ${Math.max(0, Number(body.week) || 0)} events`, { week: Math.max(0, Number(body.week) || 0) });
  return res.status(200).json({ success: true, data: { recorded: true } });
}

/** Sum of carried-over deltas. Pure. */
export function carryoverTotals(rows) {
  const t = { points: 0, events: 0, wins: 0, cashes: 0, earnings: 0, knockouts: 0 };
  for (const a of rows || []) {
    t.points += Number(a.points_delta) || 0;
    t.events += Number(a.events_delta) || 0;
    t.wins += Number(a.wins_delta) || 0;
    t.cashes += Number(a.cashes_delta) || 0;
    t.earnings += Number(a.earnings_delta) || 0;
    t.knockouts += Number(a.knockouts_delta) || 0;
  }
  return t;
}

/**
 * Non-blocking Print Station thermal job queueing (`commander_print_jobs`).
 * Never fails the owning cage/league operation if a venue lacks a print station.
 */
async function queueLeaguePrintJob(sb, row) {
  try {
    if (!sb || typeof sb.from !== 'function' || !row?.venue_id) return null;
    const { data: createdJob, error: printErr } = await sb
      .from('commander_print_jobs')
      .insert(row)
      .select('id')
      .maybeSingle();
    if (printErr) {
      console.warn('[leagues/season] print station queue warning:', printErr.message || printErr);
      return null;
    }
    return createdJob?.id || null;
  } catch (err) {
    console.warn('[leagues/season] print station queue skipped:', err?.message || err);
    return null;
  }
}

/**
 * Direct server-side recurring schedule generator (weekly / biweekly / monthly)
 * pre-linked to this league via `settings.league_ids`. Works with or without a
 * pre-saved tournament template.
 */
async function actGenerateSchedule(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_SUPERVISOR_ROLES, 'Generating Season Schedule')) return;
  const sb = getSupabase();
  const cfg = parseLeagueConfig(league.scoring_system);
  const venueId = leagueHomeVenue(league, staff);
  if (!venueId) return sendError(res, 400, 'VALIDATION_ERROR', 'Venue Required');

  const startDate = String(body.start_date || league.season_start || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Enter A Valid First Event Date (YYYY-MM-DD)');
  }
  const startTime = String(body.start_time || '19:00');
  const tmMatch = startTime.match(/^(\d{1,2}):(\d{2})$/);
  if (!tmMatch) return sendError(res, 400, 'VALIDATION_ERROR', 'Enter A Valid Start Time (HH:MM)');
  const hour = Math.min(23, Math.max(0, Number(tmMatch[1])));
  const minute = Math.min(59, Math.max(0, Number(tmMatch[2])));

  const count = intOr(body.count ?? cfg.planned_events ?? 12, 12, 1, 52);
  const cadence = ['weekly', 'biweekly', 'monthly'].includes(String(body.cadence || ''))
    ? String(body.cadence)
    : (['weekly', 'biweekly', 'monthly'].includes(cfg.cadence) ? cfg.cadence : 'weekly');

  const buyinAmount = Math.max(0, moneyOr(body.buyin_amount, 0));
  const buyinFee = Math.max(0, moneyOr(body.buyin_fee, 0));
  const startingChips = intOr(body.starting_chips, 15000, 100, 10000000);
  const tournamentType = ['freezeout', 'rebuy', 'bounty'].includes(String(body.tournament_type || ''))
    ? String(body.tournament_type)
    : 'freezeout';
  const eventPrefix = cleanText(body.event_prefix, 90) || `${league.name} Event`;

  const { timeZone } = await fetchVenueBusinessContext(sb, venueId);
  const tz = timeZone || 'America/Chicago';
  const firstStart = zonedTimeToDate(startDate, tz, hour, minute);
  if (!firstStart) return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid Start Date Or Time');

  const skipRaw = Array.isArray(body.skip_dates) ? body.skip_dates.join(',') : String(body.skip_dates || '');
  const skipSet = skipDateSet(skipRaw);
  const skipDates = [...skipSet];

  const plannedStarts = [];
  if (cadence === 'monthly') {
    const [baseY, baseM, baseD] = startDate.split('-').map(Number);
    for (let i = 0; i < count * 2 && plannedStarts.length < count; i += 1) {
      const totalMonths = (baseM - 1) + i;
      const y = baseY + Math.floor(totalMonths / 12);
      const m = (totalMonths % 12) + 1;
      const maxDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const d = Math.min(baseD, maxDay);
      const isoDay = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      if (skipSet.has(isoDay)) continue;
      const dt = zonedTimeToDate(isoDay, tz, hour, minute);
      if (dt) plannedStarts.push(dt);
    }
  } else {
    const stepWeeks = cadence === 'biweekly' ? 2 : 1;
    const occs = weeklyOccurrences({ start: firstStart, timeZone: tz, weeks: Math.min(104, count * stepWeeks + skipDates.length * stepWeeks), skipDates });
    for (let idx = 0; idx < occs.length && plannedStarts.length < count; idx += stepWeeks) {
      if (!occs[idx].skipped) plannedStarts.push(occs[idx].start);
    }
  }

  if (!plannedStarts.length) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'All Requested Dates Were On The Skip List');
  }

  const rows = plannedStarts.map((dt, idx) => ({
    venue_id: venueId,
    name: `${eventPrefix} #${idx + 1}`,
    tournament_type: tournamentType,
    variant: cfg.game_variant || 'NLH',
    buyin_amount: buyinAmount,
    buyin_fee: buyinFee,
    starting_chips: startingChips,
    scheduled_start: dt.toISOString(),
    status: 'scheduled',
    created_by: staffUuid(staff),
    settings: {
      league_ids: [String(league.id)],
      league_event_number: idx + 1,
    },
  }));

  const { data: created, error: insErr } = await sb
    .from('commander_tournaments')
    .insert(rows)
    .select('id, name, scheduled_start');
  if (insErr) throw insErr;

  const createdList = created || [];
  const firstLabel = formatDateKey(businessDateKey(plannedStarts[0], tz));
  await writeLeagueAudit(
    sb,
    league,
    staff,
    'schedule_generated',
    `Generated ${createdList.length} ${cadence} events starting ${firstLabel}`,
    { cadence, count: createdList.length, tournament_ids: createdList.map(r => r.id) }
  );
  return res.status(201).json({
    success: true,
    data: { created: createdList.length, tournaments: createdList },
  });
}

/**
 * Quick Bar-Night Finish Sheet: scores an ordered finish sheet (when a bar or
 * charity night ran without the full tournament clock) using the league's exact
 * scoring formula and writes audited `offline_event` rows.
 */
async function actLogOfflineEvent(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_SUPERVISOR_ROLES, 'Logging An Offline Event')) return;
  const label = cleanText(body.event_label, 120);
  if (label.length < 2) return sendError(res, 400, 'VALIDATION_ERROR', 'Enter An Event Label (E.g. Week 4 Bar Night)');
  const eventDate = /^\d{4}-\d{2}-\d{2}$/.test(String(body.event_date || '')) ? String(body.event_date) : '';
  const finishes = Array.isArray(body.finishes) ? body.finishes.slice(0, 500) : [];
  if (!finishes.length) return sendError(res, 400, 'VALIDATION_ERROR', 'Enter At Least One Finishing Player');

  const mult = Number(body.multiplier ?? 1);
  if (!EVENT_MULTIPLIERS.includes(mult)) {
    return sendError(res, 400, 'VALIDATION_ERROR', `Multiplier Must Be One Of ${EVENT_MULTIPLIERS.join(', ')}`);
  }
  const buyin = Math.max(0, moneyOr(body.buyin_amount, 0));
  const cfg = parseLeagueConfig(league.scoring_system);
  const venueId = leagueHomeVenue(league, staff);
  const fieldSize = Math.max(2, intOr(body.field_size, finishes.length, 2, 2000));

  const rowsToInsert = [];
  const seenKeys = new Set();
  finishes.forEach((item, idx) => {
    const raw = typeof item === 'string' ? { player_name: item, finish_position: idx + 1 } : (item || {});
    const p = playerFromBody(raw);
    if (!p) return;
    const resolvedKey = resolvePlayerAlias(p.player_key, cfg.player_aliases);
    if (seenKeys.has(resolvedKey)) return;
    seenKeys.add(resolvedKey);

    const pos = intOr(raw.finish_position ?? (idx + 1), idx + 1, 1, 2000);
    const kos = intOr(raw.knockouts, 0, 0, 500);
    const leaderKos = intOr(raw.leader_knockouts, 0, 0, 10);
    const earnings = Math.max(0, moneyOr(raw.earnings, 0));
    const cashed = Boolean(raw.cashed || earnings > 0);
    const earlyBird = Boolean(raw.early_bird);

    const pts = calculateEventPoints(
      {
        finish_position: pos,
        knockouts: kos,
        leader_knockouts: leaderKos,
        cashed,
        earnings,
        early_bird: earlyBird,
        entries: 1,
      },
      cfg,
      { fieldSize, buyin, multiplier: mult }
    );

    rowsToInsert.push({
      league_id: league.id,
      venue_id: venueId,
      player_key: resolvedKey,
      player_id: resolvedKey.startsWith('p:') ? resolvedKey.slice(2) : p.player_id,
      member_id: resolvedKey.startsWith('m:') ? resolvedKey.slice(2) : p.member_id,
      player_name: p.player_name || resolvedKey,
      adjustment_type: 'offline_event',
      points_delta: pts,
      events_delta: 1,
      wins_delta: pos === 1 ? 1 : 0,
      cashes_delta: cashed ? 1 : 0,
      earnings_delta: earnings,
      knockouts_delta: kos,
      reason: `[Offline Event${eventDate ? ` ${eventDate}` : ''}] ${label}: #${pos}${kos ? `, ${kos} KO` : ''}${mult !== 1 ? `, ${mult}x` : ''}`.slice(0, 300),
      staff_id: staffUuid(staff),
      staff_name: staffName(staff),
    });
  });

  if (!rowsToInsert.length) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'No Valid Player Finishes Found');
  }

  const sb = getSupabase();
  for (let i = 0; i < rowsToInsert.length; i += 500) {
    const { error } = await sb.from('commander_league_adjustments').insert(rowsToInsert.slice(i, i + 500));
    if (error) throw error;
  }

  const totalPoints = rowsToInsert.reduce((sum, r) => sum + (Number(r.points_delta) || 0), 0);
  await writeLeagueAudit(
    sb,
    league,
    staff,
    'offline_event_logged',
    `Offline event logged (${label}): ${rowsToInsert.length} players, ${totalPoints} total pts`,
    { event_label: label, event_date: eventDate || null, players: rowsToInsert.length, total_points: totalPoints, multiplier: mult }
  );
  return rebuildAndReply(res, league, { logged: rowsToInsert.length, total_points: totalPoints });
}

/**
 * 1-click publish of current Top-5 standings recap to the venue's linked
 * Smarter.Poker social feed (with redacted public names and RG check).
 */
async function actPublishSocialRecap(req, res, league, staff) {
  if (!requireRole(res, staff, LEAGUE_SUPERVISOR_ROLES, 'Publishing League Social Recap')) return;
  const cfg = parseLeagueConfig(league.scoring_system);
  if (cfg.practice) return sendError(res, 409, 'PRACTICE_LEAGUE', 'A Practice League Cannot Publish To The Public Feed');
  const sb = getSupabase();
  const board = await loadLeagueBoard(sb, league, { sync: false });
  if (board.summary.exclusion_check_failed) {
    return sendError(res, 503, 'EXCLUSION_CHECK_UNAVAILABLE', 'Self-Exclusion Check Is Unavailable. Try Again Shortly');
  }
  if (!board.standings.length) {
    return sendError(res, 409, 'NO_STANDINGS', 'No Standings Available To Publish Yet');
  }
  const venueId = leagueHomeVenue(league, staff);
  const result = await publishVenueSocialEvent(sb, {
    venueId,
    eventType: 'league_recap',
    data: {
      league_id: league.id,
      league_name: league.name,
      season: league.season || '',
      week: board.summary.total_events,
      events_held: board.summary.total_events,
      planned_events: board.summary.planned_events,
      prize_pool: board.summary.prize_pool,
      cut_line_rank: board.summary.cut_line_rank,
      leaders: board.standings.slice(0, 5),
      standings: board.standings.slice(0, 5),
      sponsor_name: cfg.sponsor?.name || '',
    },
  });
  if (result.published) {
    await writeLeagueAudit(
      sb,
      league,
      staff,
      'social_recap_published',
      `Published standings recap to venue social page${result.deduplicated ? ' (already posted for this week)' : ''}`,
      { post_id: result.post_id || null, page_slug: result.page_slug || null, deduplicated: Boolean(result.deduplicated) }
    );
  }
  return res.status(200).json({ success: true, data: result });
}

/**
 * Send League-Night reminders to eligible active league players with app
 * accounts for the next scheduled tournament (RG self-exclusion fail-closed).
 */
async function actSendReminders(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_SUPERVISOR_ROLES, 'Sending League Reminders')) return;
  const cfg = parseLeagueConfig(league.scoring_system);
  if (cfg.practice) return sendError(res, 409, 'PRACTICE_LEAGUE', 'A Practice League Sends No Player Reminders');
  const sb = getSupabase();
  const venueId = leagueHomeVenue(league, staff);
  let target = null;
  if (body.tournament_id && UUID_RE.test(String(body.tournament_id))) {
    const { data, error } = await sb
      .from('commander_tournaments')
      .select('id, name, scheduled_start, status, settings, venue_id')
      .eq('id', String(body.tournament_id))
      .eq('venue_id', venueId)
      .maybeSingle();
    if (error) throw error;
    target = data;
  } else {
    const { data: upcomingList, error } = await sb
      .from('commander_tournaments')
      .select('id, name, scheduled_start, status, settings, venue_id')
      .eq('venue_id', venueId)
      .in('status', ['scheduled', 'registration'])
      .gte('scheduled_start', new Date().toISOString())
      .order('scheduled_start', { ascending: true })
      .limit(50);
    if (error) throw error;
    const rows = upcomingList || [];
    target = rows.find(t => Array.isArray(t.settings?.league_ids) && t.settings.league_ids.map(String).includes(String(league.id))) || null;
  }
  if (!target) {
    return sendError(res, 404, 'NO_UPCOMING_EVENT', 'Schedule An Upcoming Tournament Before Sending League-Night Reminders');
  }
  const out = await sendLeagueNightReminders(sb, league, target);
  await writeLeagueAudit(
    sb,
    league,
    staff,
    'reminders_sent',
    `Sent ${out.sent} league-night reminder${out.sent === 1 ? '' : 's'} for ${target.name}`,
    { tournament_id: target.id, sent: out.sent }
  );
  return res.status(200).json({
    success: true,
    data: { sent: out.sent, tournament_id: target.id, tournament_name: target.name },
  });
}

/**
 * 1-Click Launch TOC Finale From Qualified Roster: creates the Finale tournament,
 * pre-registers every qualified player with their exact starting chip stack
 * (base + earned league bonus chips), and queues seat/bonus-chip vouchers to
 * the venue Print Station.
 */
async function actLaunchTocFinale(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_MANAGER_ROLES, 'Launching The TOC Finale')) return;
  const sb = getSupabase();
  const cfg = parseLeagueConfig(league.scoring_system);
  const board = await loadLeagueBoard(sb, league, { sync: false, limit: 2000, includeIntegrity: false });
  if (board?.summary?.exclusion_check_failed) {
    return sendError(res, 503, 'RG_CHECK_UNAVAILABLE', 'Self-Exclusion Check Unavailable. Cannot Launch TOC Finale');
  }
  const qualifiers = (board?.standings || []).filter((s) => s.qualified || s.wildcard_seat);
  if (!qualifiers.length) {
    return sendError(res, 400, 'NO_QUALIFIERS', 'No Qualified Players Found To Launch The TOC Finale');
  }
  const venueId = leagueHomeVenue(league, staff);
  const name = cleanText(body.name, 120) || cfg.championship_name || `${league.name} TOC Finale`;
  const scheduledStart = body.scheduled_start && !Number.isNaN(new Date(body.scheduled_start).getTime())
    ? new Date(body.scheduled_start).toISOString()
    : new Date(Date.now() + 7 * 86400 * 1000).toISOString();
  const buyinAmount = Math.max(0, Number(body.buyin_amount) || 0);

  const { data: tournament, error: tErr } = await sb
    .from('commander_tournaments')
    .insert({
      venue_id: venueId,
      name,
      // The format (what the CHECK allows). The game goes in variant, as the
      // season schedule generator writes it.
      tournament_type: 'freezeout',
      variant: cfg.game_variant,
      buyin_amount: buyinAmount,
      buyin_fee: 0,
      starting_chips: cfg.championship_base_stack || 20000,
      scheduled_start: scheduledStart,
      status: 'scheduled',
      guaranteed_pool: board?.summary?.prize_pool || Number(league.prize_pool) || 0,
      settings: {
        league_ids: [league.id],
        is_toc_finale: true,
        source_league_id: league.id,
        game_variant: cfg.game_variant,
      },
    })
    .select('id, name, scheduled_start')
    .maybeSingle();
  if (tErr) throw tErr;
  if (!tournament) throw new Error('Failed To Create TOC Finale Tournament');

  const entryRows = qualifiers.map((q) => ({
    tournament_id: tournament.id,
    player_id: q.player_id || null,
    player_name: q.player_name || 'Qualifier',
    status: 'registered',
    current_chips: Number(q.championship_chips) || Number(cfg.championship_base_stack) || 20000,
    metadata: {
      member_id: q.member_id || null,
      league_rank: q.rank,
      league_points: q.points,
      division: q.division || 'championship',
      wildcard_seat: Boolean(q.wildcard_seat),
    },
  }));
  const { error: eErr } = await sb.from('commander_tournament_entries').insert(entryRows);
  if (eErr) throw eErr;

  // Vouchers are 'custom' jobs: the job_type CHECK has no voucher type, and the
  // Print Station prints a custom job by its receipt_kind.
  const { timeZone } = await fetchVenueBusinessContext(sb, venueId);
  const startsLabel = new Date(tournament.scheduled_start || scheduledStart)
    .toLocaleString('en-US', { timeZone: timeZone || 'America/Chicago', dateStyle: 'medium', timeStyle: 'short' });
  const voucherJobs = qualifiers.map((q) => {
    const playerName = q.player_name || 'Qualifier';
    const chips = Number(q.championship_chips) || Number(cfg.championship_base_stack) || 20000;
    return {
      venue_id: venueId,
      tournament_id: tournament.id,
      job_type: 'custom',
      status: 'queued',
      source: 'toc_seat_voucher',
      title: `TOC Seat Voucher: ${playerName}`,
      receipt_count: 1,
      created_by: staffUuid(staff),
      payload: {
        receipts: [{
          receipt_kind: 'cashier_receipt',
          voucher_kind: 'toc_seat_voucher',
          venueName: staff?.venue_name || 'Club Commander',
          title: 'TOC Finale Seat Voucher',
          subtitle: league.name,
          lines: [
            { label: 'Player', value: playerName },
            { label: 'Event', value: tournament.name },
            { label: 'Starts', value: startsLabel },
            { label: 'League Rank', value: String(q.rank ?? '') },
            { label: 'League Points', value: String(q.points ?? '') },
          ],
          total: `${chips.toLocaleString('en-US')} Chips`,
          footer: ['Present This Voucher At Registration', 'Smarter.Poker Club Commander'],
        }],
      },
    };
  });
  // The finale and its entries are saved by now, so a printing fault is
  // reported in the answer instead of failing the launch.
  const { error: printErr } = await sb.from('commander_print_jobs').insert(voucherJobs);
  if (printErr) console.error('[leagues/season] TOC vouchers were not queued:', printErr.message || printErr);
  const printJobsQueued = printErr ? 0 : voucherJobs.length;

  await writeLeagueAudit(
    sb,
    league,
    staff,
    'toc_finale_launched',
    `Launched TOC Finale "${tournament.name}" with ${qualifiers.length} qualifiers`,
    { tournament_id: tournament.id, registered_count: qualifiers.length, print_jobs_queued: printJobsQueued }
  );

  return res.status(201).json({
    success: true,
    data: {
      tournament_id: tournament.id,
      tournament_name: tournament.name,
      registered_count: qualifiers.length,
      print_jobs_queued: printJobsQueued,
      print_error: printErr ? 'Seat Vouchers Were Not Sent To The Print Station' : null,
    },
  });
}

/**
 * 1-Click Roll Over To Next Season: clones rules/payout/sponsor into Season N+1,
 * shifts dates forward, optionally carries returning roster/teams, and tags the
 * Defending Champion on the new season.
 */
async function actRolloverSeason(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_MANAGER_ROLES, 'Rolling Over A Season')) return;
  const sb = getSupabase();
  const cfg = parseLeagueConfig(league.scoring_system);
  const board = await loadLeagueBoard(sb, league, { sync: false, limit: 100, includeIntegrity: false });
  const champ = board?.standings?.[0] || null;
  const shiftDays = Math.max(7, Math.min(365, Number(body.shift_days) || 90));
  const baseStart = league.season_end ? new Date(league.season_end) : new Date();
  const nextStart = addDaysIso(Number.isNaN(baseStart.getTime()) ? new Date() : baseStart, 1);
  const nextEnd = addDaysIso(new Date(`${nextStart}T12:00:00Z`), shiftDays);

  const nextSeasonLabel = cleanText(body.season, 80) || `${league.season ? `${league.season} ` : ''}Next`;
  const nextName = cleanText(body.name, 120) || `${league.name} (${nextSeasonLabel})`;
  const baseRules = rulesWithSeasonState(cfg, null);
  const nextScoring = sanitizeScoringSystemInput({
    ...baseRules,
    rules_locked: false,
    defending_champion_key: body.tag_defending_champion !== false && champ?.player_key ? champ.player_key : null,
  });

  const { data: created, error: cErr } = await sb
    .from('commander_leagues')
    .insert({
      venue_id: leagueHomeVenue(league, staff),
      venues: league.venues || [leagueHomeVenue(league, staff)],
      name: nextName,
      description: league.description || '',
      season: nextSeasonLabel,
      season_start: nextStart,
      season_end: nextEnd,
      start_date: nextStart,
      end_date: nextEnd,
      prize_pool: Number(league.prize_pool) || 0,
      scoring_system: nextScoring,
      status: 'active',
    })
    .select('id, name, season, season_start, season_end')
    .maybeSingle();
  if (cErr) throw cErr;
  if (!created) throw new Error('Failed To Create Next Season League');

  let carriedMembers = 0;
  if (body.carry_roster !== false) {
    const venueIds = [...new Set([league.venue_id, ...(Array.isArray(league.venues) ? league.venues : [])]
      .filter((v) => v !== null && v !== undefined)
      .map(Number)
      .filter((n) => Number.isFinite(n) && n > 0))];
    const excludedSet = new Set();
    try {
      for (const vid of venueIds) {
        for (const id of normalizeExcludedIdsSet(await getExcludedPlayerIdsForVenue(sb, vid))) {
          excludedSet.add(id);
        }
      }
    } catch {
      return sendError(res, 503, 'RG_CHECK_UNAVAILABLE', 'Self-Exclusion Check Unavailable. Cannot Carry Over Roster');
    }
    const { rows: oldMembers } = await readAllPages(
      () => sb.from('commander_league_memberships')
        .select('player_key, player_id, member_id, player_name, team_name, enrolled')
        .eq('league_id', league.id)
        .eq('enrolled', true),
      { maxRows: 2000 }
    );
    const eligibleMembers = oldMembers.filter((m) => {
      if (m.player_id && excludedSet.has(String(m.player_id))) return false;
      if (m.member_id && excludedSet.has(String(m.member_id))) return false;
      return true;
    });
    if (eligibleMembers.length) {
      const carryRows = eligibleMembers.map((m) => ({
        league_id: created.id,
        venue_id: leagueHomeVenue(league, staff),
        player_key: m.player_key,
        player_id: m.player_id || null,
        member_id: m.member_id || null,
        player_name: m.player_name || 'Player',
        team_name: m.team_name || null,
        enrolled: true,
        dues_paid: false,
        dues_amount: 0,
      }));
      const { error: mErr } = await sb.from('commander_league_memberships').insert(carryRows);
      if (mErr) throw mErr;
      carriedMembers = carryRows.length;
    }
  }

  await writeLeagueAudit(
    sb,
    league,
    staff,
    'season_rolled_over',
    `Rolled over into "${created.name}" (${carriedMembers} roster members carried)`,
    { new_league_id: created.id, carried_members: carriedMembers, defending_champion: champ?.player_name || null }
  );

  return res.status(201).json({
    success: true,
    data: {
      new_league_id: created.id,
      name: created.name,
      season: created.season,
      season_start: created.season_start,
      season_end: created.season_end,
      carried_members: carriedMembers,
      defending_champion: body.tag_defending_champion !== false ? (champ?.player_name || null) : null,
    },
  });
}

/**
 * Mid-Season CSV Bulk Importer (dry_run preview + commit).
 */
async function actImportCsv(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_SUPERVISOR_ROLES, 'Importing CSV Standings')) return;
  const csvText = String(body.csv_text || '').trim();
  if (!csvText) return sendError(res, 400, 'VALIDATION_ERROR', 'Paste CSV Rows Before Importing');
  const sb = getSupabase();
  const homeVenue = leagueHomeVenue(league, staff);
  if (body.source_venue_id !== undefined && body.source_venue_id !== null && body.source_venue_id !== '') {
    const shared = await verifySharedVenueOperator(sb, homeVenue, body.source_venue_id);
    if (!shared.ok) return sendError(res, shared.error.status, shared.error.code, shared.error.message);
  }
  if (body.source_league_id && UUID_RE.test(String(body.source_league_id))) {
    const { data: srcLg, error: srcErr } = await sb
      .from('commander_leagues')
      .select('id, venue_id, venues')
      .eq('id', String(body.source_league_id))
      .maybeSingle();
    if (srcErr) throw srcErr;
    if (!srcLg) return sendError(res, 404, 'NOT_FOUND', 'Source League Not Found');
    const srcVenue = srcLg.venue_id ?? (Array.isArray(srcLg.venues) ? Number(srcLg.venues[0]) : null);
    const shared = await verifySharedVenueOperator(sb, homeVenue, srcVenue);
    if (!shared.ok) return sendError(res, shared.error.status, shared.error.code, shared.error.message);
  }
  const board = await loadLeagueBoard(sb, league, { sync: false, limit: 2000, includeIntegrity: false });
  const parsed = parseLeagueCsvImport(csvText, board?.standings || []);
  if (body.dry_run !== false) {
    return res.status(200).json({ success: true, data: { ...parsed, dry_run: true, imported_count: 0 } });
  }
  if (!parsed.preview_rows.length) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'No Valid CSV Rows Found To Import');
  }
  const venueId = leagueHomeVenue(league, staff);
  const rows = parsed.preview_rows.map((r) => ({
    league_id: league.id,
    venue_id: venueId,
    player_key: r.player_key,
    player_name: r.player_name,
    adjustment_type: 'import',
    points_delta: r.points,
    events_delta: r.events_played,
    wins_delta: r.wins,
    cashes_delta: r.cashes,
    earnings_delta: 0,
    knockouts_delta: 0,
    reason: 'Mid-season CSV import',
    staff_id: staffUuid(staff),
    staff_name: staffName(staff),
  }));
  const { error: insErr } = await sb.from('commander_league_adjustments').insert(rows);
  if (insErr) throw insErr;
  await writeLeagueAudit(
    sb,
    league,
    staff,
    'import_csv',
    `Imported ${rows.length} CSV player row${rows.length === 1 ? '' : 's'} (${parsed.matched_count} matched, ${parsed.new_count} new)`,
    { imported_count: rows.length, matched_count: parsed.matched_count, new_count: parsed.new_count }
  );
  return rebuildAndReply(res, league, { ...parsed, dry_run: false, imported_count: rows.length });
}

/**
 * 1-Click Merge Duplicate Alias from Integrity Guardrails (delegates to actMerge).
 */
async function actMergeDuplicateAlias(req, res, league, staff, body) {
  const sourceKey = String(body.source_key || '');
  const targetKey = String(body.target_key || '');
  return actMerge(req, res, league, staff, { to_key: targetKey, from_keys: [sourceKey], to_name: body.target_name });
}

/**
 * 1-Tap Approve/Reject Team Captain Roster Request (normalized table + legacy JSONB fallback).
 */
async function actReviewRosterRequest(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_SUPERVISOR_ROLES, 'Reviewing Roster Requests')) return;
  const requestId = String(body.request_id || '').trim();
  const { decision } = body;
  if (!requestId || !['approved', 'rejected'].includes(decision)) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Request Id And Decision (approved Or rejected) Required');
  }
  const sb = getSupabase();
  const cfg = parseLeagueConfig(league.scoring_system);
  const reviewNote = cleanText(body.review_note, 200) || null;
  const reviewedAt = new Date().toISOString();
  const reviewer = staffName(staff);

  let dbRow = null;
  let legacyIdx = -1;
  let rawSystem = null;
  let existingLegacy = [];

  if (UUID_RE.test(requestId)) {
    const { data: foundRow, error: selErr } = await sb
      .from('commander_league_roster_requests')
      .select('*')
      .eq('id', requestId)
      .eq('league_id', league.id)
      .maybeSingle();
    if (selErr) throw selErr;
    dbRow = foundRow || null;
  }

  if (!dbRow) {
    rawSystem = typeof league.scoring_system === 'object' && league.scoring_system
      ? league.scoring_system
      : sanitizeScoringSystemInput(league.scoring_system);
    existingLegacy = Array.isArray(rawSystem.roster_requests) ? rawSystem.roster_requests : [];
    legacyIdx = existingLegacy.findIndex((r) => String(r.id) === requestId);
    if (legacyIdx === -1) return sendError(res, 404, 'NOT_FOUND', 'Roster Request Not Found');
  }

  const candidateReq = dbRow || existingLegacy[legacyIdx];
  if (
    decision === 'approved'
    && candidateReq?.team_name
    && candidateReq?.target_player_name
    && candidateReq?.request_type !== 'remove_player'
    && Number(cfg.team_max_size) > 0
  ) {
    const pKey = nameKey(candidateReq.target_player_name);
    const exceptKey = candidateReq.request_type === 'substitute_player' && candidateReq.replacing_player_name
      ? nameKey(candidateReq.replacing_player_name)
      : pKey;
    if (await teamIsFull(league, candidateReq.team_name, exceptKey, cfg.team_max_size)) {
      return sendError(res, 409, 'TEAM_FULL', `${candidateReq.team_name} Already Has ${cfg.team_max_size} Players`);
    }
  }

  let updatedReq = null;
  if (dbRow) {
    const { data: updRow, error: updErr } = await sb
      .from('commander_league_roster_requests')
      .update({
        status: decision,
        review_note: reviewNote,
        reviewed_by_staff_id: staffUuid(staff),
        reviewed_at: reviewedAt,
      })
      .eq('id', requestId)
      .eq('league_id', league.id)
      .select('*')
      .maybeSingle();
    if (updErr) throw updErr;
    updatedReq = updRow || { ...dbRow, status: decision, review_note: reviewNote, reviewed_by_staff_id: staffUuid(staff), reviewed_at: reviewedAt };
  } else {
    updatedReq = {
      ...existingLegacy[legacyIdx],
      status: decision,
      review_note: reviewNote,
      reviewed_by_staff: reviewer,
      reviewed_at: reviewedAt,
    };
    const nextList = [...existingLegacy];
    nextList[legacyIdx] = updatedReq;

    const { error: upErr } = await sb
      .from('commander_leagues')
      .update({ scoring_system: sanitizeScoringSystemInput({ ...rawSystem, roster_requests: nextList }) })
      .eq('id', league.id);
    if (upErr) throw upErr;
  }

  if (decision === 'approved' && updatedReq.team_name && updatedReq.target_player_name) {
    const pKey = nameKey(updatedReq.target_player_name);
    if (updatedReq.request_type === 'remove_player') {
      const { error: rmErr } = await sb.from('commander_league_memberships')
        .update({ team_name: null, updated_at: reviewedAt })
        .eq('league_id', league.id)
        .eq('player_key', pKey);
      if (rmErr) throw rmErr;
    } else {
      const { error: upsErr } = await sb.from('commander_league_memberships').upsert({
        league_id: league.id,
        venue_id: leagueHomeVenue(league, staff),
        player_key: pKey,
        player_name: updatedReq.target_player_name,
        team_name: updatedReq.team_name,
        enrolled: true,
        updated_at: reviewedAt,
      }, { onConflict: 'league_id,player_key' });
      if (upsErr) throw upsErr;

      // On substitution, remove the outgoing player from the team
      if (updatedReq.request_type === 'substitute_player' && updatedReq.replacing_player_name) {
        const outKey = nameKey(updatedReq.replacing_player_name);
        const { error: subRmErr } = await sb.from('commander_league_memberships')
          .update({ team_name: null, updated_at: reviewedAt })
          .eq('league_id', league.id)
          .eq('player_key', outKey);
        if (subRmErr) throw subRmErr;
      }
    }
  }

  await writeLeagueAudit(
    sb,
    league,
    staff,
    'roster_request_reviewed',
    `${decision === 'approved' ? 'Approved' : 'Rejected'} team "${updatedReq.team_name}" roster request for ${updatedReq.target_player_name}`,
    { request_id: requestId, decision, team_name: updatedReq.team_name }
  );

  invalidateLeagueBoardCache(league.id);
  await invalidateDbBoardSnapshot(sb, league.id);
  return res.status(200).json({ success: true, data: updatedReq });
}

/**
 * Segmented League Broadcast Composer (Phase 7).
 * Segments: all_active | bubble | unpaid_dues | qualifiers.
 * Enforces fail-closed RG self-exclusion, player notification prefs, and quiet hours.
 */
async function actSendSegmentedBroadcast(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_SUPERVISOR_ROLES, 'Sending Segmented League Broadcasts')) return;
  const validSegments = new Set(['all_active', 'bubble', 'unpaid_dues', 'qualifiers']);
  const segment = validSegments.has(String(body.segment || '').trim()) ? String(body.segment).trim() : 'all_active';
  const title = cleanText(body.title, 80) || `${league.name} Update`;
  const message = cleanText(body.message, 320);
  const dryRun = Boolean(body.dry_run);
  if (!message) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Broadcast Message Is Required');
  }

  const sb = getSupabase();
  const venueId = leagueHomeVenue(league, staff);
  const allVenueIds = [...new Set([venueId, league.venue_id, ...(Array.isArray(league.venues) ? league.venues : [])]
    .filter((v) => v !== null && v !== undefined)
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0))];
  const excludedUserIds = new Set();
  try {
    for (const vid of allVenueIds) {
      for (const id of normalizeExcludedIdsSet(await getExcludedPlayerIdsForVenue(sb, vid))) {
        excludedUserIds.add(id);
      }
    }
  } catch {
    return sendError(res, 503, 'RG_CHECK_UNAVAILABLE', 'Self-Exclusion Check Unavailable. Broadcast Halted');
  }

  const [board, { rows: prefRows }] = await Promise.all([
    loadLeagueBoard(sb, league, { sync: false, limit: 1000, includeIntegrity: false }),
    readAllPages(
      () => sb.from('commander_league_notification_prefs')
        .select('user_id, reminders_enabled, cutline_alerts_enabled, dispute_updates_enabled, quiet_hours_start, quiet_hours_end')
        .eq('league_id', league.id),
      { maxRows: 5000 }
    ),
  ]);
  if (board?.summary?.exclusion_check_failed) {
    return sendError(res, 503, 'RG_CHECK_UNAVAILABLE', 'Self-Exclusion Check Unavailable. Broadcast Halted');
  }

  const prefsByUserId = new Map((prefRows || []).map((r) => [String(r.user_id), r]));
  const { timeZone } = await fetchVenueBusinessContext(sb, venueId);
  let nowMinutes = 12 * 60;
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: timeZone || 'America/Chicago', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date());
    const hh = Number(parts.find((p) => p.type === 'hour')?.value || 12);
    const mm = Number(parts.find((p) => p.type === 'minute')?.value || 0);
    nowMinutes = (hh % 24) * 60 + mm;
  } catch {
    nowMinutes = 12 * 60;
  }

  const selection = selectBroadcastSegment({
    segment,
    standings: board?.standings || [],
    memberships: board?.memberships || [],
    prefsByUserId,
    excludedUserIds,
    cutLineRank: board?.summary?.cut_line_rank,
    nowMinutes,
  });

  if (dryRun) {
    return res.status(200).json({
      success: true,
      data: {
        dry_run: true,
        segment,
        eligible_count: selection.eligible.length,
        skipped_excluded: selection.skipped_excluded,
        skipped_opt_out: selection.skipped_opt_out,
        skipped_quiet_hours: selection.skipped_quiet_hours,
        sample_recipients: selection.eligible.slice(0, 10),
      },
    });
  }

  // Re-verify self-exclusion fail-closed and load player push preferences immediately before dispatch
  let liveExcluded = new Set();
  try {
    liveExcluded = normalizeExcludedIdsSet(await getExcludedPlayerIdsForVenue(sb, venueId));
  } catch {
    return sendError(res, 503, 'EXCLUSION_CHECK_UNAVAILABLE', 'Could Not Verify Responsible Gaming Exclusions');
  }
  const eligibleIds = selection.eligible.map((r) => r.user_id).filter(Boolean);
  let prefsMap = new Map();
  try {
    prefsMap = await loadEffectivePlayerNotificationPrefs(sb, venueId, eligibleIds);
  } catch {
    prefsMap = new Map();
  }

  let sentCount = 0;
  let pushCount = 0;
  const nowIso = new Date().toISOString();
  for (const recipient of selection.eligible) {
    if (!recipient?.user_id || liveExcluded.has(String(recipient.user_id)) || liveExcluded.has(`p:${recipient.user_id}`)) {
      continue;
    }
    const playerPrefs = prefsMap.get(String(recipient.user_id)) || null;
    if (playerPrefs && isChannelNotificationOptedOut(playerPrefs, 'in_app', 'custom')) {
      continue;
    }
    let delivered = false;
    const { error: notifErr } = await sb.from('commander_notifications').insert({
      venue_id: venueId,
      player_id: recipient.user_id,
      notification_type: 'custom',
      channel: 'in_app',
      status: 'sent',
      title,
      message,
      sent_at: nowIso,
      metadata: {
        league_id: league.id,
        segment,
        alert_type: 'segmented_broadcast',
        url: `/hub/commander/leagues/${league.id}`,
      },
    });
    if (!notifErr) {
      delivered = true;
    } else {
      console.warn('[leagues/season] segmented broadcast in-app insert warning:', notifErr.message || notifErr);
    }
    if (!playerPrefs || isPushNotificationAllowed(playerPrefs)) {
      try {
        const pushRes = await sendPushNotification({
          externalUserIds: [recipient.user_id],
          title,
          message,
          url: `https://smarter.poker/hub/commander/leagues/${league.id}`,
          data: { league_id: league.id, segment },
        });
        if (pushRes?.success) {
          delivered = true;
          pushCount += 1;
        }
      } catch {
        // Non-blocking push delivery
      }
    }
    if (delivered) sentCount += 1;
  }

  await writeLeagueAudit(
    sb,
    league,
    staff,
    'segmented_broadcast_sent',
    `Sent "${segment}" broadcast to ${sentCount} player(s)`,
    {
      segment,
      title,
      eligible_count: selection.eligible.length,
      sent_count: sentCount,
      skipped_excluded: selection.skipped_excluded,
      skipped_opt_out: selection.skipped_opt_out,
      skipped_quiet_hours: selection.skipped_quiet_hours,
    }
  );

  return res.status(200).json({
    success: true,
    data: {
      dry_run: false,
      segment,
      sent: sentCount,
      sent_count: sentCount,
      eligible_count: selection.eligible.length,
      skipped_rg: selection.skipped_excluded,
      skipped_excluded: selection.skipped_excluded,
      skipped_opt_out: selection.skipped_opt_out,
      skipped_quiet_hours: selection.skipped_quiet_hours,
    },
  });
}

/**
 * Regional Circuit Commissioner: 1-Click Push Scoring Rules & Sponsor to All Feeders (Phase 7).
 */
async function actPushCircuitRules(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_MANAGER_ROLES, 'Pushing Regional Circuit Rules')) return;
  const sb = getSupabase();
  const pushScoring = body.push_scoring !== false;
  const pushSponsor = (body.include_sponsor ?? body.push_sponsor) !== false;

  const { data: feeders, error: fErr } = await sb
    .from('commander_leagues')
    .select('id, name, venue_id, venues, scoring_system')
    .eq('scoring_system->>parent_league_id', String(league.id))
    .neq('status', 'cancelled')
    .limit(100);
  if (fErr) throw fErr;

  if (!feeders || feeders.length === 0) {
    return res.status(200).json({ success: true, data: { updated_count: 0, feeders: [] } });
  }

  const homeVenue = leagueHomeVenue(league, staff);
  const candidateFeederVenues = [
    ...new Set(
      feeders
        .flatMap((f) => [f.venue_id, ...(Array.isArray(f.venues) ? f.venues : [])])
        .map(Number)
        .filter((n) => Number.isInteger(n) && n > 0)
    ),
  ];
  let allowedVenues;
  try {
    const operatorCheck = await sameOperatorVenueIds(sb, homeVenue, candidateFeederVenues);
    const authorizedList = Array.isArray(operatorCheck) ? operatorCheck : (operatorCheck?.authorized || []);
    allowedVenues = new Set(authorizedList);
  } catch {
    return sendError(res, 503, 'VENUE_OWNERSHIP_CHECK_UNAVAILABLE', 'Cross-Venue Ownership Verification Unavailable');
  }
  if (homeVenue) allowedVenues.add(Number(homeVenue));

  const unauthorizedFeeder = feeders.find((f) => {
    const fVenues = [f.venue_id, ...(Array.isArray(f.venues) ? f.venues : [])]
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0);
    return fVenues.length === 0 || fVenues.some((vid) => !allowedVenues.has(vid));
  });
  if (unauthorizedFeeder) {
    return sendError(
      res,
      403,
      'CROSS_VENUE_UNAUTHORIZED',
      'Cannot Push Regional Circuit Rules To Feeder Leagues At Unrelated Venues'
    );
  }

  const parentCfg = parseLeagueConfig(league.scoring_system);
  const updatedIds = [];
  const skippedLocked = [];

  for (const feeder of feeders) {
    const feederCfg = parseLeagueConfig(feeder.scoring_system);
    if (feederCfg.rules_locked) {
      skippedLocked.push({ id: feeder.id, name: feeder.name });
      continue;
    }
    const rawFeeder = typeof feeder.scoring_system === 'object' && feeder.scoring_system
      ? feeder.scoring_system
      : sanitizeScoringSystemInput(feeder.scoring_system);
    const nextFeeder = { ...rawFeeder };
    if (pushScoring) {
      nextFeeder.scoring_type = parentCfg.scoring_type;
      nextFeeder.points_table = parentCfg.points_table;
      nextFeeder.per_knockout = parentCfg.per_knockout;
      nextFeeder.attendance_bonus = parentCfg.attendance_bonus;
      nextFeeder.early_bird_bonus = parentCfg.early_bird_bonus;
      nextFeeder.best_n_events = parentCfg.best_n_events;
      nextFeeder.drop_lowest_n = parentCfg.drop_lowest_n;
      nextFeeder.tiebreakers = parentCfg.tiebreakers;
    }
    if (pushSponsor && parentCfg.sponsor?.name) {
      nextFeeder.sponsor = parentCfg.sponsor;
    }
    const { error: uErr } = await sb
      .from('commander_leagues')
      .update({ scoring_system: sanitizeScoringSystemInput(nextFeeder) })
      .eq('id', feeder.id);
    if (uErr) throw uErr;
    invalidateLeagueBoardCache(feeder.id);
    await invalidateDbBoardSnapshot(sb, feeder.id);
    updatedIds.push({ id: feeder.id, name: feeder.name });
  }

  await writeLeagueAudit(
    sb,
    league,
    staff,
    'circuit_rules_pushed',
    `Pushed circuit rules to ${updatedIds.length} feeder league(s)`,
    { push_scoring: pushScoring, push_sponsor: pushSponsor, feeder_ids: updatedIds.map((f) => f.id) }
  );

  return res.status(200).json({
    success: true,
    data: {
      updated_count: updatedIds.length,
      updated_feeders: updatedIds.length,
      feeder_names: updatedIds.map((f) => f.name),
      feeders: updatedIds,
      skipped_locked_feeders: skippedLocked,
    },
  });
}

/**
 * Timed Early-Bird Check-In Bonus Validator & Adjustment (Phase 7).
 */
async function actAwardEarlyBird(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_SUPERVISOR_ROLES, 'Awarding Early-Bird Bonus')) return;
  const p = playerFromBody(body);
  if (!p) return sendError(res, 400, 'VALIDATION_ERROR', 'Player Required');
  const tournamentId = String(body.tournament_id || '').trim();
  const checkInAt = body.check_in_at || new Date().toISOString();
  const rawCutoff = body.cutoff_minutes === undefined || body.cutoff_minutes === null || body.cutoff_minutes === ''
    ? 15
    : Number(body.cutoff_minutes);
  const cutoffMinutes = Number.isFinite(rawCutoff) ? Math.max(0, Math.min(180, rawCutoff)) : 15;
  const cfg = parseLeagueConfig(league.scoring_system);
  const bonusPoints = Math.max(1, intOr(body.points ?? cfg.early_bird_bonus, 5, 1, 500));

  const sb = getSupabase();
  const allowedVenues = [...new Set([leagueHomeVenue(league, staff), league.venue_id, ...(Array.isArray(league.venues) ? league.venues : [])]
    .filter((v) => v !== null && v !== undefined)
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0))];
  if (UUID_RE.test(tournamentId)) {
    const { data: tourn, error: tErr } = await sb
      .from('commander_tournaments')
      .select('id, name, venue_id, scheduled_start')
      .eq('id', tournamentId)
      .maybeSingle();
    if (tErr) throw tErr;
    if (!tourn || !allowedVenues.includes(Number(tourn.venue_id))) {
      return sendError(res, 404, 'NOT_FOUND', 'Tournament Not Found At This League Venue');
    }
    if (tourn.scheduled_start && !isWithinEarlyBirdWindow(checkInAt, tourn.scheduled_start, cutoffMinutes)) {
      return sendError(res, 400, 'EARLY_BIRD_EXPIRED', `Check-In Was After The ${cutoffMinutes}-Minute Early-Bird Cutoff`);
    }
    const tag = `[${tournamentId.slice(0, 8)}]`;
    const { data: dupAdj, error: dupErr } = await sb
      .from('commander_league_adjustments')
      .select('id')
      .eq('league_id', league.id)
      .eq('player_key', p.player_key)
      .ilike('reason', `%Early-Bird%${tag}%`)
      .limit(1)
      .maybeSingle();
    if (dupErr) throw dupErr;
    if (dupAdj) {
      return sendError(res, 409, 'EARLY_BIRD_ALREADY_AWARDED', 'Early-Bird Bonus Already Awarded For This Player And Event');
    }
  }

  const reason = `Early-Bird Check-In Bonus (${cutoffMinutes} Min Cutoff)${tournamentId ? ` [${tournamentId.slice(0, 8)}]` : ''}`;
  const { data: adj, error: insErr } = await sb
    .from('commander_league_adjustments')
    .insert({
      league_id: league.id,
      venue_id: leagueHomeVenue(league, staff),
      player_key: p.player_key,
      player_id: p.player_id,
      member_id: p.member_id,
      player_name: p.player_name || 'Player',
      adjustment_type: 'bonus',
      points_delta: bonusPoints,
      events_delta: 0,
      wins_delta: 0,
      cashes_delta: 0,
      earnings_delta: 0,
      knockouts_delta: 0,
      reason,
      staff_id: staffUuid(staff),
      staff_name: staffName(staff),
    })
    .select('id')
    .maybeSingle();
  if (insErr) throw insErr;

  await writeLeagueAudit(
    sb,
    league,
    staff,
    'early_bird_awarded',
    `Awarded +${bonusPoints} Early-Bird points to ${p.player_name || p.player_key}`,
    { adjustment_id: adj?.id || null, player_key: p.player_key, points: bonusPoints, tournament_id: tournamentId || null }
  );

  return rebuildAndReply(res, league, { adjustment_id: adj?.id || null, points_awarded: bonusPoints, player_key: p.player_key });
}

/**
 * Atomic Comp-Balance Dues Checkout (Phase 7).
 * Deducts season dues from `commander_members.comp_balance`, logs in
 * `commander_member_comp_log`, marks `commander_league_memberships.dues_paid = true`,
 * and records league audit receipt.
 */
async function actPayDuesComp(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_FINANCE_VIEW_ROLES, 'Collecting Comp-Balance League Dues')) return;
  const memberId = String(body.member_id || '').trim();
  if (!UUID_RE.test(memberId)) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Valid member_id Required');
  }
  const cfg = parseLeagueConfig(league.scoring_system);
  const amount = moneyOr(body.amount ?? cfg.season_dues, 0);
  if (amount <= 0) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Positive Dues Amount Required');
  }

  const sb = getSupabase();
  const venueId = leagueHomeVenue(league, staff);
  const { data: member, error: mErr } = await sb
    .from('commander_members')
    .select('id, venue_id, user_id, first_name, last_name, comp_balance, comp_lifetime_redeemed')
    .eq('id', memberId)
    .eq('venue_id', venueId)
    .maybeSingle();
  if (mErr) throw mErr;
  if (!member) return sendError(res, 404, 'NOT_FOUND', 'Member Not Found At This Venue');

  // Fail-closed RG self-exclusion check before accepting comp dues
  let excludedSet;
  try {
    excludedSet = normalizeExcludedIdsSet(await getExcludedPlayerIdsForVenue(sb, venueId));
  } catch {
    return sendError(res, 503, 'RG_CHECK_UNAVAILABLE', 'Self-Exclusion Check Unavailable');
  }
  if (excludedSet.has(String(member.id)) || (member.user_id && excludedSet.has(String(member.user_id)))) {
    return sendError(res, 403, 'SELF_EXCLUDED', 'Member Is Self-Excluded And Cannot Pay League Dues');
  }

  const playerKey = member.user_id ? `p:${member.user_id}` : `m:${member.id}`;
  const { data: existingMem, error: emErr } = await sb
    .from('commander_league_memberships')
    .select('id, dues_paid, dues_receipt_ref')
    .eq('league_id', league.id)
    .eq('player_key', playerKey)
    .maybeSingle();
  if (emErr) throw emErr;
  if (existingMem?.dues_paid) {
    return sendError(res, 409, 'DUES_ALREADY_PAID', 'Season Dues Have Already Been Paid For This Member');
  }

  const curBalance = Number(member.comp_balance) || 0;
  const fullName = [member.first_name, member.last_name].filter(Boolean).join(' ').trim() || 'Member';
  const nowIso = new Date().toISOString();
  const duesKey = `league_dues:${league.id}:${member.id}`;
  let receiptRef = `COMP-DUES-${league.id.slice(0, 6).toUpperCase()}-${Date.now().toString(36).toUpperCase()}`;
  let balanceAfter = Math.round((curBalance - amount) * 100) / 100;

  // Dues already on the comp ledger while the roster is unpaid (checked
  // above) mean an earlier attempt stopped part way. Finish it on that entry;
  // the comps are not taken twice.
  const { data: taken, error: takenErr } = await sb.from('commander_member_comp_log')
    .select('id, notes').eq('idempotency_key', duesKey).maybeSingle();
  if (takenErr) throw takenErr;
  if (taken) {
    const { data: voided, error: voidedErr } = await sb.from('commander_member_comp_log')
      .select('id').eq('venue_id', venueId).eq('type', 'void').like('notes', `VOID-REF:${taken.id} |%`).limit(1);
    if (voidedErr) throw voidedErr;
    if (voided?.length) return sendError(res, 409, 'DUES_VOIDED', 'This Dues Payment Was Voided. Collect The Dues At The Cage');
    receiptRef = taken.notes || receiptRef;
    balanceAfter = curBalance;
  } else {
    if (curBalance < amount) {
      return sendError(res, 409, 'INSUFFICIENT_COMP_BALANCE', `Insufficient Comp Balance ($${curBalance.toFixed(2)} Available, $${amount.toFixed(2)} Required)`);
    }
    const prevRedeemed = Number(member.comp_lifetime_redeemed) || 0;
    const nextRedeemed = Math.round((prevRedeemed + amount) * 100) / 100;

    // Optimistic concurrency guard: only deduct if comp_balance still matches
    const { data: updatedMember, error: balErr } = await sb
      .from('commander_members')
      .update({ comp_balance: balanceAfter, comp_lifetime_redeemed: nextRedeemed })
      .eq('id', member.id)
      .eq('venue_id', venueId)
      .eq('comp_balance', curBalance)
      .select('id, comp_balance')
      .maybeSingle();
    if (balErr) throw balErr;
    if (!updatedMember) {
      return sendError(res, 409, 'COMP_BALANCE_CONFLICT', 'Comp Balance Changed Concurrently. Retry Checkout');
    }

    const refundBalanceOnFailure = async () => {
      const { error: rbErr } = await sb
        .from('commander_members')
        .update({ comp_balance: curBalance, comp_lifetime_redeemed: prevRedeemed })
        .eq('id', member.id)
        .eq('venue_id', venueId)
        .eq('comp_balance', balanceAfter);
      if (rbErr) console.error('[leagues/season] CRITICAL comp refund rollback failed:', rbErr.message || rbErr);
    };

    const { error: logErr } = await sb.from('commander_member_comp_log').insert({
      member_id: member.id,
      venue_id: venueId,
      type: 'redeem',
      amount: -amount,
      balance_after: balanceAfter,
      comp_category: 'league_dues',
      reason: `League Season Dues: ${league.name}`,
      processed_by: staffUuid(staff),
      idempotency_key: duesKey,
      notes: receiptRef,
    });
    if (logErr) {
      await refundBalanceOnFailure();
      throw logErr;
    }
  }

  const { error: memErr } = await sb.from('commander_league_memberships').upsert(
    {
      league_id: league.id,
      venue_id: venueId,
      player_key: playerKey,
      player_id: member.user_id || null,
      member_id: member.id,
      player_name: fullName,
      enrolled: true,
      dues_paid: true,
      dues_amount: amount,
      dues_paid_at: nowIso,
      dues_receipt_ref: receiptRef,
      updated_at: nowIso,
    },
    { onConflict: 'league_id,player_key' }
  );
  // The deduction and its ledger entry stand together. Refunding only the
  // balance left an entry that blocked every retry; the retry finishes above.
  if (memErr) throw memErr;

  await writeLeagueAudit(
    sb,
    league,
    staff,
    'dues_paid_comp',
    `Collected $${amount.toFixed(2)} season dues via comp balance for ${fullName}`,
    { member_id: member.id, amount, balance_before: curBalance, balance_after: balanceAfter, receipt_ref: receiptRef }
  );

  invalidateLeagueBoardCache(league.id);
  await invalidateDbBoardSnapshot(sb, league.id);
  return res.status(200).json({
    success: true,
    data: {
      paid: true,
      member_id: member.id,
      player_key: playerKey,
      player_name: fullName,
      amount,
      balance_before: curBalance,
      balance_after: balanceAfter,
      remaining_comp_balance: balanceAfter,
      receipt_ref: receiptRef,
    },
  });
}

/**
 * Automatic Cash-Session Close Hybrid Points Hook (Phase 7).
 * Awards league points from a closed `commander_table_sessions` row based on
 * hours played (`cash_points_per_hour` or body override), idempotently per session.
 */
async function actSyncCashSession(req, res, league, staff, body) {
  if (!requireRole(res, staff, LEAGUE_SUPERVISOR_ROLES, 'Syncing Cash Session Points')) return;
  const sessionId = String(body.session_id || '').trim();
  if (!UUID_RE.test(sessionId)) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Valid session_id Required');
  }
  const sb = getSupabase();
  const venueId = leagueHomeVenue(league, staff);
  const { data: session, error: sErr } = await sb
    .from('commander_table_sessions')
    .select('id, venue_id, member_id, player_name, duration_minutes, status, ended_at')
    .eq('id', sessionId)
    .eq('venue_id', venueId)
    .maybeSingle();
  if (sErr) throw sErr;
  if (!session) return sendError(res, 404, 'NOT_FOUND', 'Table Session Not Found At This Venue');
  if (String(session.status || '').toLowerCase() !== 'ended' && !session.ended_at) {
    return sendError(res, 400, 'SESSION_NOT_ENDED', 'Cash Session Must Be Ended Before Syncing League Points');
  }

  const cfg = parseLeagueConfig(league.scoring_system);
  const ptsPerHour = Math.max(1, Number(body.points_per_hour ?? cfg.cash_points_per_hour ?? 5) || 5);
  const durationMin = Math.max(0, Number(session.duration_minutes) || 0);
  const hours = Math.round((durationMin / 60) * 100) / 100;
  const pointsAwarded = Math.round(hours * ptsPerHour);
  if (pointsAwarded <= 0) {
    return res.status(200).json({ success: true, data: { awarded: false, reason: 'Zero Billable Hours', hours, points_awarded: 0 } });
  }

  const dedupeReason = `Cash Session Hybrid Points [${session.id.slice(0, 8)}] (${hours}h x ${ptsPerHour}/hr)`;
  const { data: existingAdj, error: exErr } = await sb
    .from('commander_league_adjustments')
    .select('id')
    .eq('league_id', league.id)
    .ilike('reason', `%[${session.id.slice(0, 8)}]%`)
    .limit(1)
    .maybeSingle();
  if (exErr) throw exErr;
  if (existingAdj) {
    return res.status(200).json({ success: true, data: { awarded: false, already_synced: true, adjustment_id: existingAdj.id } });
  }

  const playerKey = session.member_id ? `m:${session.member_id}` : nameKey(session.player_name || 'Player');
  const { data: adj, error: insErr } = await sb
    .from('commander_league_adjustments')
    .insert({
      league_id: league.id,
      venue_id: leagueHomeVenue(league, staff),
      player_key: playerKey,
      member_id: session.member_id || null,
      player_name: session.player_name || 'Player',
      adjustment_type: 'cash_session',
      points_delta: pointsAwarded,
      events_delta: 0,
      wins_delta: 0,
      cashes_delta: 0,
      earnings_delta: 0,
      knockouts_delta: 0,
      reason: dedupeReason,
      staff_id: staffUuid(staff),
      staff_name: staffName(staff),
    })
    .select('id')
    .maybeSingle();
  if (insErr) throw insErr;

  await writeLeagueAudit(
    sb,
    league,
    staff,
    'cash_session_synced',
    `Awarded +${pointsAwarded} hybrid cash points to ${session.player_name || playerKey} (${hours}h)`,
    { session_id: session.id, adjustment_id: adj?.id || null, hours, points_awarded: pointsAwarded }
  );

  return rebuildAndReply(res, league, {
    awarded: true,
    session_id: session.id,
    adjustment_id: adj?.id || null,
    hours,
    points_awarded: pointsAwarded,
  });
}
