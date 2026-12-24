/**
 * Public Privacy-Safe Freeroll Sponsor Impression / Click Beacon API
 * POST /api/commander/freerolls/[id]/sponsor-metric
 *
 * Accepts { metric: 'impression' | 'click' } and atomically increments aggregate
 * counters via `commander_freeroll_record_sponsor_metric`. ZERO PII stored.
 */
// Auth: PUBLIC (privacy-safe aggregate sponsor ROI counter beacon; zero PII)
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_METRICS = new Set(['impression', 'click']);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/[id]/sponsor-metric');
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
    res.setHeader('Cache-Control', 'no-store');
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'POST allowed');
    }

    const freerollId = req.query?.id;
    if (!freerollId || typeof freerollId !== 'string' || !UUID_RE.test(freerollId)) {
      return sendError(res, 400, 'INVALID_ID', 'Valid Freeroll UUID Required');
    }

    const metric = String(req.body?.metric || '').trim().toLowerCase();
    if (!VALID_METRICS.has(metric)) {
      return sendError(res, 400, 'INVALID_METRIC', 'metric Must Be impression Or click');
    }

    const supabase = getSupabase();
    const { data, error } = await supabase.rpc('commander_freeroll_record_sponsor_metric', {
      p_freeroll_id: freerollId,
      p_metric: metric,
    });
    if (error) throw error;

    if (!data || data.status === 'not_found') {
      return sendError(res, 404, 'NOT_FOUND', 'Public Active Freeroll Not Found');
    }
    if (data.status !== 'ok') {
      return sendError(res, 400, 'INVALID_METRIC', 'Unable To Record Sponsor Metric');
    }

    return res.status(200).json({
      success: true,
      data: {
        sponsor_impressions: Number(data.sponsor_impressions) || 0,
        sponsor_clicks: Number(data.sponsor_clicks) || 0,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[freerolls/sponsor-metric] error:', err);
    if (!res.headersSent) return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
  }
}
