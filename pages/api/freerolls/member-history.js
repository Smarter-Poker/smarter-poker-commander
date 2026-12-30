/**
 * Member Freeroll History & Reliability API
 * GET /api/commander/freerolls/member-history?player_id=<uuid>
 *
 * Venue-scoped staff lookup returning a player's qualification history across
 * this venue's freerolls along with show-up / repeat no-show reliability metrics.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { QUALIFICATION_COLUMNS } from '../../../src/lib/commander/rewardPointsRetirement';
import { computeNoShowReliability } from '../../../src/lib/commander/freerollOperations';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/member-history');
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
      res.setHeader('Allow', 'GET');
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'GET allowed');
    }

    const guard = await guardStaff(req, res);
    if (!guard) return;

    const venueId = parseInt(guard.venue_id, 10);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return sendError(res, 403, 'FORBIDDEN', 'Staff Venue Context Required');
    }

    const playerId = req.query?.player_id;
    if (typeof playerId !== 'string' || !UUID_RE.test(playerId)) {
      return sendError(res, 400, 'INVALID_ID', 'Valid player_id UUID Required');
    }

    const supabase = getSupabase();

    // Load all freerolls strictly scoped to this venue first so cross-venue events can never leak.
    const freerollById = new Map();
    const pageSize = 500;
    for (let from = 0; from < 5000; from += pageSize) {
      const { data: frPage, error: frErr } = await supabase
        .from('commander_freerolls')
        .select('id, venue_id, name, status, scheduled_date, prize_pool, qualification_type, created_at')
        .eq('venue_id', venueId)
        .range(from, from + pageSize - 1);
      if (frErr) throw frErr;
      const list = frPage || [];
      for (const fr of list) {
        freerollById.set(fr.id, fr);
      }
      if (list.length < pageSize) break;
    }

    const venueFreerollIds = Array.from(freerollById.keys());
    const rawQuals = [];
    const selectCols = `${QUALIFICATION_COLUMNS},attendance:commander_freeroll_attendance(registered_at,checked_in_at)`;

    const idChunkSize = 200;
    for (let i = 0; i < venueFreerollIds.length; i += idChunkSize) {
      const idSlice = venueFreerollIds.slice(i, i + idChunkSize);
      const { data: qRows, error: qErr } = await supabase
        .from('commander_freeroll_qualifications')
        .select(selectCols).neq('commander_unlisted', true)
        .eq('player_id', playerId)
        .in('freeroll_id', idSlice)
        .limit(500);
      if (qErr) throw qErr;
      rawQuals.push(...(qRows || []));
    }

    const history = rawQuals
      .map((row) => {
        const fr = freerollById.get(row.freeroll_id) || null;
        const att = Array.isArray(row.attendance) ? row.attendance[0] : row.attendance;
        return {
          ...row,
          attendance: att || null,
          registered_at: att?.registered_at || null,
          checked_in_at: att?.checked_in_at || null,
          freeroll_name: fr?.name || 'Freeroll',
          freeroll_status: fr?.status || null,
          scheduled_date: fr?.scheduled_date || null,
          prize_pool: Number(fr?.prize_pool) || 0,
          qualification_type: fr?.qualification_type || null,
        };
      })
      .sort((a, b) => {
        const ta = new Date(a.scheduled_date || a.created_at || 0).getTime();
        const tb = new Date(b.scheduled_date || b.created_at || 0).getTime();
        return tb - ta;
      });

    const reliability = computeNoShowReliability(history, { enabled: true });

    return res.status(200).json({
      success: true,
      data: {
        history,
        reliability,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[freerolls/member-history] error:', err);
    if (!res.headersSent) return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
  }
}
