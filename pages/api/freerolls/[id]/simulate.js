// @ts-check
/**
 * Safe Dry-Run Freeroll Event-Day Simulator API
 * POST /api/commander/freerolls/[id]/simulate
 *
 * Strictly READ-ONLY: zero database writes, zero notifications.
 * Evaluates live qualifications (or a realistic 24-player sample cohort if empty)
 * under optional what-if overrides (qualification_threshold, prize_pool,
 * off_peak_multiplier, seats_per_table, base_chips, max_qualifiers).
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { QUALIFICATION_COLUMNS } from '../../../../src/lib/commander/rewardPointsRetirement';
import { simulateFreerollEventDay } from '../../../../src/lib/commander/freerollPhase5Engine';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/[id]/simulate');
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

    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'POST Allowed');
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const guard = await guardStaff(req, res);
    if (!guard) return;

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
      console.error('[freerolls/simulate] Freeroll lookup error:', frErr.message || frErr);
      throw frErr;
    }
    if (!freeroll) {
      return sendError(res, 404, 'NOT_FOUND', 'Freeroll Not Found');
    }
    if (denyCrossVenue(res, guard, freeroll, 'Freeroll')) return;

    const { data: qualifications, error: qualErr } = await supabase
      .from('commander_freeroll_qualifications')
      .select(QUALIFICATION_COLUMNS)
      .eq('freeroll_id', freeroll.id)
      .limit(1000);

    if (qualErr) {
      console.error('[freerolls/simulate] Qualifications lookup error:', qualErr.message || qualErr);
      throw qualErr;
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const rawOverrides =
      body.overrides && typeof body.overrides === 'object' ? body.overrides : body;

    /** @type {Record<string, number>} */
    const overrides = {};
    for (const key of [
      'qualification_threshold',
      'prize_pool',
      'off_peak_multiplier',
      'seats_per_table',
      'base_chips',
      'max_qualifiers',
      'estimated_hourly_room_revenue',
    ]) {
      if (rawOverrides[key] !== undefined && rawOverrides[key] !== null && rawOverrides[key] !== '') {
        const num = Number(rawOverrides[key]);
        if (!Number.isFinite(num) || num < 0 || num > 100000000) {
          return sendError(res, 400, 'VALIDATION_ERROR', `Invalid Numeric Override For ${key}`);
        }
        overrides[key] = num;
      }
    }

    const simulation = simulateFreerollEventDay({
      freeroll,
      rows: qualifications || [],
      overrides,
    });

    return res.status(200).json({
      success: true,
      data: simulation,
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[freerolls/simulate] Error reporting failed:', _loggingErr?.message || _loggingErr);
    }
    if (!res.headersSent) {
      return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
    }
  }
}
