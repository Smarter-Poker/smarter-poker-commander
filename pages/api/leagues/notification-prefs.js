/**
 * Player Self-Service League Notification Preferences (With Quiet Hours)
 * GET / POST /api/commander/leagues/notification-prefs?league_id=<uuid>
 */
// Auth: USER - players manage their own league notification preferences (guardUser)
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardUser } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { parseLeagueConfig } from '../../../src/lib/commander/leagueConfig';
import { getExcludedPlayerIdsForVenue } from '../../../src/lib/commander/selfExclusionGuard';
import { normalizeExcludedIdsSet } from '../../../src/lib/commander/leaguePhase7';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('leagues/notification-prefs');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const DEFAULT_PREFS = Object.freeze({
  reminders_enabled: true,
  cutline_alerts_enabled: true,
  dispute_updates_enabled: true,
  quiet_hours_start: '22:00',
  quiet_hours_end: '08:00',
});

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'GET Or POST Allowed' } });
    }

    const user = await guardUser(req, res);
    if (!user) return;

    const leagueId = String(req.method === 'GET' ? req.query.league_id : (req.body?.league_id || req.query.league_id) || '').trim();
    if (!UUID_RE.test(leagueId)) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Valid league_id Required' } });
    }

    const sb = getSupabase();
    const { data: league, error: lErr } = await sb
      .from('commander_leagues')
      .select('id, venue_id, venues, scoring_system')
      .eq('id', leagueId)
      .maybeSingle();
    if (lErr) throw lErr;
    if (!league) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'League Not Found' } });

    const cfg = parseLeagueConfig(league.scoring_system);
    const existingAll = cfg.notification_prefs && typeof cfg.notification_prefs === 'object' ? cfg.notification_prefs : {};

    if (req.method === 'GET') {
      const { data: row, error: pErr } = await sb
        .from('commander_league_notification_prefs')
        .select('reminders_enabled, cutline_alerts_enabled, dispute_updates_enabled, quiet_hours_start, quiet_hours_end, updated_at')
        .eq('league_id', league.id)
        .eq('user_id', user.id)
        .maybeSingle();
      if (pErr) throw pErr;
      const mine = row
        ? { ...DEFAULT_PREFS, ...row }
        : (existingAll[user.id] ? { ...DEFAULT_PREFS, ...existingAll[user.id] } : { ...DEFAULT_PREFS });
      return res.status(200).json({ success: true, data: mine });
    }

    // Fail-closed RG self-exclusion check before enabling promotional/reminder alerts
    const venueIds = [...new Set([league.venue_id, ...(Array.isArray(league.venues) ? league.venues : [])]
      .filter((v) => v !== null && v !== undefined)
      .map(Number)
      .filter(Number.isFinite))];
    let isExcluded = false;
    try {
      for (const vid of venueIds) {
        const excludedSet = normalizeExcludedIdsSet(await getExcludedPlayerIdsForVenue(sb, vid));
        if (excludedSet.has(String(user.id))) {
          isExcluded = true;
          break;
        }
      }
    } catch {
      return res.status(503).json({ success: false, error: { code: 'RG_CHECK_UNAVAILABLE', message: 'Unable To Verify Eligibility Right Now' } });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const nextPref = {
      reminders_enabled: isExcluded ? false : Boolean(body.reminders_enabled ?? DEFAULT_PREFS.reminders_enabled),
      cutline_alerts_enabled: isExcluded ? false : Boolean(body.cutline_alerts_enabled ?? DEFAULT_PREFS.cutline_alerts_enabled),
      dispute_updates_enabled: Boolean(body.dispute_updates_enabled ?? DEFAULT_PREFS.dispute_updates_enabled),
      quiet_hours_start: HHMM_RE.test(String(body.quiet_hours_start || '')) ? String(body.quiet_hours_start) : DEFAULT_PREFS.quiet_hours_start,
      quiet_hours_end: HHMM_RE.test(String(body.quiet_hours_end || '')) ? String(body.quiet_hours_end) : DEFAULT_PREFS.quiet_hours_end,
      updated_at: new Date().toISOString(),
    };

    const { error: upsErr } = await sb
      .from('commander_league_notification_prefs')
      .upsert(
        {
          league_id: league.id,
          user_id: user.id,
          ...nextPref,
        },
        { onConflict: 'league_id,user_id' }
      );
    if (upsErr) throw upsErr;

    return res.status(200).json({ success: true, data: nextPref });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.error('[leagues/notification-prefs]', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Could Not Save Notification Preferences' } });
  }
}
