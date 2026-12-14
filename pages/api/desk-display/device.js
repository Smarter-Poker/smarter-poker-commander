/**
 * Counter Screen pairing - iPad side (2026-12-13).
 *
 * POST /api/commander/desk-display/device
 *   { action: 'claim', code }  Redeem the single-use 6-character code a staff
 *                              desk is showing. Returns a signed desk-display
 *                              token, the club name and the channel key.
 *   { action: 'status' }       With header x-desk-display-token. Answers 401
 *                              DESK_DISPLAY_UNPAIRED once staff unpair the
 *                              desk or pair another iPad to it.
 *
 * No player, member or staff data is ever returned here: only the club name,
 * the desk label and the realtime channel key for this one pairing.
 */
// Auth: PUBLIC - a counter iPad has no staff login; it proves itself with a single-use staff-issued pair code, then a signed, revocable desk-display token.
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { logAction } from '../../../src/lib/commander/audit';
import { DESK_VERSION_COLUMNS, patchDeskKeyIfUnchanged } from '../../../src/lib/commander/deskCustomizationWrite';
import {
  DESK_DISPLAY_STATE_KEY,
  DESK_DISPLAY_TOKEN_HEADER,
  claimPendingCode,
  deskChannelKey,
  isTokenPairingActive,
  normalizePairCode,
  signDeskDisplayToken,
  verifyDeskDisplayToken,
} from '../../../src/lib/commander/deskDisplayPairing';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('desk-display/device'));
  }
  return _supabase;
}

function fail(res, status, code, message) {
  return res.status(status).json({ success: false, error: { code, message } });
}

function stateOf(row) {
  return row && row.desk_customization && typeof row.desk_customization === 'object'
    ? row.desk_customization[DESK_DISPLAY_STATE_KEY]
    : null;
}

async function venueName(supabase, venueId) {
  try {
    const { data, error } = await supabase.from('poker_venues').select('name').eq('id', venueId).maybeSingle();
    // The club name is decoration: without it the screen says "Welcome To Club".
    if (error) {
      console.warn('[desk-display/device] venue name lookup failed:', error.message || error);
      return null;
    }
    const name = String(data?.name || '').trim();
    return name.slice(0, 120) || null;
  } catch {
    return null;
  }
}

/** The one room whose desk is showing this code, or null. */
async function findRoomByCode(supabase, code) {
  const { data, error } = await supabase
    .from('commander_venue_settings')
    .select(`venue_id, ${DESK_VERSION_COLUMNS}`)
    .not(`desk_customization->${DESK_DISPLAY_STATE_KEY}->pending->${code}`, 'is', null)
    .limit(2);
  if (error) return { error };
  const rows = Array.isArray(data) ? data : [];
  // Two rooms holding the same live code is refused rather than guessed.
  return { row: rows.length === 1 ? rows[0] : null };
}

async function handleClaim(req, res, body) {
  const code = normalizePairCode(String(body.code || ''));
  if (!code) return fail(res, 400, 'INVALID_CODE', 'Enter The 6-Character Code Shown On The Staff Screen');
  const supabase = getSupabase();

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const found = await findRoomByCode(supabase, code);
    if (found.error) return fail(res, 503, 'STATE_UNAVAILABLE', 'Could Not Check The Code. Try Again.');
    if (!found.row) return fail(res, 404, 'CODE_NOT_FOUND', 'That Code Is Not Valid Or Has Expired');
    const venueId = found.row.venue_id;
    const claimed = claimPendingCode(stateOf(found.row), code);
    if (claimed.error) return fail(res, 404, 'CODE_NOT_FOUND', 'That Code Is Not Valid Or Has Expired');
    const write = await patchDeskKeyIfUnchanged(supabase, {
      venueId,
      readRow: found.row,
      path: [DESK_DISPLAY_STATE_KEY],
      value: claimed.state,
    });
    if (write.error) throw write.error;
    if (!write.ok) continue; // another write landed first: read again
    const token = signDeskDisplayToken({
      venueId,
      deskId: claimed.device.desk_id,
      pairingId: claimed.pairing_id,
      pairedAt: claimed.device.paired_at,
    });
    await logAction(
      { action: 'desk_display_paired', category: 'settings' },
      { venueId, staffId: null, targetType: 'commander_device', targetId: claimed.device.desk_id, metadata: { code_last2: code.slice(-2) } },
    ).catch(() => {});
    return res.status(200).json({
      success: true,
      data: {
        token,
        venue_id: Number(venueId) || venueId,
        venue_name: await venueName(supabase, venueId),
        desk_label: claimed.device.desk_label,
        channel_key: deskChannelKey(venueId, claimed.pairing_id),
      },
    });
  }
  return fail(res, 409, 'DESK_CHANGED', 'Please Try The Code Again');
}

async function handleStatus(req, res, body) {
  const headerToken = req.headers?.[DESK_DISPLAY_TOKEN_HEADER];
  const raw = typeof headerToken === 'string' && headerToken ? headerToken : String(body.token || '');
  const verified = verifyDeskDisplayToken(raw);
  if (!verified.ok) {
    if (verified.code === 'SIGNING_UNAVAILABLE') return fail(res, 503, 'SIGNING_UNAVAILABLE', 'Pairing Check Unavailable. Retrying.');
    return fail(res, 401, 'DESK_DISPLAY_UNPAIRED', 'This Screen Is Not Paired');
  }
  const { payload } = verified;
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('commander_venue_settings')
    .select(DESK_VERSION_COLUMNS)
    .eq('venue_id', payload.vn)
    .maybeSingle();
  // Could not tell is not "still paired": the screen keeps its token and asks again.
  if (error) return fail(res, 503, 'STATE_UNAVAILABLE', 'Pairing Check Unavailable. Retrying.');
  if (!isTokenPairingActive(stateOf(data), payload)) {
    return fail(res, 401, 'DESK_DISPLAY_UNPAIRED', 'This Screen Was Unpaired By Staff');
  }
  const state = stateOf(data);
  const label = state?.devices?.[payload.d]?.desk_label || 'Front Desk';
  return res.status(200).json({
    success: true,
    data: {
      paired: true,
      venue_id: Number(payload.vn) || payload.vn,
      venue_name: await venueName(supabase, payload.vn),
      desk_label: String(label).slice(0, 40),
      channel_key: deskChannelKey(payload.vn, payload.d),
    },
  });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return fail(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '');
    if (action === 'claim') {
      // Pair codes are 6 characters from 32 symbols: 10 tries a minute per
      // address makes guessing a live 10-minute code hopeless.
      if (!applyRateLimit(req, res, { ...LIMITS.auth, scope: ':desk-claim' })) return;
      return await handleClaim(req, res, body);
    }
    if (action === 'status') {
      if (!applyRateLimit(req, res, { ...LIMITS.read, scope: ':desk-status' })) return;
      return await handleStatus(req, res, body);
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    return fail(res, 400, 'UNKNOWN_ACTION', 'Unsupported Counter Screen Action');
  } catch (err) {
    try { reportApiError(err, req); } catch { /* logging must not throw */ }
    console.warn('[API Error /desk-display/device]', err?.message || err);
    if (!res.headersSent) return fail(res, 500, 'SERVER_ERROR', 'Internal Server Error');
  }
}
