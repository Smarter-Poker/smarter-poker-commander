import { fitsTvConfig } from '../../../src/lib/commander/tvConfigBudget';
/**
 * On-Demand TV Live Proof API
 * POST /api/commander/displays/proof
 *   - action: 'request' (staff with DISPLAY_ROLES): records proof_requested_at on device
 *   - default (paired TV via x-device-credential OR staff session): persists bounded
 *     structured live proof snapshot under `config.last_proof` (separate summary and photo limits)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { resolveFloorCaller, DEVICE_CREDENTIAL_HEADER } from '../../../src/lib/commander/deviceCredential';
import { denyUnlessRole, DISPLAY_ROLES } from '../../../src/lib/commander/roleGuard';
import { isSameVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { sanitizeLiveProofPayload } from '../../../src/lib/commander/tvLiveProof';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('displays/proof');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: action='request' -> guardStaff + DISPLAY_ROLES; proof submit -> paired wall TV (resolveFloorCaller) OR guardStaff + DISPLAY_ROLES
function hasHeader(req, name) {
  const headers = req?.headers;
  if (!headers || typeof headers !== 'object') return false;
  if (headers[name]) return true;
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower && v) return true;
  }
  return false;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || 'submit').trim().toLowerCase();

    let caller = null;
    if (action !== 'request' && hasHeader(req, DEVICE_CREDENTIAL_HEADER)) {
      // resolveFloorCaller accepts a valid staff session OR falls back cleanly
      // to a valid device credential when x-staff-session is stale/expired.
      const floorCaller = await resolveFloorCaller(req, getSupabase);
      if (floorCaller.kind === 'error') {
        return res.status(floorCaller.error.status).json({ success: false, error: floorCaller.error });
      }
      if (floorCaller.kind !== 'device' && floorCaller.kind !== 'staff') {
        return res.status(401).json({
          success: false,
          error: { code: 'AUTH_REQUIRED', message: 'A Staff Session Or A Paired Wall TV Credential Is Required' },
        });
      }
      caller = floorCaller;
    } else {
      const staff = await guardStaff(req, res);
      if (!staff) return;
      caller = { kind: 'staff', venue_id: staff.venue_id, staff };
    }

    // Enforce strict RBAC and device-kind isolation before reading any DB row.
    if (action === 'request') {
      if (caller.kind !== 'staff') {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Staff Session Required To Request Live Proof' },
        });
      }
      if (denyUnlessRole(res, caller.staff, DISPLAY_ROLES, 'Requesting Live TV Proof')) return;
    } else if (caller.kind === 'staff') {
      if (denyUnlessRole(res, caller.staff, DISPLAY_ROLES, 'Submitting Live TV Proof')) return;
    } else if (caller.kind === 'device') {
      const dev = caller.device || {};
      const isDedicatedTv = dev.kind === 'tv'
        && typeof dev.device_id === 'string'
        && Boolean(dev.device_id.trim());
      const isShortTvKiosk = dev.kind === 'kiosk'
        && typeof dev.pairing_id === 'string'
        && dev.pairing_id.startsWith('tv-');
      if (!isDedicatedTv && !isShortTvKiosk) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'DEVICE_KIND_NOT_ALLOWED',
            message: 'Only Paired Wall TV Credentials Can Submit Live TV Proof',
          },
        });
      }
    }

    const supabase = getSupabase();

    const deviceId = typeof body.device_id === 'string' ? body.device_id.trim().slice(0, 128) : '';
    if (!deviceId) {
      return res.status(400).json({ success: false, error: 'Device ID Is Required' });
    }
    if (
      body.venue_id !== undefined
      && body.venue_id !== null
      && body.venue_id !== ''
      && !isSameVenue({ venue_id: caller.venue_id }, { venue_id: body.venue_id })
    ) {
      return res.status(403).json({
        success: false,
        error: { code: 'WRONG_VENUE', message: 'Display Belongs To A Different Venue' },
      });
    }
    // A paired wall TV credential is strictly bound to its own device_id and
    // cannot overwrite another TV's live proof snapshot.
    if (caller.kind === 'device') {
      const boundDeviceId = caller.device.kind === 'tv'
        ? caller.device.device_id
        : caller.device.pairing_id;
      if (deviceId !== boundDeviceId) {
        return res.status(403).json({
          success: false,
          error: { code: 'WRONG_DEVICE', message: 'This Wall TV Can Only Report Itself' },
        });
      }
    }

    const { data: existing, error: loadErr } = await supabase
      .from('commander_table_displays')
      .select('id, venue_id, device_id, device_name, config, updated_at')
      .eq('device_id', deviceId)
      .maybeSingle();

    if (loadErr) {
      console.warn('[displays/proof] load error:', loadErr.message || loadErr);
      return res.status(500).json({ success: false, error: 'Failed To Load Display' });
    }
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Display Not Found' });
    }
    if (!isSameVenue({ venue_id: caller.venue_id }, existing)) {
      return res.status(403).json({
        success: false,
        error: { code: 'WRONG_VENUE', message: 'Display Belongs To A Different Venue' },
      });
    }

    const baseCfg = existing.config && typeof existing.config === 'object' && !Array.isArray(existing.config)
      ? { ...existing.config }
      : {};
    const nowIso = new Date().toISOString();

    if (action === 'request') {
      const nextCfg = { ...baseCfg, proof_requested_at: nowIso };
      if (!fitsTvConfig(nextCfg)) {
        return res.status(400).json({ success: false, error: 'Display Config Size Limit Exceeded' });
      }
      let write = supabase
        .from('commander_table_displays')
        .update({ config: nextCfg })
        .eq('device_id', deviceId)
        .eq('venue_id', existing.venue_id);
      if (existing.updated_at) write = write.eq('updated_at', existing.updated_at);
      const { data: saved, error: reqErr } = await write.select('id').maybeSingle();
      if (!reqErr && !saved) return res.status(409).json({ success: false, error: 'TV Changed During Capture' });

      if (reqErr) {
        console.warn('[displays/proof] request update error:', reqErr.message || reqErr);
        return res.status(500).json({ success: false, error: 'Failed To Request Live Proof' });
      }
      return res.status(200).json({
        success: true,
        data: {
          device_id: deviceId,
          proof_requested_at: nowIso,
        },
      });
    }

    // Submit structured live proof snapshot from a paired TV or staff verifier
    const rawProof = body.proof && typeof body.proof === 'object' ? body.proof : body;
    const cleaned = sanitizeLiveProofPayload(rawProof, nowIso);
    if (!cleaned.ok) {
      return res.status(400).json({ success: false, error: cleaned.error });
    }

    const proof = { ...cleaned.proof, visible_items: [...cleaned.proof.visible_items] };
    const nextCfg = { ...baseCfg, last_proof: proof };
    while (!fitsTvConfig(nextCfg) && proof.visible_items.length > 0) {
      proof.visible_items.pop();
    }
    if (!fitsTvConfig(nextCfg) && proof.thumbnail_data_url) {
      delete proof.thumbnail_data_url;
    }
    if (!fitsTvConfig(nextCfg)) {
      return res.status(400).json({ success: false, error: 'Display Config Size Limit Exceeded' });
    }

    let write = supabase
      .from('commander_table_displays')
      .update({ config: nextCfg })
      .eq('device_id', deviceId)
      .eq('venue_id', existing.venue_id);
    if (existing.updated_at) write = write.eq('updated_at', existing.updated_at);
    const { data: saved, error: saveErr } = await write.select('id').maybeSingle();
    if (!saveErr && !saved) return res.status(409).json({ success: false, error: 'TV Changed During Capture' });

    if (saveErr) {
      console.warn('[displays/proof] save error:', saveErr.message || saveErr);
      return res.status(500).json({ success: false, error: 'Failed To Save Live Proof' });
    }

    return res.status(200).json({
      success: true,
      data: {
        device_id: deviceId,
        last_proof: proof,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error /displays/proof]', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
