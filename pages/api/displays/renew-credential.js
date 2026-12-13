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
 * - For `kind: 'tv'` tokens, rotates `config.pairing_id` and revokes the
 *   superseded previous `pairing_id` so old tokens cannot linger.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  DEVICE_CREDENTIAL_TTL_MS,
  resolveFloorCaller,
  readDeviceCredentialVersion,
  signDeviceCredential,
  parseDeviceCredential,
  revokeSingleDeviceCredential,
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

    const revState = await readDeviceCredentialVersion(supabase, venueId);
    if (revState.error) {
      return res.status(503).json({
        success: false,
        error: { code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Could Not Renew Credential Right Now - Try Again' },
      });
    }

    const nowMs = Date.now();
    const rawRev = revState?.revoked_device_ids?.[display.device_id];
    const revTs = typeof rawRev === 'number' ? rawRev : (rawRev ? Date.parse(String(rawRev)) : NaN);
    const issueMs = Number.isFinite(revTs) && revTs >= nowMs ? revTs + 1 : nowMs;
    const nowIso = new Date(nowMs).toISOString();

    let nextToken;
    let parsedNext;
    try {
      nextToken = isDedicatedTv
        ? signDeviceCredential({
            kind: 'tv',
            venue_id: venueId,
            device_id: display.device_id,
            version: revState.version,
            issued_at: issueMs,
          })
        : signDeviceCredential({
            kind: 'kiosk',
            venue_id: venueId,
            table_number: null,
            version: revState.version,
            issued_at: issueMs,
            pairing_id: display.device_id,
          });
      parsedNext = parseDeviceCredential(nextToken, issueMs);
    } catch (signErr) {
      console.warn('[displays/renew-credential] sign error:', signErr?.message || signErr);
      return res.status(503).json({
        success: false,
        error: { code: 'SIGNING_UNAVAILABLE', message: 'Could Not Sign Renewed Credential Right Now' },
      });
    }

    const newPairingId = parsedNext?.credential?.pairing_id || null;
    const expiresAt = new Date(nowMs + DEVICE_CREDENTIAL_TTL_MS).toISOString();
    const baseCfg = display.config && typeof display.config === 'object' && !Array.isArray(display.config)
      ? { ...display.config }
      : {};
    const previousPairingId = isDedicatedTv && typeof baseCfg.pairing_id === 'string' && baseCfg.pairing_id.trim()
      ? baseCfg.pairing_id.trim()
      : null;

    if (isDedicatedTv && newPairingId) {
      baseCfg.pairing_id = newPairingId;
    }
    baseCfg.renewed_at = nowIso;

    const { error: updErr } = await supabase
      .from('commander_table_displays')
      .update({
        is_online: true,
        last_heartbeat: nowIso,
        config: baseCfg,
      })
      .eq('id', display.id)
      .eq('venue_id', venueId);

    if (updErr) {
      console.warn('[displays/renew-credential] display update error:', updErr.message || updErr);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Could Not Persist Renewed Credential' },
      });
    }

    // Revoke the superseded per-session pairing_id for dedicated TV tokens so
    // an older token cannot remain usable alongside the newly rotated session.
    if (previousPairingId && previousPairingId !== newPairingId && previousPairingId !== display.device_id) {
      try {
        const rev = await revokeSingleDeviceCredential(supabase, venueId, previousPairingId, { now: nowMs });
        if (rev?.error) {
          console.warn('[displays/renew-credential] old pairing_id revoke warning:', rev.error?.message || rev.error);
        }
      } catch (revErr) {
        console.warn('[displays/renew-credential] old pairing_id revoke exception:', revErr?.message || revErr);
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        device_credential: nextToken,
        device_id: display.device_id,
        venue_id: venueId,
        device_name: display.device_name || '',
        kind: isDedicatedTv ? 'tv' : 'kiosk',
        expires_at: expiresAt,
        renewed_at: nowIso,
      },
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
