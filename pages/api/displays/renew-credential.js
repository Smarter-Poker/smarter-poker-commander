/**
 * Zero-Downtime TV Credential Auto-Renewal API
 * POST /api/commander/displays/renew-credential
 *
 * Allows a currently valid, non-revoked paired wall TV (`kind: 'tv'` or `/tv`
 * `kind: 'kiosk'` bound to `tv-*`) to silently refresh its 180-day floor device
 * credential before expiration so 24/7 poker-room displays never abruptly drop
 * back to the pairing screen on day 181.
 *
 * Security invariants:
 * - Requires a valid, non-revoked TV device credential (`x-device-credential`);
 *   rejects unauthenticated, forged, expired, revoked, or table-tablet callers
 *   before initializing Supabase (lazy `getSupabase`).
 * - Confirms the target `commander_table_displays` row still exists in the
 *   caller's venue and is not an internal pairing beacon.
 * - Mints a fresh 180-day credential bound to the exact same `(venue_id, device_id)`.
 * - Preserves the original pairing identity and credential version; never
 *   revokes an acknowledged-or-lost token or overwrites display settings.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  resolveFloorCaller,
  DEVICE_CREDENTIAL_RENEWAL_WINDOW_MS,
  renewTvHeartbeatCredential,
} from '../../../src/lib/commander/deviceCredential';
import { isInternalPairingRow } from '../../../src/lib/commander/tvPairing';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('displays/renew-credential');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: DEVICE - requires valid non-revoked paired wall TV credential
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only POST Allowed' },
      });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const caller = await resolveFloorCaller(req, getSupabase);
    if (caller.kind === 'error') {
      return res.status(caller.error.status).json({
        success: false,
        error: caller.error,
      });
    }
    if (caller.kind !== 'device') {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'A Paired Wall TV Credential Is Required' },
      });
    }

    const dev = caller.device;
    const isDedicatedTv = dev.kind === 'tv' && Boolean(dev.device_id);
    const isShortTvKiosk = dev.kind === 'kiosk'
      && typeof dev.pairing_id === 'string'
      && dev.pairing_id.startsWith('tv-');

    if (!isDedicatedTv && !isShortTvKiosk) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Only Paired Wall TV Credentials Can Be Renewed Here' },
      });
    }

    const venueId = caller.venue_id;
    const targetDeviceId = isDedicatedTv ? dev.device_id : dev.pairing_id;
    if (!targetDeviceId || isInternalPairingRow({ device_id: targetDeviceId })) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Display Not Found' },
      });
    }

    const supabase = getSupabase();
    const { data: display, error: readErr } = await supabase
      .from('commander_table_displays')
      .select('id, venue_id, device_id, device_name, device_type, config')
      .eq('device_id', targetDeviceId)
      .eq('venue_id', venueId)
      .maybeSingle();

    if (readErr) {
      console.warn('[displays/renew-credential] display read error:', readErr.message || readErr);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Could Not Verify Display Registration' },
      });
    }
    if (!display || isInternalPairingRow(display)) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Display Not Registered' },
      });
    }

    // Compatibility for already-loaded clients. The registered heartbeat owns
    // automatic renewal; both entry points use the same original identity.
    // Revalidate live before minting a new 180-day token so cross-instance
    // revocations committed after the initial check are never bypassed.
    const latest = await resolveFloorCaller(req, getSupabase, { live: true });
    if (latest.kind === 'error') return res.status(latest.error.status).json({ success: false, error: latest.error });
    if (latest.kind !== 'device') return res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'A Paired Wall TV Credential Is Required' } });
    const renewal = await renewTvHeartbeatCredential(req, latest, targetDeviceId, supabase);
    if (!renewal) {
      if (dev.expires_at - Date.now() <= DEVICE_CREDENTIAL_RENEWAL_WINDOW_MS) {
        return res.status(503).json({ success: false, error: { code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Credential Renewal Was Not Confirmed' } });
      }
      return res.status(200).json({ success: true, data: { renewed: false, reason: 'not_due', device_id: targetDeviceId, venue_id: venueId, expires_at: new Date(dev.expires_at).toISOString() } });
    }
    return res.status(200).json({
      success: true,
      data: { renewed: true, device_credential: renewal.token, device_id: renewal.device_id, venue_id: renewal.venue_id, device_name: display.device_name || '', kind: dev.kind, expires_at: renewal.expires_at },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error /displays/renew-credential]', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
