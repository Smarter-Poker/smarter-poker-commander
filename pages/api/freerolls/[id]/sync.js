/**
 * Automated Venue Qualification Sync API
 * POST /api/commander/freerolls/[id]/sync
 *
 * Syncs live venue sessions, player stats, tournament entries, high-hand winners,
 * or new/VIP members into commander_freeroll_qualifications with:
 *  - Fail-closed self-exclusion filtering via getExcludedPlayerIdsForVenue
 *  - Sister-venue pooling (bounded to max 20 integer venue IDs)
 *  - Windowed cash session aggregation with off-peak multiplier, table eligibility
 *    filtering, and anti-stalling audit flagging (with player_stats fallback)
 *  - Tournament points via Dr. Neau field-scaled / fixed finish + bounties
 *  - Consolation drawing raffle tickets for non-qualifiers
 *  - Full preservation of existing manually_added staff overrides
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import {
  getExcludedPlayerIdsForVenue,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../../src/lib/commander/selfExclusionGuard';
import {
  normalizeFreerollSettings,
  calculateCashHoursPoints,
  calculateTournamentPoints,
  evaluateQualification,
} from '../../../../src/lib/commander/freerollTemplates';
import {
  isWithinOffPeakWindow,
  detectAntiStallingFlag,
  computeConsolationTickets,
  computeProgressivePool,
} from '../../../../src/lib/commander/freerollOperations';
import { verifySameOperatorSisterVenues } from '../../../../src/lib/commander/freerollSecurity';
import { PLAYER_STATS_COLUMNS } from '../../../../src/lib/commander/rewardPointsRetirement';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/[id]/sync');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function sendError(res, status, code, message) {
  return res.status(status).json({
    success: false,
    error: { code, message },
  });
}

function sessionDurationMinutes(session) {
  const explicit = Number(session.total_time_minutes);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  if (session.check_in_at && session.check_out_at) {
    const diffMs = new Date(session.check_out_at).getTime() - new Date(session.check_in_at).getTime();
    if (Number.isFinite(diffMs) && diffMs > 0) return diffMs / 60000;
  }
  return 0;
}

function inferStakeTier(session) {
  const raw = String(session.metadata?.stakes || '').toLowerCase();
  if (/5\/10|10\/20|10\/25|25\/50/.test(raw)) return 'high';
  if (/2\/5|3\/5|5\/5/.test(raw)) return 'mid';
  return 'low';
}

async function fetchProfileNames(supabase, playerIds) {
  const nameById = new Map();
  const unique = Array.from(new Set(playerIds.filter(Boolean)));
  const chunkSize = 200;
  for (let i = 0; i < unique.length; i += chunkSize) {
    const slice = unique.slice(i, i + chunkSize);
    const { data: profiles, error: profilesErr } = await supabase
      .from('profiles')
      .select('id, display_name, full_name, username')
      .in('id', slice);
    if (profilesErr) throw profilesErr;
    for (const p of profiles || []) {
      nameById.set(p.id, p.display_name || p.full_name || p.username || 'Club Player');
    }
  }
  return nameById;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    if (req.method !== 'POST') {
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'POST allowed');
    }

    const guard = await guardStaff(req, res);
    if (!guard) return;
    if (denyUnlessRole(res, guard, SUPERVISOR_ROLES, 'Syncing Freeroll Qualifiers')) return;

    const freerollId = req.query.id;
    if (!freerollId) {
      return sendError(res, 400, 'MISSING_ID', 'Freeroll ID Required');
    }

    const supabase = getSupabase();
    const { data: freeroll, error: frErr } = await supabase
      .from('commander_freerolls')
      .select('*')
      .eq('id', freerollId)
      .maybeSingle();

    if (frErr) throw frErr;
    if (!freeroll) {
      return sendError(res, 404, 'NOT_FOUND', 'Freeroll Not Found');
    }
    if (denyCrossVenue(res, guard, freeroll, 'Freeroll')) return;

    const settings = normalizeFreerollSettings(freeroll.settings);
    const venueId = freeroll.venue_id;
    const rawSisterIds =
      settings.sister_venues?.enabled && Array.isArray(settings.sister_venues.venue_ids)
        ? settings.sister_venues.venue_ids
        : [];
    let targetVenueIds = [parseInt(venueId, 10)];
    if (rawSisterIds.length > 0) {
      try {
        const { authorized } = await verifySameOperatorSisterVenues(supabase, venueId, rawSisterIds);
        targetVenueIds = Array.from(new Set([parseInt(venueId, 10), ...authorized]));
      } catch (sisErr) {
        console.warn('[freerolls/sync] sister venue ownership check unavailable:', sisErr?.message || sisErr);
        return sendError(
          res,
          503,
          'OPERATOR_CHECK_UNAVAILABLE',
          'Sister Venue Ownership Verification Temporarily Unavailable'
        );
      }
    }
    const qType = freeroll.qualification_type || 'cash_hours';

    // Fail-closed self-exclusion lookup across primary + verified sister venues before syncing.
    let excludedSet;
    try {
      const excludedLists = await Promise.all(
        targetVenueIds.map((vid) => getExcludedPlayerIdsForVenue(supabase, vid))
      );
      excludedSet = new Set(excludedLists.flat().map((id) => String(id)));
    } catch (exErr) {
      console.warn('[freerolls/sync] self-exclusion lookup unavailable:', exErr?.message || exErr);
      return sendError(res, 503, 'EXCLUSION_CHECK_UNAVAILABLE', EXCLUSION_CHECK_UNAVAILABLE_MESSAGE);
    }

    // Load existing qualifications so manual entries, paid/awarded bonus chips, and active point redemptions are preserved.
    const existingByPlayer = new Map();
    const existingPageSize = 500;
    for (let from = 0; ; from += existingPageSize) {
      const { data: existingRows, error: exErr } = await supabase
        .from('commander_freeroll_qualifications')
        .select('id, player_id, manually_added, is_qualified, qualified_at, bonus_chips, dealer_addon_paid, early_bird_awarded, points_redeemed, points_refunded')
        .eq('freeroll_id', freerollId)
        .range(from, from + existingPageSize - 1);
      if (exErr) throw exErr;
      const list = existingRows || [];
      for (const r of list) {
        if (r.player_id) existingByPlayer.set(r.player_id, r);
      }
      if (list.length < existingPageSize) break;
    }

    // Gather candidate players from venue data sources based on qualification_type.
    const candidates = new Map();

    if (['cash_hours', 'tournament_points', 'hybrid', 'vip_tier', 'open'].includes(qType)) {
      const hasWindow = Boolean(freeroll.qualification_start || freeroll.qualification_end);
      let usedWindowSessions = false;

      if (hasWindow) {
        const sessions = [];
        const sessPageSize = 500;
        for (let from = 0; from < 5000; from += sessPageSize) {
          let sessQuery = supabase
            .from('commander_player_sessions')
            .select('id, venue_id, player_id, player_name, check_in_at, check_out_at, total_time_minutes, metadata')
            .in('venue_id', targetVenueIds)
            .range(from, from + sessPageSize - 1);

          if (freeroll.qualification_start) {
            sessQuery = sessQuery.gte('check_in_at', freeroll.qualification_start);
          }
          if (freeroll.qualification_end) {
            sessQuery = sessQuery.lte('check_in_at', freeroll.qualification_end);
          }

          const { data: sessPage, error: sessErr } = await sessQuery;
          if (sessErr) throw sessErr;
          const list = sessPage || [];
          sessions.push(...list);
          if (list.length < sessPageSize) break;
        }

        if (sessions.length > 0) {
          usedWindowSessions = true;
          const excludedTables = new Set(
            (settings.table_eligibility?.excluded_table_numbers || [])
              .map((n) => Number(n))
              .filter(Number.isFinite)
          );
          const excludePrivate = Boolean(settings.table_eligibility?.exclude_private_games);
          const byPlayer = new Map();

          for (const s of sessions) {
            if (!s.player_id) continue;
            const tblNum = s.metadata?.table_number;
            if (tblNum !== undefined && tblNum !== null && excludedTables.has(Number(tblNum))) {
              continue;
            }
            if (excludePrivate && s.metadata?.is_private) continue;

            const bucket = byPlayer.get(s.player_id) || {
              player_id: s.player_id,
              player_name: s.player_name || null,
              sessions: [],
              sessionDetails: [],
              totalMinutes: 0,
              offPeakMinutes: 0,
              stakePoints: 0,
            };
            const mins = sessionDurationMinutes(s);
            const isOffPeak = isWithinOffPeakWindow(s.check_in_at, settings.off_peak_schedule);
            bucket.sessions.push({
              total_time_minutes: mins,
              total_paused_minutes: Number(s.metadata?.total_paused_minutes) || 0,
            });
            bucket.totalMinutes += mins;
            if (isOffPeak) bucket.offPeakMinutes += mins;
            if (!bucket.player_name && s.player_name) bucket.player_name = s.player_name;

            const sessionPoints = calculateCashHoursPoints({
              hours: mins / 60,
              offPeakHours: isOffPeak ? mins / 60 : 0,
              stakeTier: inferStakeTier(s),
              offPeakMultiplier: settings.off_peak_multiplier || 1,
              config: settings.points_config,
            });
            bucket.stakePoints += sessionPoints;
            bucket.sessionDetails.push({
              check_in_at: s.check_in_at || null,
              check_out_at: s.check_out_at || null,
              minutes: Math.round(mins * 10) / 10,
              off_peak: Boolean(isOffPeak),
              table_number: tblNum !== undefined && tblNum !== null ? tblNum : null,
              stakes: s.metadata?.stakes ? String(s.metadata.stakes).slice(0, 40) : null,
              points: sessionPoints,
            });
            byPlayer.set(s.player_id, bucket);
          }

          const nameById = await fetchProfileNames(supabase, Array.from(byPlayer.keys()));

          for (const b of byPlayer.values()) {
            const hrs = Math.round((b.totalMinutes / 60) * 10) / 10;
            const auditFlag = settings.registration_rules?.anti_stalling_rule === false
              ? null
              : detectAntiStallingFlag(b.sessions);
            const sessionBreakdown = [...b.sessionDetails]
              .sort((a, z) => {
                const ta = a.check_in_at ? new Date(a.check_in_at).getTime() : 0;
                const tz = z.check_in_at ? new Date(z.check_in_at).getTime() : 0;
                return tz - ta;
              })
              .slice(0, 40);

            candidates.set(b.player_id, {
              player_id: b.player_id,
              player_name: b.player_name || nameById.get(b.player_id) || 'Club Player',
              hours_logged: hrs,
              points_earned: b.stakePoints,
              custom_value: null,
              audit_flag: auditFlag,
              session_breakdown: sessionBreakdown,
              is_vip: false,
            });
          }
        }
      }

      if (!usedWindowSessions) {
        const { data: statsRows, error: statsErr } = await supabase
          .from('commander_player_stats')
          .select(PLAYER_STATS_COLUMNS)
          .in('venue_id', targetVenueIds)
          .limit(500);
        if (statsErr) throw statsErr;

        const playerIds = (statsRows || []).map((s) => s.player_id).filter(Boolean);
        const nameById = await fetchProfileNames(supabase, playerIds);

        for (const s of statsRows || []) {
          if (!s.player_id) continue;
          if (qType === 'vip_tier' && !s.is_vip) continue;

          const hrs =
            freeroll.qualification_period === 'monthly'
              ? Number(s.hours_this_month ?? s.total_hours ?? 0)
              : freeroll.qualification_period === 'season' || freeroll.qualification_period === 'quarterly'
                ? Number(s.hours_this_year ?? s.total_hours ?? 0)
                : Number(s.hours_this_month ?? s.total_hours ?? 0);

          const cashPts = calculateCashHoursPoints({
            hours: hrs,
            offPeakMultiplier: settings.off_peak_multiplier || 1,
            config: settings.points_config,
          });
          const mttPts =
            (Number(s.tournaments_played) || 0) * Number(settings.points_config?.attendance_points ?? 10) +
            (Number(s.tournament_cashes) || 0) * Number(settings.points_config?.itm_bonus_points ?? 15) +
            (Number(s.tournament_wins) || 0) * Number(settings.points_config?.podium_bonus?.[0] ?? 50);

          const totalPoints =
            settings.points_config?.formula === 'cash_hours_weighted'
              ? cashPts
              : cashPts + mttPts;

          const prev = candidates.get(s.player_id);
          if (prev) {
            prev.hours_logged = Math.round((prev.hours_logged + hrs) * 10) / 10;
            prev.points_earned += totalPoints;
            prev.is_vip = prev.is_vip || Boolean(s.is_vip);
          } else {
            candidates.set(s.player_id, {
              player_id: s.player_id,
              player_name: nameById.get(s.player_id) || 'Club Player',
              hours_logged: Math.round(hrs * 10) / 10,
              points_earned: totalPoints,
              custom_value: qType === 'vip_tier' ? 'VIP Member' : null,
              audit_flag: null,
              is_vip: Boolean(s.is_vip),
            });
          }
        }
      }
    }

    // For tournament_points and hybrid, compute exact tournament points from
    // commander_tournament_entries matched with commander_tournaments in venue & window.
    if (qType === 'tournament_points' || qType === 'hybrid') {
      let tourneyQuery = supabase
        .from('commander_tournaments')
        .select('id, venue_id, buyin_amount, scheduled_start, status')
        .in('venue_id', targetVenueIds)
        .limit(500);

      if (freeroll.qualification_start) {
        tourneyQuery = tourneyQuery.gte('scheduled_start', freeroll.qualification_start);
      }
      if (freeroll.qualification_end) {
        tourneyQuery = tourneyQuery.lte('scheduled_start', freeroll.qualification_end);
      }

      const { data: tournaments, error: tErr } = await tourneyQuery;
      if (tErr) throw tErr;

      const tourneyById = new Map();
      for (const t of tournaments || []) {
        tourneyById.set(t.id, t);
      }
      const tourneyIds = Array.from(tourneyById.keys());

      if (tourneyIds.length > 0) {
        const entries = [];
        const entryPageSize = 500;
        for (let from = 0; from < 5000; from += entryPageSize) {
          const { data: ePage, error: eErr } = await supabase
            .from('commander_tournament_entries')
            .select('id, tournament_id, player_id, player_name, finish_position, payout_amount, bounties_collected, status')
            .in('tournament_id', tourneyIds)
            .range(from, from + entryPageSize - 1);
          if (eErr) throw eErr;
          const list = ePage || [];
          entries.push(...list);
          if (list.length < entryPageSize) break;
        }

        const fieldSizeByTourney = new Map();
        for (const e of entries) {
          fieldSizeByTourney.set(e.tournament_id, (fieldSizeByTourney.get(e.tournament_id) || 0) + 1);
        }

        const mttPointsByPlayer = new Map();
        const mttNameByPlayer = new Map();
        const formula =
          settings.points_config?.formula === 'fixed_finish' ? 'fixed_finish' : 'field_scaled_sqrt';

        for (const e of entries) {
          if (!e.player_id) continue;
          const t = tourneyById.get(e.tournament_id);
          const fieldSize = Math.max(1, fieldSizeByTourney.get(e.tournament_id) || 1);
          const finishPlace = Number(e.finish_position) > 0 ? Number(e.finish_position) : fieldSize;
          const buyin = Number(t?.buyin_amount) || 100;
          const pts = calculateTournamentPoints({
            formula,
            fieldSize,
            finishPlace,
            knockouts: Number(e.bounties_collected) || 0,
            buyInMultiplier: Math.max(0.5, Math.min(4, buyin / 100)),
            itm: Number(e.payout_amount) > 0,
            config: settings.points_config,
          });
          mttPointsByPlayer.set(e.player_id, (mttPointsByPlayer.get(e.player_id) || 0) + pts);
          if (e.player_name) mttNameByPlayer.set(e.player_id, e.player_name);
        }

        const missingNameIds = Array.from(mttPointsByPlayer.keys()).filter(
          (id) => !candidates.has(id) && !mttNameByPlayer.has(id)
        );
        const fetchedNames = missingNameIds.length ? await fetchProfileNames(supabase, missingNameIds) : new Map();

        for (const [playerId, mttPts] of mttPointsByPlayer.entries()) {
          const existing = candidates.get(playerId);
          if (existing) {
            existing.points_earned =
              settings.points_config?.formula === 'fixed_finish' || settings.points_config?.formula === 'field_scaled_sqrt'
                ? mttPts
                : existing.points_earned + mttPts;
          } else {
            candidates.set(playerId, {
              player_id: playerId,
              player_name: mttNameByPlayer.get(playerId) || fetchedNames.get(playerId) || 'Club Player',
              hours_logged: 0,
              points_earned: mttPts,
              custom_value: null,
              audit_flag: null,
              is_vip: false,
            });
          }
        }
      }
    }

    if (qType === 'new_player') {
      const days = Math.max(1, Number(settings.new_player_window_days) || 30);
      const cutoffIso = new Date(Date.now() - days * 86400 * 1000).toISOString();
      const { data: members, error: membersErr } = await supabase
        .from('commander_members')
        .select('id, user_id, first_name, last_name, created_at, membership_tier')
        .in('venue_id', targetVenueIds)
        .gte('created_at', cutoffIso)
        .limit(500);
      if (membersErr) throw membersErr;

      for (const m of members || []) {
        if (!m.user_id) continue;
        const name = [m.first_name, m.last_name].filter(Boolean).join(' ') || 'New Member';
        candidates.set(m.user_id, {
          player_id: m.user_id,
          player_name: name,
          hours_logged: 0,
          points_earned: 0,
          custom_value: 'New Member',
          audit_flag: null,
          is_qualified: true,
        });
      }
    }

    if (qType === 'high_hand') {
      let handsQuery = supabase
        .from('commander_high_hands')
        .select('player_id, player_name, hand_rank, created_at')
        .in('venue_id', targetVenueIds)
        .order('created_at', { ascending: false })
        .limit(500);

      if (freeroll.qualification_start) {
        handsQuery = handsQuery.gte('created_at', freeroll.qualification_start);
      }
      if (freeroll.qualification_end) {
        handsQuery = handsQuery.lte('created_at', freeroll.qualification_end);
      }

      const { data: hands, error: handsErr } = await handsQuery;
      if (handsErr) throw handsErr;

      const hitMap = new Map();
      for (const h of hands || []) {
        if (!h.player_id) continue;
        const prev = hitMap.get(h.player_id) || {
          player_id: h.player_id,
          player_name: h.player_name || 'High-Hand Winner',
          hits: 0,
          lastHand: h.hand_rank || 'High Hand',
        };
        prev.hits += 1;
        hitMap.set(h.player_id, prev);
      }

      for (const item of hitMap.values()) {
        candidates.set(item.player_id, {
          player_id: item.player_id,
          player_name: item.player_name,
          hours_logged: 0,
          points_earned: item.hits,
          custom_value: `${item.hits} High-Hand Hit${item.hits === 1 ? '' : 's'} (${item.lastHand})`,
          audit_flag: null,
        });
      }
    }

    // Filter out self-excluded / banned players (fail-closed) before ranking or upserting.
    let excludedBlockedCount = 0;
    const eligibleCandidates = [];
    for (const c of candidates.values()) {
      if (c.player_id && excludedSet.has(String(c.player_id))) {
        excludedBlockedCount += 1;
        continue;
      }
      eligibleCandidates.push(c);
    }

    // Sort candidates by primary metric to assign leaderboard ranks (seat_priority) & Top-N / max_qualifiers cutoffs.
    const sorted = eligibleCandidates.sort((a, b) => {
      if (qType === 'tournament_points' || qType === 'high_hand') {
        return (b.points_earned || 0) - (a.points_earned || 0) || (b.hours_logged || 0) - (a.hours_logged || 0);
      }
      return (b.hours_logged || 0) - (a.hours_logged || 0) || (b.points_earned || 0) - (a.points_earned || 0);
    });

    const maxSeats = Number(freeroll.max_qualifiers) > 0 ? Number(freeroll.max_qualifiers) : Infinity;
    let qualifiedSlots = 0;
    const upserts = [];
    const newlyQualifiedMilestones = [];
    const nowIso = new Date().toISOString();

    for (let i = 0; i < sorted.length; i += 1) {
      const c = sorted[i];
      const rank = i + 1;
      const existing = existingByPlayer.get(c.player_id);
      const preserveManual = Boolean(existing?.manually_added);

      const evalResult = evaluateQualification(freeroll, {
        ...c,
        seat_priority: rank,
        manually_added: preserveManual,
        is_qualified: preserveManual ? existing.is_qualified : c.is_qualified,
      });

      const hasActiveRedemption =
        Boolean(existing) &&
        Number(existing.points_redeemed) > 0 &&
        !existing.points_refunded;
      const effectiveQualified = Boolean(evalResult.isQualified || hasActiveRedemption);
      const existingBonusChips = Math.max(0, Number(existing?.bonus_chips) || 0);
      const preservedBonusChips = Math.max(existingBonusChips, Number(evalResult.bonusChips) || 0);
      const netPointsEarned = hasActiveRedemption
        ? Math.max(0, (Number(c.points_earned) || 0) - Number(existing.points_redeemed))
        : Number(c.points_earned) || 0;

      let isAlternate = false;
      if (effectiveQualified) {
        if (qualifiedSlots >= maxSeats) {
          isAlternate = Boolean(settings.registration_rules?.alternates_allowed);
        }
        qualifiedSlots += 1;
      }

      const raffleTickets =
        !effectiveQualified && settings.consolation_drawing?.enabled
          ? computeConsolationTickets(c.hours_logged, freeroll.qualification_threshold, settings.consolation_drawing)
          : 0;

      if (existing && !existing.is_qualified && effectiveQualified && c.player_id) {
        newlyQualifiedMilestones.push({
          venue_id: venueId,
          player_id: c.player_id,
          notification_type: 'promotion',
          channel: 'in_app',
          title: `Qualified: ${freeroll.name}`,
          message: `${c.player_name || 'Player'} Just Qualified For ${freeroll.name}!`,
          status: 'sent',
          sent_at: nowIso,
          metadata: {
            kind: 'freeroll_just_qualified',
            freeroll_id: freerollId,
            player_id: c.player_id,
            player_name: c.player_name || 'Club Player',
            tier_label: evalResult.tierLabel || null,
          },
        });
      }

      upserts.push({
        freeroll_id: freerollId,
        player_id: c.player_id,
        player_name: c.player_name,
        hours_logged: c.hours_logged || 0,
        points_earned: netPointsEarned,
        custom_value: c.custom_value || null,
        tier_label: evalResult.tierLabel || null,
        starting_chips: evalResult.startingChips || 0,
        bonus_chips: preservedBonusChips,
        is_alternate: isAlternate,
        seat_priority: rank,
        is_qualified: effectiveQualified,
        qualified_at: effectiveQualified ? (existing?.qualified_at || nowIso) : null,
        manually_added: preserveManual,
        raffle_tickets: raffleTickets,
        audit_flag: c.audit_flag || null,
        session_breakdown: Array.isArray(c.session_breakdown) ? c.session_breakdown : null,
        updated_at: nowIso,
      });
    }

    if (upserts.length > 0) {
      const { error: upsertErr } = await supabase
        .from('commander_freeroll_qualifications')
        .upsert(upserts, { onConflict: 'freeroll_id,player_id', ignoreDuplicates: false });
      if (upsertErr) throw upsertErr;
    }

    // Persist progressive prize pool accrual when enabled.
    let progressivePoolAccrued = Math.max(0, Number(freeroll.progressive_pool_accrued) || 0);
    if (settings.progressive_pool?.enabled) {
      const totalHoursLogged = upserts.reduce((sum, u) => sum + (Number(u.hours_logged) || 0), 0);
      const prog = computeProgressivePool(freeroll, totalHoursLogged);
      progressivePoolAccrued = prog.accruedAmount;
      const { error: progErr } = await supabase
        .from('commander_freerolls')
        .update({ progressive_pool_accrued: progressivePoolAccrued, updated_at: nowIso })
        .eq('id', freerollId)
        .eq('venue_id', venueId);
      if (progErr) throw progErr;
    }

    // Best-effort floor milestone notifications when previously unqualified players cross the threshold.
    if (newlyQualifiedMilestones.length > 0) {
      try {
        const chunkSize = 200;
        for (let i = 0; i < newlyQualifiedMilestones.length; i += chunkSize) {
          const chunk = newlyQualifiedMilestones.slice(i, i + chunkSize);
          const { error: notifErr } = await supabase.from('commander_notifications').insert(chunk);
          if (notifErr) {
            console.warn('[freerolls/sync] milestone notification warning:', notifErr?.message || notifErr);
          }
        }
      } catch (notifCatchErr) {
        console.warn('[freerolls/sync] milestone notification warning:', notifCatchErr?.message || notifCatchErr);
      }
    }

    const qualifiedCount = upserts.filter((u) => u.is_qualified && !u.is_alternate).length;
    const alternateCount = upserts.filter((u) => u.is_alternate).length;
    const flaggedCount = upserts.filter((u) => Boolean(u.audit_flag)).length;

    return res.status(200).json({
      success: true,
      data: {
        synced_count: upserts.length,
        qualified_count: qualifiedCount,
        alternate_count: alternateCount,
        excluded_blocked_count: excludedBlockedCount,
        flagged_count: flaggedCount,
        newly_qualified_count: newlyQualifiedMilestones.length,
        progressive_pool_accrued: progressivePoolAccrued,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[freerolls/sync] error:', err);
    if (!res.headersSent) return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
  }
}
