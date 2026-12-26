/**
 * Public / Room TV Freerolls Leaderboard API
 * GET /api/commander/freerolls/public?venue_id=&freeroll_id=
 *
 * Returns active/qualifying/upcoming freerolls with privacy-masked Top 25
 * qualifiers, Top 10 "On The Bubble" players (< 100% progress), sponsor
 * branding, prize pool, stack tiers, and schedule. Zero PII exposed.
 */
// Auth: PUBLIC (read-only privacy-masked Room TV / public leaderboard feed; zero PII)
import { createClient } from '../../../src/lib/supabaseServerClient';
import { verifyStaffSession } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { displayPlayerName } from '../../../src/lib/commander/displayPrivacy';
import {
  normalizeFreerollSettings,
  evaluateQualification,
} from '../../../src/lib/commander/freerollTemplates';
import { fetchVenueTimeZone } from '../../../src/lib/commander/venueTimeZone';
import { sanitizeSafeLogoUrl } from '../../../src/lib/commander/freerollSecurity';
import { getExcludedPlayerIdsForVenue } from '../../../src/lib/commander/selfExclusionGuard';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PUBLIC_FREEROLL_COLUMNS = [
  'id',
  'venue_id',
  'name',
  'description',
  'qualification_type',
  'qualification_threshold',
  'qualification_period',
  'qualification_game_types',
  'qualification_min_stakes',
  'qualification_rules_text',
  'qualification_start',
  'qualification_end',
  'scheduled_date',
  'prize_pool',
  'progressive_pool_accrued',
  'prize_description',
  'max_qualifiers',
  'status',
  'is_public',
  'settings',
  'sponsor_impressions',
  'sponsor_clicks',
  'alternate_call_state',
  'winner_recap_payload',
].join(',');

