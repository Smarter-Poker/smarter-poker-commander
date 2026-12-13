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
import { sanitizeSafeLogoUrl } from '../../../src/lib/commander/freerollSecurity';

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
  'prize_description',
  'max_qualifiers',
  'status',
  'is_public',
  'settings',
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
  'is_alternate',
  'seat_priority',
  'raffle_tickets',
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
    let query = supabase
      .from('commander_freerolls')
      .select(PUBLIC_FREEROLL_COLUMNS)
      .in('status', ['upcoming', 'qualifying', 'closed', 'running'])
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
      for (let from = 0; from < 5000; from += pageSize) {
        const { data: page, error: qErr } = await supabase
          .from('commander_freeroll_qualifications')
          .select(PUBLIC_QUAL_COLUMNS)
          .in('freeroll_id', freerollIds)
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

    const publicItems = list.map((fr) => {
      const settings = normalizeFreerollSettings(fr.settings);
      const rows = qualsByFreeroll.get(fr.id) || [];
      const qType = fr.qualification_type || 'cash_hours';

      const qualifiers = [];
      const bubble = [];
      let alternateCount = 0;

      for (const r of rows) {
        const evaluated = evaluateQualification(fr, r);
        const maskedName = displayPlayerName(r.player_name || 'Player', false) || 'Player';
        const totalChips =
          (Number(r.starting_chips) || evaluated.startingChips || 0) +
          (Number(r.bonus_chips) || 0);

        if (r.is_alternate) {
          alternateCount += 1;
        }

        if (r.is_qualified && !r.is_alternate) {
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
      const publicOffPeakBonus = {
        enabled: Boolean(settings.off_peak_bonus?.enabled),
        multiplier: Number(settings.off_peak_bonus?.multiplier) || 1,
        days: Array.isArray(settings.off_peak_bonus?.days) ? settings.off_peak_bonus.days : [],
        start_hour: Number(settings.off_peak_bonus?.start_hour) || 0,
        end_hour: Number(settings.off_peak_bonus?.end_hour) || 0,
      };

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
        prize_description: fr.prize_description,
        max_qualifiers: fr.max_qualifiers,
        status: fr.status,
        qualified_count: qualifiers.length,
        alternate_count: alternateCount,
        sponsor,
        stack_config: publicStackConfig,
        bonus_chips: publicBonusChips,
        off_peak_bonus: publicOffPeakBonus,
        settings: {
          points_threshold: settings.points_threshold,
          off_peak_multiplier: settings.off_peak_multiplier,
          off_peak_schedule: settings.off_peak_schedule,
          stack_config: publicStackConfig,
          bonus_chips: publicBonusChips,
          off_peak_bonus: publicOffPeakBonus,
          sponsor: sponsor || { enabled: false, name: '', logo_url: '', tagline: '' },
        },
        top_qualifiers: qualifiers.slice(0, 25).map((q, idx) => ({
          ...q,
          rank: q.rank || idx + 1,
        })),
        on_the_bubble: bubble.slice(0, 10),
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
