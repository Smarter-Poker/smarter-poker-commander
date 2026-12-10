/**
 * One-Tap Weekly Room Recap Publisher API
 * GET  /api/commander/broadcasts/weekly-recap - Preview 7-day room metrics & PII-redacted copy
 * POST /api/commander/broadcasts/weekly-recap - Publish idempotent weekly recap to Club Social Page
 *
 * Manual one-tap publisher only (NO cron or scheduled job).
 * Auth: STAFF (`guardStaff` + venue scoping)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessPermission } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { logAction } from '../../../src/lib/commander/audit';
import { createServerTimer } from '../../../src/lib/commander/concurrencyAndSchema';
import {
  formatSocialEventPost,
  publishVenueSocialEvent,
} from '../../../src/lib/commander/socialAutoPost';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('broadcasts/weekly-recap');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * Computes ISO-8601 week key (`YYYY-Www`) without calling Date.toISOString().slice(0, 10).
 */
export function getIsoWeekKey(inputDate = new Date()) {
  const d = new Date(Date.UTC(inputDate.getUTCFullYear(), inputDate.getUTCMonth(), inputDate.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

/** The recap may be filed for the current ISO week or the one before it. */
export function allowedRecapWeekKeys(now = new Date()) {
  return [getIsoWeekKey(now), getIsoWeekKey(new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000))];
}

function formatHourLabel(hour24) {
  const h = Number(hour24);
  if (!Number.isInteger(h) || h < 0 || h > 23) return '7 PM';
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12} ${suffix}`;
}

/**
 * Pure 7-day weekly recap metrics aggregator & PII-redacted copy generator.
 */
export function computeWeeklyRecapMetrics({
  games = [],
  highHands = [],
  waitlist = [],
  venueId = null,
  venueName = 'Poker Room',
  weekKey = getIsoWeekKey(),
} = {}) {
  const gameRows = Array.isArray(games) ? games : [];
  const hhRows = Array.isArray(highHands) ? highHands : [];
  const wlRows = Array.isArray(waitlist) ? waitlist : [];

  const dayCounts = new Map();
  const hourCounts = new Map();
  const stakesCounts = new Map();

  for (const g of gameRows) {
    if (!g || typeof g !== 'object') continue;
    const ts = g.started_at || g.created_at;
    if (ts) {
      const dt = new Date(ts);
      if (!Number.isNaN(dt.getTime())) {
        const dayName = DAY_NAMES[dt.getUTCDay()];
        dayCounts.set(dayName, (dayCounts.get(dayName) || 0) + 1);
        const hr = dt.getUTCHours();
        hourCounts.set(hr, (hourCounts.get(hr) || 0) + 1);
      }
    }
    const label = `${String(g.stakes || '$1/$3').trim()} ${String(g.game_type || 'NLH').trim().toUpperCase()}`.trim();
    stakesCounts.set(label, (stakesCounts.get(label) || 0) + 1);
  }

  for (const w of wlRows) {
    if (!w || typeof w !== 'object') continue;
    if (w.created_at) {
      const dt = new Date(w.created_at);
      if (!Number.isNaN(dt.getTime())) {
        const dayName = DAY_NAMES[dt.getUTCDay()];
        dayCounts.set(dayName, (dayCounts.get(dayName) || 0) + 1);
        const hr = dt.getUTCHours();
        hourCounts.set(hr, (hourCounts.get(hr) || 0) + 1);
      }
    }
    const label = `${String(w.stakes || '$1/$3').trim()} ${String(w.game_type || 'NLH').trim().toUpperCase()}`.trim();
    stakesCounts.set(label, (stakesCounts.get(label) || 0) + 1);
  }

  let peakDay = 'Friday';
  let peakDayVal = -1;
  for (const [day, count] of dayCounts.entries()) {
    if (count > peakDayVal) {
      peakDayVal = count;
      peakDay = day;
    }
  }

  let peakHour = '7 PM';
  let peakHourVal = -1;
  for (const [hr, count] of hourCounts.entries()) {
    if (count > peakHourVal) {
      peakHourVal = count;
      peakHour = formatHourLabel(hr);
    }
  }

  let topStakes = '$1/$3 NLH';
  let topStakesVal = -1;
  for (const [label, count] of stakesCounts.entries()) {
    if (count > topStakesVal) {
      topStakesVal = count;
      topStakes = label;
    }
  }

  const paidHands = hhRows.filter((h) => Number(h?.prize_amount) > 0);
  const highHandTotalPaid = paidHands.reduce((sum, h) => sum + (Number(h.prize_amount) || 0), 0);

  const metrics = {
    week_key: weekKey,
    venue_id: venueId,
    venue_name: venueName,
    tables_run: gameRows.length,
    high_hand_total_paid: Math.round(highHandTotalPaid),
    high_hand_count: paidHands.length,
    waitlist_signups: wlRows.length,
    peak_day: peakDayVal > 0 ? peakDay : 'Friday',
    peak_hour: peakHourVal > 0 ? peakHour : '7 PM',
    top_stakes: topStakesVal > 0 ? topStakes : '$1/$3 NLH',
  };

  const formatted = formatSocialEventPost('weekly_recap', metrics);
  return {
    ...metrics,
    event_key: formatted.metadata.commander_event_key,
    preview_copy: formatted.content,
  };
}

// Auth: STAFF - requires valid staff session scoped to venue
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      timer.flush();
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (!applyRateLimit(req, res, LIMITS.write)) {
      return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    // Route audit 2026-12-10 (CMD-G): this posts to the room's public social
    // page. Any staff session (dealer,
    // cashier, security) could post, with its own text. It needs Send
    // Notifications, as the Notifications page does.
    if (req.method === 'POST' && denyUnlessPermission(res, staff, 'send_notifications', 'Weekly Recap Posts')) return;

    const rawVenueId =
      req.method === 'GET' ? (req.query?.venue_id ?? staff.venue_id) : (req.body?.venue_id ?? staff.venue_id);
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const supabase = getSupabase();
    const since7dIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    // 2026-12-10 route audit (CMD-I): week_key was any text. It names the
    // recap and keys its once-a-week guard, so each new string published the
    // recap to the Club Page again. It must be this ISO week or the last one.
    const requestedWeekKey = String((req.method === 'POST' ? req.body?.week_key : req.query?.week_key) || '').trim();
    const allowedWeekKeys = allowedRecapWeekKeys();
    if (requestedWeekKey && !allowedWeekKeys.includes(requestedWeekKey)) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Week Must Be This Week Or Last Week' },
      });
    }
    const weekKey = requestedWeekKey || allowedWeekKeys[0];

    const [venueRes, gamesRes, hhRes, wlRes] = await Promise.all([
      supabase
        .from('poker_venues')
        .select('id, name, slug')
        .eq('id', venueId)
        .maybeSingle(),
      supabase
        .from('commander_games')
        .select('id, game_type, stakes, started_at, created_at')
        .eq('venue_id', venueId)
        .gte('created_at', since7dIso)
        .limit(300),
      supabase
        .from('commander_high_hands')
        .select('id, prize_amount, status, created_at')
        .eq('venue_id', venueId)
        .gte('created_at', since7dIso)
        .limit(200),
      supabase
        .from('commander_waitlist')
        .select('id, game_type, stakes, created_at')
        .eq('venue_id', venueId)
        .gte('created_at', since7dIso)
        .limit(400),
    ]);

    if (venueRes.error) console.warn('[broadcasts/weekly-recap] Venue lookup warning:', venueRes.error.message);
    if (gamesRes.error) {
      console.error('[broadcasts/weekly-recap] Games query error:', gamesRes.error.message);
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Compute Weekly Room Metrics' },
      });
    }
    if (hhRes.error) console.warn('[broadcasts/weekly-recap] High hands warning:', hhRes.error.message);
    if (wlRes.error) console.warn('[broadcasts/weekly-recap] Waitlist warning:', wlRes.error.message);

    const recap = computeWeeklyRecapMetrics({
      games: gamesRes.data || [],
      highHands: hhRes.data || [],
      waitlist: wlRes.data || [],
      venueId,
      venueName: venueRes.data?.name || 'Poker Room',
      weekKey,
    });

    if (req.method === 'GET') {
      timer.flush();
      return res.status(200).json({
        success: true,
        data: recap,
      });
    }

    // POST — publish idempotently per ISO week key
    const socialResult = await publishVenueSocialEvent(supabase, {
      venueId,
      eventType: 'weekly_recap',
      eventKey: `weekly_recap:${venueId}:${weekKey}`,
      data: recap,
    });

    try {
      await logAction({ action: 'weekly_recap_published', category: 'broadcast' }, {
        venueId,
        staffId: staff.id,
        targetType: 'poker_venues',
        targetId: String(venueId),
        targetName: `Weekly Recap ${weekKey}`,
        metadata: {
          week_key: weekKey,
          tables_run: recap.tables_run,
          high_hand_total_paid: recap.high_hand_total_paid,
          social_published: Boolean(socialResult?.published),
          deduplicated: Boolean(socialResult?.deduplicated),
        },
        req,
      });
    } catch {
      // audit non-blocking
    }

    timer.flush();
    return res.status(200).json({
      success: true,
      data: {
        recap,
        social: socialResult,
      },
      message: socialResult?.deduplicated
        ? 'Weekly Recap Already Published For This Week'
        : socialResult?.published
          ? 'Weekly Room Recap Published To Club Social Page'
          : 'Weekly Recap Computed (Link Club Social Page To Publish)',
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[broadcasts/weekly-recap] Error reporting failed:', _loggingErr?.message || _loggingErr);
    }
    timer.flush();
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