const PUBLIC_QUAL_COLUMNS = [
  'freeroll_id',
  'player_name',
  'hours_logged',
  'points_earned',
  'tier_label',
  'starting_chips',
  'bonus_chips',
  'is_qualified',
  'qualified_at',
  'is_alternate',
  'seat_priority',
  'raffle_tickets',
  'rsvp_status',
].join(',');

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/public');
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

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!applyRateLimit(req, res, LIMITS.read)) return;
    if (req.method !== 'GET') {
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'GET allowed');
    }

    const rawVenueId = req.query.venue_id;
    const rawFreerollId = req.query.freeroll_id;

    let venueId = null;
    if (rawVenueId !== undefined && rawVenueId !== null && rawVenueId !== '') {
      const parsed = parseInt(String(rawVenueId), 10);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        return sendError(res, 400, 'INVALID_VENUE_ID', 'Valid Positive Integer venue_id Required');
      }
      venueId = parsed;
    }

    let freerollId = null;
    if (rawFreerollId !== undefined && rawFreerollId !== null && rawFreerollId !== '') {
      if (typeof rawFreerollId !== 'string' || !UUID_RE.test(rawFreerollId)) {
        return sendError(res, 400, 'INVALID_ID', 'Valid freeroll_id UUID Required');
      }
      freerollId = rawFreerollId;
    }

    // Only verified staff/display sessions scoped to the requested venue may view private (is_public=false) freerolls.
    let canReadPrivateForVenue = false;
    if (venueId !== null && req.headers?.['x-staff-session']) {
      const staffRes = await verifyStaffSession(req);
      if (staffRes?.staff && parseInt(staffRes.staff.venue_id, 10) === venueId) {
        canReadPrivateForVenue = true;
      }
    }

    const supabase = getSupabase();
    const allowedStatuses = freerollId
      ? ['upcoming', 'qualifying', 'closed', 'running', 'completed']
      : ['upcoming', 'qualifying', 'closed', 'running'];
    let query = supabase
      .from('commander_freerolls')
      .select(PUBLIC_FREEROLL_COLUMNS)
      .in('status', allowedStatuses)
      .order('scheduled_date', { ascending: true, nullsFirst: false })
      .limit(50);

    if (freerollId) {
      query = query.eq('id', freerollId);
    }
    if (venueId !== null) {
      query = query.eq('venue_id', venueId);
      if (!canReadPrivateForVenue) {
        query = query.eq('is_public', true);
      }
    } else {
      query = query.eq('is_public', true);
    }

    const { data: freerolls, error: frErr } = await query;
    if (frErr) throw frErr;

    const list = freerolls || [];
    const freerollIds = list.map((f) => f.id);
    const qualsByFreeroll = new Map();

    if (freerollIds.length > 0) {
      const pageSize = 500;
      const qualSelect = `${PUBLIC_QUAL_COLUMNS},player_id,attendance:commander_freeroll_attendance(checked_in_at)`;
      for (let from = 0; from < 5000; from += pageSize) {
        const { data: page, error: qErr } = await supabase
          .from('commander_freeroll_qualifications')
          .select(qualSelect)
          .in('freeroll_id', freerollIds)
          .order('id')
          .range(from, from + pageSize - 1);
        if (qErr) throw qErr;
        const rows = page || [];
        for (const r of rows) {
          const arr = qualsByFreeroll.get(r.freeroll_id) || [];
          arr.push(r);
          qualsByFreeroll.set(r.freeroll_id, arr);
        }
        if (rows.length < pageSize) break;
      }
    }

    // Off-peak hours are the room's own clock; screens need it to show the badge.
    // Only query self-exclusions for venues that actually have qualification rows with a non-null player_id.
    const venueIds = [...new Set(list.map((fr) => fr.venue_id))];
    const venuesWithPlayerIds = new Set();
    for (const fr of list) {
      const frRows = qualsByFreeroll.get(fr.id) || [];
      if (frRows.some((r) => Boolean(r?.player_id))) {
        venuesWithPlayerIds.add(fr.venue_id);
      }
    }
    const [timeZoneEntries, excludedEntries] = await Promise.all([
      Promise.all(venueIds.map(async (id) => [id, await fetchVenueTimeZone(supabase, id)])),
      Promise.all(
        venueIds.map(async (id) => [
          id,
          venuesWithPlayerIds.has(id)
            ? new Set(await getExcludedPlayerIdsForVenue(supabase, id))
            : new Set(),
        ])
      ),
    ]);
    const timeZoneByVenue = new Map(timeZoneEntries);
    const excludedByVenue = new Map(excludedEntries);

    const nowMs = Date.now();
    const recentWindowMs = 15 * 60 * 1000;

    // Fetch live rebuy/add-on totals from linked tournament entries when configured (fail-safe).
    const linkedTournamentIds = Array.from(
      new Set(
        list
          .map((fr) => normalizeFreerollSettings(fr.settings)?.linked_tournament_id)
          .filter((tid) => typeof tid === 'string' && UUID_RE.test(tid))
      )
    );
    const liveRebuyAddonByTournament = new Map();
    if (linkedTournamentIds.length > 0) {
      try {
        const { data: entryRows, error: entryErr } = await supabase
          .from('commander_tournament_entries')
          .select('tournament_id, total_invested, rebuy_count, addon_taken')
          .in('tournament_id', linkedTournamentIds)
          .limit(1000);
        if (entryErr) {
          console.warn('[freerolls/public] linked tournament entries lookup failed:', entryErr.message);
        } else {
          for (const row of entryRows || []) {
            const invested = Math.max(0, Number(row.total_invested) || 0);
            if (invested > 0 && row.tournament_id) {
              const prev = liveRebuyAddonByTournament.get(row.tournament_id) || 0;
              liveRebuyAddonByTournament.set(row.tournament_id, Math.round((prev + invested) * 100) / 100);
            }
          }
        }
      } catch (linkedErr) {
        console.warn('[freerolls/public] linked tournament entries exception:', linkedErr?.message || linkedErr);
      }
    }

    const publicItems = list.map((fr) => {
      const settings = normalizeFreerollSettings(fr.settings);
      const excludedIds = excludedByVenue.get(fr.venue_id) || new Set();
      const rows = (qualsByFreeroll.get(fr.id) || []).filter(
        (r) => !(r?.player_id && excludedIds.has(String(r.player_id)))
      );
      const qType = fr.qualification_type || 'cash_hours';

      const qualifiers = [];
      const bubble = [];
      const alternates = [];
      const recentQualifiers = [];
      let alternateCount = 0;
      let checkedInCount = 0;
      let unclaimedCount = 0;

      for (const r of rows) {
        const evaluated = evaluateQualification(fr, r);
        const maskedName = displayPlayerName(r.player_name || 'Player', false) || 'Player';
        const att = Array.isArray(r.attendance) ? r.attendance[0] : r.attendance;
        const isCheckedIn = Boolean(att?.checked_in_at);
        const totalChips =
          (Number(r.starting_chips) || evaluated.startingChips || 0) +
          (Number(r.bonus_chips) || 0);

        if (isCheckedIn) {
          checkedInCount += 1;
        }

        if (r.is_alternate) {
          alternateCount += 1;
          alternates.push({
            seat_priority: Number(r.seat_priority) || 999999,
            display_name: maskedName,
            hours_logged: Number(r.hours_logged) || 0,
            points_earned: Number(r.points_earned) || 0,
          });
        }

        if (r.is_qualified && r.qualified_at) {
          const qMs = new Date(r.qualified_at).getTime();
          if (Number.isFinite(qMs) && nowMs - qMs >= 0 && nowMs - qMs <= recentWindowMs) {
            recentQualifiers.push({
              display_name: maskedName,
              tier_label: r.tier_label || evaluated.tierLabel || null,
              starting_chips: Number(r.starting_chips) || evaluated.startingChips || 0,
              qualified_at: r.qualified_at,
            });
          }
        }

        if (r.is_qualified && !r.is_alternate) {
          if (!isCheckedIn) {
            unclaimedCount += 1;
          }
          qualifiers.push({
            rank: r.seat_priority || null,
            display_name: maskedName,
            hours_logged: Number(r.hours_logged) || 0,
            points_earned: Number(r.points_earned) || 0,
            tier_label: r.tier_label || evaluated.tierLabel || null,
            starting_chips: Number(r.starting_chips) || evaluated.startingChips || 0,
            bonus_chips: Number(r.bonus_chips) || 0,
            total_chips: totalChips,
            progress_percent: 100,
          });
        } else if (!r.is_qualified && evaluated.progressPercent > 0 && evaluated.progressPercent < 100) {
          bubble.push({
            display_name: maskedName,
            hours_logged: Number(r.hours_logged) || 0,
            points_earned: Number(r.points_earned) || 0,
            progress_percent: evaluated.progressPercent,
            raffle_tickets: Number(r.raffle_tickets) || 0,
          });
        }
      }

      qualifiers.sort((a, b) => {
        if (a.rank && b.rank) return a.rank - b.rank;
        if (qType === 'tournament_points' || qType === 'high_hand') {
          return b.points_earned - a.points_earned || b.hours_logged - a.hours_logged;
        }
        return b.hours_logged - a.hours_logged || b.points_earned - a.points_earned;
      });

      bubble.sort((a, b) => {
        if (b.progress_percent !== a.progress_percent) return b.progress_percent - a.progress_percent;
        if (qType === 'tournament_points' || qType === 'high_hand') {
          return b.points_earned - a.points_earned;
        }
        return b.hours_logged - a.hours_logged;
      });

      alternates.sort((a, b) => a.seat_priority - b.seat_priority);
      recentQualifiers.sort((a, b) => new Date(b.qualified_at).getTime() - new Date(a.qualified_at).getTime());

      const progressivePoolAccrued = Math.max(0, Number(fr.progressive_pool_accrued) || 0);
      const effectivePrizePool =
        Math.round((Math.max(0, Number(fr.prize_pool) || 0) + progressivePoolAccrued) * 100) / 100;
      const linkedTournamentId =
        typeof settings.linked_tournament_id === 'string' && UUID_RE.test(settings.linked_tournament_id)
          ? settings.linked_tournament_id
          : null;
      const liveAddonRebuyTotal = linkedTournamentId
        ? Math.round(Math.max(0, Number(liveRebuyAddonByTournament.get(linkedTournamentId)) || 0) * 100) / 100
        : 0;
      const livePrizePool = Math.round((effectivePrizePool + liveAddonRebuyTotal) * 100) / 100;

      const rawAltCall =
        fr.alternate_call_state && typeof fr.alternate_call_state === 'object' && !Array.isArray(fr.alternate_call_state)
          ? fr.alternate_call_state
          : null;
      let alternateCallState = null;
      if (rawAltCall) {
        const expMs = rawAltCall.expires_at ? new Date(rawAltCall.expires_at).getTime() : NaN;
        const isNotExpired = Number.isFinite(expMs) ? expMs > nowMs : true;
        const isActive = rawAltCall.active !== undefined ? Boolean(rawAltCall.active) && isNotExpired : isNotExpired;
        alternateCallState = {
          display_name:
            displayPlayerName(rawAltCall.player_name || rawAltCall.display_name || 'Alternate', false) || 'Alternate',
          called_at: rawAltCall.called_at || null,
          expires_at: rawAltCall.expires_at || null,
          active: isActive,
        };
      }

      const rawRecap =
        fr.winner_recap_payload && typeof fr.winner_recap_payload === 'object' && !Array.isArray(fr.winner_recap_payload)
          ? fr.winner_recap_payload
          : null;
      let winnerRecapPayload = null;
      if (rawRecap) {
        const rawChampName = String(rawRecap.champion_name || '').trim();
        const maskedChampName = rawChampName
          ? displayPlayerName(rawChampName, false) || 'Champion'
          : 'Champion';

        const sanitizeRecapText = (text) => {
          if (typeof text !== 'string' || !text) return text || '';
          let out = text;
          if (rawChampName && rawChampName !== maskedChampName) {
            out = out.split(rawChampName).join(maskedChampName);
          }
          if (Array.isArray(rawRecap.winners_summary)) {
            for (const w of rawRecap.winners_summary) {
              const rawW = String(w?.player_name || '').trim();
              if (rawW) {
                const maskedW = displayPlayerName(rawW, false) || 'Winner';
                if (rawW !== maskedW) out = out.split(rawW).join(maskedW);
              }
            }
          }
          if (Array.isArray(rawRecap.winners)) {
            for (const w of rawRecap.winners) {
              const rawW = String(w?.player_name || '').trim();
              if (rawW) {
                const maskedW = displayPlayerName(rawW, false) || 'Winner';
                if (rawW !== maskedW) out = out.split(rawW).join(maskedW);
              }
            }
          }
          return out;
        };

        const sanitizedWinnersSummary = Array.isArray(rawRecap.winners_summary)
          ? rawRecap.winners_summary.map((w) => {
              const { player_name: rawName, ...rest } = w || {};
              return {
                ...rest,
                display_name: displayPlayerName(w?.display_name || rawName || 'Winner', false) || 'Winner',
              };
            })
          : undefined;

        const sanitizedWinners = Array.isArray(rawRecap.winners)
          ? rawRecap.winners.map((w) => {
              const { player_name: rawName, ...rest } = w || {};
              return {
                ...rest,
                display_name: displayPlayerName(w?.display_name || rawName || 'Winner', false) || 'Winner',
              };
            })
          : undefined;

        const { winners: _origWinners, winners_summary: _origSummary, ...restRecap } = rawRecap;
        winnerRecapPayload = {
          ...restRecap,
          champion_name: maskedChampName,
          headline: sanitizeRecapText(rawRecap.headline),
          social_caption: sanitizeRecapText(rawRecap.social_caption),
          ...(sanitizedWinnersSummary !== undefined ? { winners_summary: sanitizedWinnersSummary } : {}),
          ...(sanitizedWinners !== undefined ? { winners: sanitizedWinners } : {}),
        };
      }

      const sponsorImpressions = Math.max(0, Number(fr.sponsor_impressions) || 0);
      const sponsorClicks = Math.max(0, Number(fr.sponsor_clicks) || 0);

      const sponsor = settings.sponsor?.enabled
        ? {
            enabled: true,
            name: settings.sponsor.name || '',
            logo_url: sanitizeSafeLogoUrl(settings.sponsor.logo_url),
            tagline: settings.sponsor.tagline || '',
          }
        : null;

      const publicStackConfig = {
        mode: settings.stack_config.mode,
        base_chips: settings.stack_config.base_chips,
        tiers: settings.stack_config.tiers || [],
      };
      const publicBonusChips = {
        early_bird_enabled: Boolean(settings.bonus_chips?.early_bird_enabled),
        early_bird_chips: Number(settings.bonus_chips?.early_bird_chips) || 0,
        early_bird_minutes_before: Number(settings.bonus_chips?.early_bird_minutes_before) || 15,
        dealer_addon_enabled: Boolean(settings.bonus_chips?.dealer_addon_enabled),
        dealer_addon_fee: Number(settings.bonus_chips?.dealer_addon_fee) || 0,
        dealer_addon_chips: Number(settings.bonus_chips?.dealer_addon_chips) || 0,
      };
      const offPeakMult = Math.max(1, Number(settings.off_peak_multiplier) || 1);
      const offPeakSchedule =
        typeof settings.off_peak_schedule === 'string' ? settings.off_peak_schedule.trim() : '';
      const publicOffPeakBonus = {
        enabled: offPeakMult > 1,
        multiplier: offPeakMult,
        schedule: offPeakSchedule,
      };
      const publicStakeMultipliers = settings.points_config?.stake_multipliers
        ? {
            low: Number(settings.points_config.stake_multipliers.low) || 1,
            mid: Number(settings.points_config.stake_multipliers.mid) || 1.5,
            high: Number(settings.points_config.stake_multipliers.high) || 2,
          }
        : { low: 1, mid: 1.5, high: 2 };
      const rawTvDisplay = {
        ...(fr.settings?.tv_display && typeof fr.settings.tv_display === 'object' && !Array.isArray(fr.settings.tv_display)
          ? fr.settings.tv_display
          : {}),
        ...(settings.tv_display && typeof settings.tv_display === 'object' && !Array.isArray(settings.tv_display)
          ? settings.tv_display
          : {}),
      };
      const publicTvDisplay = Object.fromEntries(
        Object.entries(rawTvDisplay).filter(
          ([k, v]) =>
            typeof v === 'boolean' ||
            typeof v === 'number' ||
            (typeof v === 'string' && !/email|sms|tel|contact|token|secret|key/i.test(k))
        )
      );
      const publicPayoutConfig = settings.payout_config
        ? {
            preset: settings.payout_config.preset || 'top_15_flat',
            chop_policy: settings.payout_config.chop_policy || 'icm_allowed',
            custom_splits: Array.isArray(settings.payout_config.custom_splits)
              ? settings.payout_config.custom_splits.map((n) => Number(n) || 0)
              : [],
          }
        : null;
      const publicTournamentConfig = settings.tournament_config
        ? {
            game_variant: settings.tournament_config.game_variant || 'nlhe',
            format: settings.tournament_config.format || 'freezeout',
            blind_level_minutes: Number(settings.tournament_config.blind_level_minutes) || 15,
            starting_blinds: settings.tournament_config.starting_blinds || '100/200',
            big_blind_ante: settings.tournament_config.big_blind_ante !== false,
            rebuy_allowed: Boolean(settings.tournament_config.rebuy_allowed),
            rebuy_cost: Number(settings.tournament_config.rebuy_cost) || 0,
            rebuy_chips: Number(settings.tournament_config.rebuy_chips) || 0,
            rebuy_until_level: Number(settings.tournament_config.rebuy_until_level) || 0,
            max_rebuys: Number(settings.tournament_config.max_rebuys) || 0,
            addon_allowed: Boolean(settings.tournament_config.addon_allowed),
            addon_cost: Number(settings.tournament_config.addon_cost) || 0,
            addon_chips: Number(settings.tournament_config.addon_chips) || 0,
            bounty_amount: Number(settings.tournament_config.bounty_amount) || 0,
          }
        : null;

      return {
        id: fr.id,
        venue_id: fr.venue_id,
        name: fr.name,
        description: fr.description,
        qualification_type: fr.qualification_type,
        qualification_threshold: fr.qualification_threshold,
        qualification_period: fr.qualification_period,
        qualification_game_types: fr.qualification_game_types,
        qualification_min_stakes: fr.qualification_min_stakes,
        qualification_rules_text: fr.qualification_rules_text,
        qualification_start: fr.qualification_start,
        qualification_end: fr.qualification_end,
        scheduled_date: fr.scheduled_date,
        prize_pool: fr.prize_pool,
        progressive_pool_accrued: progressivePoolAccrued,
        effective_prize_pool: effectivePrizePool,
        live_addon_rebuy_total: liveAddonRebuyTotal,
        live_prize_pool: livePrizePool,
        alternate_call_state: alternateCallState,
        winner_recap_payload: winnerRecapPayload,
        sponsor_impressions: sponsorImpressions,
        sponsor_clicks: sponsorClicks,
        prize_description: fr.prize_description,
        max_qualifiers: fr.max_qualifiers,
        status: fr.status,
        qualified_count: qualifiers.length,
        alternate_count: alternateCount,
        checked_in_count: checkedInCount,
        unclaimed_count: unclaimedCount,
        sponsor,
        stack_config: publicStackConfig,
        bonus_chips: publicBonusChips,
        off_peak_bonus: publicOffPeakBonus,
        venue_time_zone: timeZoneByVenue.get(fr.venue_id),
        settings: {
          points_threshold: settings.points_threshold,
          off_peak_multiplier: settings.off_peak_multiplier,
          off_peak_schedule: settings.off_peak_schedule,
          stack_config: publicStackConfig,
          bonus_chips: publicBonusChips,
          off_peak_bonus: publicOffPeakBonus,
          tv_display: publicTvDisplay,
          payout_config: publicPayoutConfig,
          tournament_config: publicTournamentConfig,
          stake_multipliers: publicStakeMultipliers,
          sponsor: sponsor || { enabled: false, name: '', logo_url: '', tagline: '' },
        },
        top_qualifiers: qualifiers.slice(0, 25).map((q, idx) => ({
          ...q,
          rank: q.rank || idx + 1,
        })),
        on_the_bubble: bubble.slice(0, 10),
        standby_alternates: alternates.slice(0, 8).map((a, idx) => ({
          rank: idx + 1,
          display_name: a.display_name,
          hours_logged: a.hours_logged,
          points_earned: a.points_earned,
          seat_priority: a.seat_priority === 999999 ? idx + 1 : a.seat_priority,
        })),
        recent_qualifiers: recentQualifiers.slice(0, 10),
      };
    });

    return res.status(200).json({
      success: true,
      data: { freerolls: publicItems },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[freerolls/public] error:', err);
    if (!res.headersSent) return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
  }
}
