/**
 * On-Demand TV Live Proof API
 * POST /api/commander/displays/proof
 *   - action: 'request' (staff with DISPLAY_ROLES): records proof_requested_at on device
 *   - default (paired TV via x-device-credential OR staff session): persists bounded
 *     structured live proof snapshot under `config.last_proof` (<4 KB total config)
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

// Auth: action='request' -> guardStaff + DISPLAY_ROLES; proof submit -> paired floor TV (resolveFloorCaller) OR guardStaff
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
    if (action !== 'request' && !req.headers['x-staff-session'] && req.headers[DEVICE_CREDENTIAL_HEADER]) {
      const devCaller = await resolveFloorCaller(req, getSupabase);
      if (devCaller.kind === 'error') {
        return res.status(devCaller.error.status).json({ success: false, error: devCaller.error });
      }
      if (devCaller.kind !== 'device') {
        return res.status(401).json({
          success: false,
          error: { code: 'AUTH_REQUIRED', message: 'A Staff Session Or A Paired Device Is Required' },
        });
      }
      caller = devCaller;
    } else {
      const staff = await guardStaff(req, res);
      if (!staff) return;
      caller = { kind: 'staff', venue_id: staff.venue_id, staff };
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
    // A table tablet or paired wall TV credential is bound to itself only and
    // cannot overwrite another device's live proof snapshot.
    if (
      caller.kind === 'device'
      && caller.device?.kind === 'tablet'
      && deviceId !== `tablet-${caller.venue_id}-table-${caller.device.table_number}`
    ) {
      return res.status(403).json({
        success: false,
        error: { code: 'WRONG_DEVICE', message: 'This Device Can Only Report Itself' },
      });
    }
    if (
      caller.kind === 'device'
      && caller.device?.kind === 'tv'
      && typeof caller.device.device_id === 'string'
      && deviceId !== caller.device.device_id
    ) {
      return res.status(403).json({
        success: false,
        error: { code: 'WRONG_DEVICE', message: 'This Wall TV Can Only Report Itself' },
      });
    }
    if (
      caller.kind === 'device'
      && caller.device?.kind === 'kiosk'
      && typeof caller.device.pairing_id === 'string'
      && caller.device.pairing_id.startsWith('tv-')
      && deviceId !== caller.device.pairing_id
    ) {
      return res.status(403).json({
        success: false,
        error: { code: 'WRONG_DEVICE', message: 'This Wall TV Can Only Report Itself' },
      });
    }

    const { data: existing, error: loadErr } = await supabase
      .from('commander_table_displays')
      .select('id, venue_id, device_id, device_name, config')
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
      if (caller.kind !== 'staff') {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Staff Session Required To Request Live Proof' },
        });
      }
      if (denyUnlessRole(res, caller.staff, DISPLAY_ROLES, 'Requesting Live TV Proof')) return;

      const nextCfg = { ...baseCfg, proof_requested_at: nowIso };
      const maxConfigBytes = baseCfg?.last_proof?.thumbnail_data_url ? 40000 : 4000;
      if (JSON.stringify(nextCfg).length > maxConfigBytes) {
        return res.status(400).json({ success: false, error: 'Display Config Size Limit Exceeded' });
      }
      const { error: reqErr } = await supabase
        .from('commander_table_displays')
        .update({ config: nextCfg })
        .eq('device_id', deviceId)
        .eq('venue_id', existing.venue_id);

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
    const maxConfigBytes = proof.thumbnail_data_url ? 40000 : 4000;
    while (JSON.stringify(nextCfg).length > maxConfigBytes && proof.visible_items.length > 0) {
      proof.visible_items.pop();
    }
    if (JSON.stringify(nextCfg).length > maxConfigBytes && proof.thumbnail_data_url) {
      delete proof.thumbnail_data_url;
    }
    const finalLimit = proof.thumbnail_data_url ? 40000 : 4000;
    if (JSON.stringify(nextCfg).length > finalLimit) {
      return res.status(400).json({ success: false, error: 'Display Config Size Limit Exceeded' });
    }

    const { error: saveErr } = await supabase
      .from('commander_table_displays')
      .update({ config: nextCfg })
      .eq('device_id', deviceId)
      .eq('venue_id', existing.venue_id);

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
