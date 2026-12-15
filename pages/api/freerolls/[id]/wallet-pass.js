/**
 * Freeroll Native Apple Wallet & Google Wallet Pass Payload API
 * GET /api/commander/freerolls/[id]/wallet-pass
 *
 * Supports authenticated player Bearer token (getUser) OR staff session
 * (guardStaff + ?qualification_id=<uuid>).
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff, getUser } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { QUALIFICATION_COLUMNS } from '../../../../src/lib/commander/rewardPointsRetirement';
import { buildNativeWalletPassPayload } from '../../../../src/lib/commander/freerollCompliancePack';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/[id]/wallet-pass');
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
      res.setHeader('Allow', ['GET']);
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'GET allowed');
    }

    const freerollId = req.query?.id;
    if (!freerollId || typeof freerollId !== 'string' || !UUID_RE.test(freerollId)) {
      return sendError(res, 400, 'INVALID_ID', 'Valid Freeroll UUID Required');
    }

    let staff = null;
    let playerId = null;
    let qualificationId = null;

    if (req.headers?.['x-staff-session']) {
      const guard = await guardStaff(req, res);
      if (!guard) return;
      staff = guard;
      const rawQualId = req.query?.qualification_id;
      if (!rawQualId || typeof rawQualId !== 'string' || !UUID_RE.test(rawQualId)) {
        return sendError(res, 400, 'INVALID_ID', 'Valid qualification_id UUID Required For Staff Wallet Pass Lookup');
      }
      qualificationId = rawQualId;
    } else {
      const user = await getUser(req, res);
      if (!user) {
        return sendError(res, 401, 'AUTH_REQUIRED', 'Authentication Required');
      }
      playerId = user.id;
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
    if (staff && denyCrossVenue(res, staff, freeroll, 'Freeroll')) return;

    let qualQuery = supabase
      .from('commander_freeroll_qualifications')
      .select(QUALIFICATION_COLUMNS)
      .eq('freeroll_id', freerollId);

    if (qualificationId) {
      qualQuery = qualQuery.eq('id', qualificationId);
    } else {
      qualQuery = qualQuery.eq('player_id', playerId);
    }

    const [qualRes, venueRes] = await Promise.all([
      qualQuery.maybeSingle(),
      supabase
        .from('poker_venues')
        .select('id, name, address, city, state, zip, lat, lng, latitude, longitude')
        .eq('id', freeroll.venue_id)
        .maybeSingle(),
    ]);

    if (qualRes.error) throw qualRes.error;
    if (venueRes.error) {
      console.warn('[freerolls/wallet-pass] venue lookup error:', venueRes.error.message);
    }

    const qualification = qualRes.data;
    if (!qualification) {
      return sendError(res, 404, 'NOT_FOUND', 'Qualification Record Not Found For This Freeroll');
    }

    const proto = req.headers?.['x-forwarded-proto'] || 'https';
    const host = req.headers?.host || 'commander.smarter.poker';
    const origin = `${proto}://${host}`;

    const passPayload = buildNativeWalletPassPayload({
      freeroll,
      qualification,
      venue: venueRes.data || {},
      origin,
    });

    return res.status(200).json({
      success: true,
      data: passPayload,
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[freerolls/wallet-pass] error:', err);
    if (!res.headersSent) return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
  }
}
