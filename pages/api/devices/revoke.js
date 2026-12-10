/**
 * Floor Device Registry & Remote Kill-Switch API
 * GET  /api/commander/devices/revoke - List registered floor tablets/kiosks & revoked tokens
 * POST /api/commander/devices/revoke - Register, remotely revoke/lock, or restore a floor device
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { logAction } from '../../../src/lib/commander/audit';
import { createServerTimer } from '../../../src/lib/commander/concurrencyAndSchema';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { DESK_CONFLICT_BODY, patchDeskKeyIfUnchanged } from '../../../src/lib/commander/deskCustomizationWrite';

const MAX_DEVICES_PER_VENUE = 150;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('devices/revoke');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      timer.flush();
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) {
      return;
    }

    const staff = await guardManager(req, res);
    if (!staff) return;

    const venueId = Number(staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    const supabase = getSupabase();
    const { data: settingsRow, error: readErr } = await supabase
      .from('commander_venue_settings')
      .select('venue_id, desk_customization, updated_at')
      .eq('venue_id', venueId)
      .maybeSingle();

    if (readErr) {
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Load Device Registry' },
      });
    }

    const desk =
      settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
        ? settingsRow.desk_customization
        : {};
    const tcConfig = desk.tc_config && typeof desk.tc_config === 'object' ? desk.tc_config : {};
    const devices = Array.isArray(tcConfig.device_registry) ? tcConfig.device_registry : [];

    if (req.method === 'GET') {
      timer.flush();
      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          devices,
          active_count: devices.filter((d) => d.status !== 'revoked').length,
          revoked_count: devices.filter((d) => d.status === 'revoked').length,
        },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '').trim().toLowerCase();
    const nowIso = new Date().toISOString();
    const actorName = staff.display_name || staff.name || 'Manager';

    let nextDevices = [...devices];
    let targetDevice = null;

    if (action === 'register') {
      const deviceName = String(body.device_name || '').trim().slice(0, 80);
      const deviceType = String(body.device_type || 'tablet').trim().toLowerCase().slice(0, 32);
      if (!deviceName) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Device Name Is Required' },
        });
      }
      const deviceId =
        typeof body.device_id === 'string' && body.device_id.trim()
          ? body.device_id.trim().slice(0, 64)
          : `dev_${crypto.randomBytes(6).toString('hex')}`;
      targetDevice = {
        device_id: deviceId,
        device_name: deviceName,
        device_type: deviceType,
        table_number: body.table_number ?? null,
        status: 'active',
        registered_at: nowIso,
        registered_by: actorName,
        revoked_at: null,
        revoked_by: null,
        revoke_reason: null,
      };
      nextDevices = [targetDevice, ...nextDevices.filter((d) => d.device_id !== deviceId)].slice(
        0,
        MAX_DEVICES_PER_VENUE
      );
    } else if (action === 'revoke' || action === 'restore') {
      const deviceId = String(body.device_id || '').trim();
      if (!deviceId) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Device ID Is Required' },
        });
      }
      const idx = nextDevices.findIndex((d) => d.device_id === deviceId);
      if (idx === -1) {
        timer.flush();
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Registered Device Not Found' },
        });
      }
      const existing = nextDevices[idx];
      targetDevice = action === 'revoke'
        ? {
            ...existing,
            status: 'revoked',
            revoked_at: nowIso,
            revoked_by: actorName,
            revoke_reason: String(body.reason || 'Remote Kill Switch Activated').trim().slice(0, 200),
          }
        : {
            ...existing,
            status: 'active',
            revoked_at: null,
            revoked_by: null,
            revoke_reason: null,
            restored_at: nowIso,
            restored_by: actorName,
          };
      nextDevices[idx] = targetDevice;
    } else {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid Device Registry Action' },
      });
    }

    // 2026-12-10 (lane CMD-RPC): the registry was changed on the copy read,
    // so it is patched onto that version only (409 when another save landed in
    // between). The device credential version and the rest of
    // desk_customization are no longer rewritten by this save.
    const deskSave = await patchDeskKeyIfUnchanged(supabase, {
      venueId,
      readRow: settingsRow || null,
      path: ['tc_config', 'device_registry'],
      value: nextDevices,
      updatedBy: null,
    });
    if (deskSave.conflict) {
      timer.flush();
      return res.status(409).json(DESK_CONFLICT_BODY);
    }
    const saveErr = deskSave.error || null;

    if (saveErr) {
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Persist Device Registry' },
      });
    }

    try {
      await logAction(
        { action: `device_${action}`, category: 'settings' },
        {
          venueId,
          staffId: staff.id,
          targetType: 'commander_device',
          targetId: String(targetDevice.device_id),
          targetName: targetDevice.device_name,
          metadata: {
            device_name: targetDevice.device_name,
            status: targetDevice.status,
            reason: targetDevice.revoke_reason || null,
          },
          req,
        }
      );
    } catch (auditErr) {
      console.warn('[devices/revoke] audit log warning:', auditErr?.message || auditErr);
    }

    timer.flush();
    return res.status(200).json({
      success: true,
      data: {
        device: targetDevice,
        devices: nextDevices,
      },
    });
  } catch (err) {
    reportApiError(err, req);
    timer.flush();
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
