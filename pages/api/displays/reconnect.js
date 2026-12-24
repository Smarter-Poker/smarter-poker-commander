/**
 * Paired TV Reconnect API
 * POST /api/commander/displays/reconnect
 *
 * A wall TV that has no usable credential (browser storage was reset, the
 * stored token was cleared or can no longer be verified) presents the reconnect
 * key the heartbeat left in its cookie jar and receives a fresh credential for
 * the SAME registered display. Nothing about the display changes: name, screen,
 * settings and room stay as staff saved them.
 *
 * Security invariants:
 * - The key is 32 random bytes; only its SHA-256 is stored, in the display row.
 * - The row must still exist in the key's room and be a registered TV.
 * - A room-wide revocation, or a revocation of this device at or after the key
 *   was issued (Unpair Stick, Replace Stick, Remove TV), is refused.
 * - No staff session, display setting or other device is readable from here.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  signDeviceCredential,
  readDeviceRevocationState,
  DEVICE_CREDENTIAL_TTL_MS,
} from '../../../src/lib/commander/deviceCredential';
import { isInternalPairingRow } from '../../../src/lib/commander/tvPairing';
import {
  readReconnectKeys,
  storedReconnectOf,
  reconnectSecretMatches,
  revokedSinceKey,
  clearReconnectCookie,
} from '../../../src/lib/commander/tvReconnect';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('displays/reconnect');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const REFUSED = { code: 'RECONNECT_UNAVAILABLE', message: 'This TV Has No Saved Pairing - Pair It From Commander' };

// Auth: PUBLIC - a wall TV has no staff login; it proves itself with the random reconnect key of a registered, non-revoked display.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Only POST Allowed' } });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const wanted = typeof body.device_id === 'string' && body.device_id.trim() ? body.device_id.trim() : null;
    const keys = readReconnectKeys(req, wanted).slice(0, 3);
    if (keys.length === 0) {
      return res.status(401).json({ success: false, error: REFUSED });
    }

    const supabase = getSupabase();
    let unavailable = false;
    for (const key of keys) {
      if (isInternalPairingRow({ device_id: key.device_id })) continue;
      const { data: display, error: readErr } = await supabase
        .from('commander_table_displays')
        .select('id, venue_id, device_id, device_name, device_type, display_mode, rotation_screens, clock_tournament_id, config')
        .eq('device_id', key.device_id)
        .eq('venue_id', Number(key.venue_id))
        .maybeSingle();
      if (readErr) {
        console.warn('[displays/reconnect] display read error:', readErr.message || readErr);
        unavailable = true;
        continue;
      }
      if (!display || isInternalPairingRow(display) || String(display.device_type || '').toLowerCase() !== 'tv') {
        clearReconnectCookie(req, res, key.device_id);
        continue;
      }
      const stored = storedReconnectOf(display.config?.telemetry);
      if (!reconnectSecretMatches(key.secret, stored)) continue;

      const now = Date.now();
      const revState = await readDeviceRevocationState(supabase, display.venue_id, now);
      if (revState.error) {
        console.warn('[displays/reconnect] revocation read failed:', revState.error?.message || revState.error);
        unavailable = true;
        continue;
      }
      if (revokedSinceKey(revState, display.device_id, stored.at)) {
        clearReconnectCookie(req, res, key.device_id);
        continue;
      }

      let token;
      try {
        token = signDeviceCredential({
          kind: 'tv',
          venue_id: display.venue_id,
          device_id: display.device_id,
          version: revState.version,
          issued_at: now,
        });
      } catch (signErr) {
        console.warn('[displays/reconnect] sign tv credential failed:', signErr?.message || signErr);
        unavailable = true;
        continue;
      }
      return res.status(200).json({
        success: true,
        data: {
          reconnected: true,
          device_credential: token,
          device_id: display.device_id,
          venue_id: display.venue_id,
          device_name: display.device_name || '',
          display_mode: display.display_mode || 'waitlist',
          rotation_screens: Array.isArray(display.rotation_screens) ? display.rotation_screens : [],
          clock_tournament_id: display.clock_tournament_id || null,
          stream_overlay: display.config?.stream_overlay || null,
          expires_at: new Date(now + DEVICE_CREDENTIAL_TTL_MS).toISOString(),
        },
      });
    }

    if (unavailable) {
      return res.status(503).json({ success: false, error: { code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Could Not Verify This Device - Try Again' } });
    }
    return res.status(401).json({ success: false, error: REFUSED });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error /displays/reconnect]', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
    }
  }
}
