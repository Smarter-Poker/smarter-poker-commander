// @ts-check
/**
 * Historical Club-Calibrated Turnout & Threshold Optimizer API
 * GET / POST /api/commander/freerolls/[id]/optimizer
 *
 * Reads the venue's completed freerolls + snapshots + current qualifications
 * to calibrate club-specific show-up rates and evaluate qualification threshold
 * ROI scenarios (-20%, current, +20%, plus optional custom scenario_threshold).
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { QUALIFICATION_COLUMNS } from '../../../../src/lib/commander/rewardPointsRetirement';
import { computeHistoricalTurnoutAndOptimizer } from '../../../../src/lib/commander/freerollPhase5Engine';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/[id]/optimizer');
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

    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'GET And POST Allowed');
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const guard = await guardStaff(req, res);
    if (!guard) return;

    if (denyUnlessRole(res, guard, SUPERVISOR_ROLES, 'Viewing Freeroll Turnout Optimizer')) return;

    const rawFreerollId = Array.isArray(req.query?.id) ? req.query.id[0] : req.query?.id;
    const freerollId = typeof rawFreerollId === 'string' ? rawFreerollId.trim() : '';
    if (!freerollId || !UUID_RE.test(freerollId)) {
      return sendError(res, 400, 'INVALID_ID', 'Valid Freeroll UUID Required');
    }

    const supabase = getSupabase();
    const { data: freeroll, error: frErr } = await supabase
      .from('commander_freerolls')
      .select('*')
      .eq('id', freerollId)
      .maybeSingle();

    if (frErr) {
      console.error('[freerolls/optimizer] Freeroll lookup error:', frErr.message || frErr);
      throw frErr;
    }
    if (!freeroll) {
      return sendError(res, 404, 'NOT_FOUND', 'Freeroll Not Found');
    }
    if (denyCrossVenue(res, guard, freeroll, 'Freeroll')) return;

    const [completedRes, snapshotsRes, qualsRes] = await Promise.all([
      supabase
        .from('commander_freerolls')
        .select('id, name, status, scheduled_date, prize_pool, completed_payout_total, completed_winners')
        .eq('venue_id', freeroll.venue_id)
        .eq('status', 'completed')
        .order('scheduled_date', { ascending: false, nullsFirst: false })
        .limit(50),
      supabase
        .from('commander_freeroll_snapshots')
        .select('id, freeroll_id, venue_id, qualified_count, alternate_count, total_tracked, roster_snapshot, created_at')
        .eq('venue_id', freeroll.venue_id)
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('commander_freeroll_qualifications')
        .select(QUALIFICATION_COLUMNS)
        .eq('freeroll_id', freeroll.id)
        .limit(1000),
    ]);

    if (completedRes.error) {
      console.error('[freerolls/optimizer] Completed freerolls error:', completedRes.error.message || completedRes.error);
      throw completedRes.error;
    }
    if (snapshotsRes.error) {
      console.error('[freerolls/optimizer] Snapshots error:', snapshotsRes.error.message || snapshotsRes.error);
      throw snapshotsRes.error;
    }
    if (qualsRes.error) {
      console.error('[freerolls/optimizer] Qualifications error:', qualsRes.error.message || qualsRes.error);
      throw qualsRes.error;
    }

    const rawScenario =
      req.body?.scenario_threshold ?? req.query?.scenario_threshold ?? null;
    let scenarioThreshold = null;
    if (rawScenario !== null && rawScenario !== undefined && rawScenario !== '') {
      const parsedNum = Number(rawScenario);
      if (!Number.isFinite(parsedNum) || parsedNum <= 0 || parsedNum > 100000) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'scenario_threshold Must Be A Positive Number');
      }
      scenarioThreshold = parsedNum;
    }

    const result = computeHistoricalTurnoutAndOptimizer({
      freeroll,
      historicalSnapshots: snapshotsRes.data || [],
      historicalEvents: completedRes.data || [],
      currentRows: qualsRes.data || [],
      scenarioThreshold,
    });

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[freerolls/optimizer] Error reporting failed:', _loggingErr?.message || _loggingErr);
    }
    if (!res.headersSent) {
      return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
    }
  }
}
