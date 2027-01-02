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
import {
  extractPairingId,
  invalidateDeviceRevocationCache,
  pruneRevokedDeviceIds,
} from '../../../src/lib/commander/deviceCredential';
import { isClubJaqkDemoStaff } from '../../../src/lib/commander/clubJaqkDemo24x7';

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
    const rawAction = String(body.action || '').trim().toLowerCase();
    const action = rawAction || ((body.device_id || body.table_number !== undefined) ? 'revoke' : '');
    if (isClubJaqkDemoStaff(staff) && action === 'revoke') {
      timer.flush();
      return res.status(403).json({
        success: false,
        demo_protected: true,
        error: {
          code: 'DEMO_PROTECTED',
          message: 'Remote Tablet Kill-Switch Is Locked On The Shared 24/7 Club JAQK Sample Floor',
        },
      });
    }
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const actorName = staff.display_name || staff.name || 'Manager';

    let nextDevices = [...devices];
    let targetDevice = null;
    const curRevokedIds =
      tcConfig.revoked_device_ids && typeof tcConfig.revoked_device_ids === 'object' && !Array.isArray(tcConfig.revoked_device_ids)
        ? { ...tcConfig.revoked_device_ids }
        : {};
    const curRevokedTables =
      tcConfig.revoked_table_versions && typeof tcConfig.revoked_table_versions === 'object' && !Array.isArray(tcConfig.revoked_table_versions)
        ? { ...tcConfig.revoked_table_versions }
        : {};
    let nextRevokedIds = { ...curRevokedIds };
    let nextRevokedTables = { ...curRevokedTables };
    let revokedDeviceIdToDeactivate = null;
    let revokedTableNum = null;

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
      delete nextRevokedIds[deviceId];
      const extracted = extractPairingId(deviceId);
      if (extracted) delete nextRevokedIds[extracted];
    } else if (action === 'revoke' || action === 'restore') {
      const deviceId = String(body.device_id || '').trim();
      const rawTableNum = body.table_number !== undefined && body.table_number !== null && body.table_number !== ''
        ? Number(body.table_number)
        : null;
      const hasExplicitTable = Number.isInteger(rawTableNum) && rawTableNum >= 1 && rawTableNum <= 9999;

      if (!deviceId && !(action === 'revoke' && hasExplicitTable)) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Device ID Is Required' },
        });
      }

      const idx = deviceId
        ? nextDevices.findIndex((d) => d?.device_id === deviceId || d?.id === deviceId)
        : -1;
      const extractedPid = deviceId ? extractPairingId(deviceId) : null;

      if (action === 'restore') {
        if (idx === -1 && !Object.prototype.hasOwnProperty.call(nextRevokedIds, deviceId) && !(extractedPid && Object.prototype.hasOwnProperty.call(nextRevokedIds, extractedPid))) {
          timer.flush();
          return res.status(404).json({
            success: false,
            error: { code: 'NOT_FOUND', message: 'Registered Device Not Found' },
          });
        }
        delete nextRevokedIds[deviceId];
        if (extractedPid) delete nextRevokedIds[extractedPid];
        if (idx !== -1) {
          targetDevice = {
            ...nextDevices[idx],
            status: 'active',
            revoked_at: null,
            revoked_by: null,
            revoke_reason: null,
            restored_at: nowIso,
            restored_by: actorName,
          };
          nextDevices[idx] = targetDevice;
        } else {
          targetDevice = {
            device_id: deviceId,
            device_name: deviceId,
            status: 'active',
            restored_at: nowIso,
            restored_by: actorName,
          };
        }
      } else {
        // C-10: Remote kill-switch — atomically write tc_config.revoked_device_ids[deviceId] = Date.now(),
        // update revoked_table_versions when a table_number is targeted, deactivate matching
        // commander_table_displays row, and flush the in-memory revocation cache.
        const reason = String(body.reason || 'Remote Kill Switch Activated').trim().slice(0, 200);
        if (deviceId) {
          nextRevokedIds[deviceId] = nowMs;
          if (extractedPid && extractedPid !== deviceId) {
            nextRevokedIds[extractedPid] = nowMs;
          }
          revokedDeviceIdToDeactivate = deviceId;
        }
        if (idx !== -1) {
          const existing = nextDevices[idx];
          targetDevice = {
            ...existing,
            status: 'revoked',
            revoked_at: nowIso,
            revoked_by: actorName,
            revoke_reason: reason,
          };
          nextDevices[idx] = targetDevice;
        } else {
          targetDevice = {
            device_id: deviceId || `table-${rawTableNum}`,
            device_name: String(body.device_name || deviceId || `Table ${rawTableNum}`).trim().slice(0, 80),
            device_type: String(body.device_type || 'tablet').trim().toLowerCase().slice(0, 32),
            table_number: hasExplicitTable ? rawTableNum : null,
            status: 'revoked',
            registered_at: nowIso,
            registered_by: actorName,
            revoked_at: nowIso,
            revoked_by: actorName,
            revoke_reason: reason,
          };
          if (deviceId) {
            nextDevices = [targetDevice, ...nextDevices].slice(0, MAX_DEVICES_PER_VENUE);
          }
        }

        const effectiveTable = hasExplicitTable
          ? rawTableNum
          : (Number.isInteger(Number(targetDevice?.table_number)) && Number(targetDevice.table_number) >= 1 && Number(targetDevice.table_number) <= 9999
              ? Number(targetDevice.table_number)
              : null);
        if (effectiveTable !== null) {
          revokedTableNum = effectiveTable;
          const tKey = String(effectiveTable);
          const prevCutoff = Number(nextRevokedTables[tKey]) || 0;
          nextRevokedTables[tKey] = prevCutoff >= nowMs ? prevCutoff + 1 : nowMs;
        }
      }
    } else {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid Device Registry Action' },
      });
    }

    // Prune >180d entries while preserving the exact newly written revocation map
    const prunedRevoked = pruneRevokedDeviceIds(nextRevokedIds, nowMs);
    if (action === 'revoke' && revokedDeviceIdToDeactivate) {
      prunedRevoked[revokedDeviceIdToDeactivate] = nowMs;
      const extractedPid = extractPairingId(revokedDeviceIdToDeactivate);
      if (extractedPid && extractedPid !== revokedDeviceIdToDeactivate) {
        prunedRevoked[extractedPid] = nowMs;
      }
    }

    const nextTcConfig = {
      ...tcConfig,
      device_registry: nextDevices,
      revoked_device_ids: prunedRevoked,
      revoked_table_versions: nextRevokedTables,
    };

    const deskSave = await patchDeskKeyIfUnchanged(supabase, {
      venueId,
      readRow: settingsRow || null,
      path: ['tc_config'],
      value: nextTcConfig,
      updatedBy: staff.id || null,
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

    // Immediately evict in-memory revocation cache so checkDeviceCredential() rejects on the very next call.
    invalidateDeviceRevocationCache(venueId);

    // Deactivate matching commander_table_displays row(s) on remote revoke
    // (matches both exact TV/display device_id and tablet heartbeat `paired-...-<pairingId>-<ts>` rows).
    if (action === 'revoke' && (revokedDeviceIdToDeactivate || revokedTableNum !== null)) {
      try {
        const targetPid = revokedDeviceIdToDeactivate ? extractPairingId(revokedDeviceIdToDeactivate) : null;
        const { data: onlineRows, error: listDispErr } = await supabase
          .from('commander_table_displays')
          .select('id, device_id, config')
          .eq('venue_id', venueId)
          .limit(250);
        if (!listDispErr && Array.isArray(onlineRows)) {
          const matchingDeviceIds = onlineRows
            .filter((row) => {
              const rowDid = String(row?.device_id || '');
              if (!rowDid) return false;
              if (revokedDeviceIdToDeactivate && rowDid === revokedDeviceIdToDeactivate) return true;
              if (targetPid && extractPairingId(rowDid) === targetPid) return true;
              if (!revokedDeviceIdToDeactivate && revokedTableNum !== null) {
                const hbMatch = /-table-(\d+)-v\d+-/.exec(rowDid);
                const rowTableNum = hbMatch
                  ? Number(hbMatch[1])
                  : (row?.config && typeof row.config === 'object' ? Number(row.config.table_number) : NaN);
                if (rowTableNum === revokedTableNum) return true;
              }
              return false;
            })
            .map((row) => row.device_id);
          for (const did of matchingDeviceIds) {
            const { error: dispErr } = await supabase
              .from('commander_table_displays')
              .update({ is_online: false, updated_at: nowIso })
              .eq('venue_id', venueId)
              .eq('device_id', did);
            if (dispErr) {
              console.warn('[devices/revoke] commander_table_displays deactivate warning:', dispErr.message || dispErr);
            }
          }
        }
      } catch (dispCatchErr) {
        console.warn('[devices/revoke] commander_table_displays deactivate error:', dispCatchErr?.message || dispCatchErr);
      }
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
        revoked_device_ids: prunedRevoked,
        ...(revokedTableNum !== null ? { revoked_table_number: revokedTableNum, revoked_table_versions: nextRevokedTables } : {}),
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
