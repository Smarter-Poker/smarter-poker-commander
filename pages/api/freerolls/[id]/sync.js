// @ts-check
/**
 * Automated Venue Qualification Sync API
 * POST /api/commander/freerolls/[id]/sync
 *
 * Delegates qualification sync math, open-session & window clamping, off-peak overlap,
 * ghost-clock integrity scoring, and approved dispute adjustments to
 * `runFreerollQualificationSync` in `src/lib/commander/freerollSyncEngine.js`,
 * preserving:
 *  - Fail-closed self-exclusion filtering (`selfExclusionGuard` / `EXCLUSION_CHECK_UNAVAILABLE`)
 *  - Fail-closed sister-venue operator ownership (`verifySameOperatorSisterVenues`)
 *  - Existing staff overrides, `points_redeemed` net balance, and `preservedBonusChips`
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { EXCLUSION_CHECK_UNAVAILABLE_MESSAGE } from '../../../../src/lib/commander/selfExclusionGuard';
import { runFreerollQualificationSync } from '../../../../src/lib/commander/freerollSyncEngine';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** @type {any} */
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

    if (frErr) throw frErr;
    if (!freeroll) {
      return sendError(res, 404, 'NOT_FOUND', 'Freeroll Not Found');
    }
    if (denyCrossVenue(res, guard, freeroll, 'Freeroll')) return;

    let summary;
    try {
      summary = await runFreerollQualificationSync(supabase, freeroll);
    } catch (/** @type {any} */ syncErr) {
      if (syncErr?.code === 'OPERATOR_CHECK_UNAVAILABLE') {
        console.warn('[freerolls/sync] sister venue ownership check unavailable:', syncErr?.message || syncErr);
        return sendError(
          res,
          503,
          'OPERATOR_CHECK_UNAVAILABLE',
          syncErr.message || 'Sister Venue Ownership Verification Temporarily Unavailable'
        );
      }
      if (syncErr?.code === 'EXCLUSION_CHECK_UNAVAILABLE') {
        console.warn('[freerolls/sync] self-exclusion lookup unavailable:', syncErr?.message || syncErr);
        return sendError(
          res,
          503,
          'EXCLUSION_CHECK_UNAVAILABLE',
          syncErr.message || EXCLUSION_CHECK_UNAVAILABLE_MESSAGE
        );
      }
      throw syncErr;
    }

    return res.status(200).json({
      success: true,
      data: {
        synced_count: summary.synced_count,
        qualified_count: summary.qualified_count,
        alternate_count: summary.alternate_count,
        excluded_blocked_count: summary.excluded_blocked_count,
        removed_excluded_count: summary.removed_excluded_count,
        flagged_count: summary.flagged_count,
        newly_qualified_count: summary.newly_qualified_count,
        progressive_pool_accrued: summary.progressive_pool_accrued,
        progressive_pool: summary.progressive_pool,
        last_full_sync_at: summary.last_full_sync_at,
      },
    });
  } catch (/** @type {any} */ err) {
    try {
      reportApiError(err, req);
    } catch (/** @type {any} */ _loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[freerolls/sync] error:', err);
    if (!res.headersSent) return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
  }
}
