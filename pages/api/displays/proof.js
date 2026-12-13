/**
 * On-Demand TV Live Proof API
 * POST /api/commander/displays/proof
 *   - action: 'request' (staff with DISPLAY_ROLES): records proof_requested_at on device
 *   - default (paired TV via x-device-credential OR staff session): persists bounded
 *     structured live proof snapshot under `config.last_proof` (<4 KB total config)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { resolveFloorCaller } from '../../../src/lib/commander/deviceCredential';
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

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const supabase = getSupabase();
    const caller = await resolveFloorCaller(req, supabase);
    if (caller.kind === 'error') {
      return res.status(caller.error.status).json({ success: false, error: caller.error });
    }
    if (caller.kind !== 'staff' && caller.kind !== 'device') {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'A Staff Session Or A Paired Device Is Required' },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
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
    const action = String(body.action || 'submit').trim().toLowerCase();

    if (action === 'request') {
      if (caller.kind !== 'staff') {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Staff Session Required To Request Live Proof' },
        });
      }
      if (denyUnlessRole(res, caller.staff, DISPLAY_ROLES, 'Requesting Live TV Proof')) return;

      const nextCfg = { ...baseCfg, proof_requested_at: nowIso };
      if (JSON.stringify(nextCfg).length > 4000) {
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
    while (JSON.stringify(nextCfg).length > 4000 && proof.visible_items.length > 0) {
      proof.visible_items.pop();
    }
    if (JSON.stringify(nextCfg).length > 4000) {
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
