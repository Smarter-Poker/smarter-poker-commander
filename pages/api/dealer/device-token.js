/**
 * Floor Device Credential API (2026-12-08; Wave 2 fleet controls 2026-12-12)
 * POST   /api/commander/dealer/device-token  - pair a table tablet or kiosk with the caller's room
 * DELETE /api/commander/dealer/device-token  - revoke one device_id, one table_number, or every device of the room
 * PATCH  /api/commander/dealer/device-token  - ping a table tablet or reassign a tablet to another table
 *
 * POST body: { kind?: 'tablet' | 'kiosk', table_number?: number }
 *   Any signed-in staff member of the room may pair a device.
 * DELETE (owner / manager / admin only):
 *   - query/body { device_id }     -> revokes ONLY that pairing ID (tc_config.revoked_device_ids)
 *   - query/body { table_number }  -> revokes ONLY that table's tablets (tc_config.revoked_table_versions)
 *   - neither                      -> room-wide raiseDeviceCredentialVersion (existing behavior)
 * PATCH (owner / manager / admin / dualrate / floor):
 *   - { action: 'ping', table_number, device_id? }
 *   - { action: 'reassign', device_id?, from_table?, to_table }
 *
 * See src/lib/commander/deviceCredential.js for the credential itself.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, guardManager } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { enforceVenueFloorPermission } from '../../../src/lib/commander/floorPermissions';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { logAction } from '../../../src/lib/commander/audit';
import { patchDeskKeyIfUnchanged } from '../../../src/lib/commander/deskCustomizationWrite';
import {
  DEVICE_KINDS,
  DEVICE_CREDENTIAL_TTL_MS,
  extractPairingId,
  parseHeartbeatDeviceId,
  signDeviceCredential,
  parseDeviceCredential,
  readDeviceRevocationState,
  raiseDeviceCredentialVersion,
  revokeTableDeviceCredentials,
  revokeSingleDeviceCredential,
} from '../../../src/lib/commander/deviceCredential';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

const MAX_PAIRED_DEVICES_TRACKED = 200;
const PING_TTL_MS = 24 * 60 * 60 * 1000;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('dealer/device-token');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function parseTableNumber(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 9999 ? n : NaN;
}

async function audit(action, staff, metadata, req) {
  try {
    const targetId = metadata.device_id
      ? String(metadata.device_id)
      : metadata.table_number
        ? `table-${metadata.table_number}`
        : 'venue';
    const targetName = metadata.table_number
      ? `Table ${metadata.table_number} Tablet`
      : metadata.device_id
        ? `Tablet ${String(metadata.device_id).slice(-8).toUpperCase()}`
        : 'Floor Devices';
    await logAction(
      { action, category: 'settings' },
      {
        venueId: staff.venue_id,
        staffId: staff.id,
        targetType: 'commander_device',
        targetId,
        targetName,
        metadata,
        req,
      }
    );
  } catch (auditErr) {
    console.warn('[dealer/device-token] audit log warning:', auditErr?.message || auditErr);
  }
}

function entryMatchesTarget(entry, key, { tableNumber = null, pairingId = null, rawDeviceId = null }) {
  if (tableNumber !== null) {
    if (key !== null && Number(key) === tableNumber) return true;
    if (entry && typeof entry === 'object') {
      if (Number(entry.table_number) === tableNumber) return true;
      const hb = parseHeartbeatDeviceId(entry.device_id);
      if (hb && hb.table_number === tableNumber) return true;
    }
  }
  if (pairingId) {
    if (key !== null && (String(key) === pairingId || String(key) === rawDeviceId || extractPairingId(String(key)) === pairingId)) {
      return true;
    }
    if (entry && typeof entry === 'object') {
      if (entry.pairing_id === pairingId || entry.device_id === pairingId || entry.device_id === rawDeviceId) {
        return true;
      }
      if (extractPairingId(entry.device_id) === pairingId) return true;
    }
  }
  return false;
}

function removeRevokedFromCollection(collection, target) {
  if (Array.isArray(collection)) {
    const next = collection.filter((item) => !entryMatchesTarget(item, null, target));
    return { changed: next.length !== collection.length, value: next };
  }
  if (collection && typeof collection === 'object') {
    let changed = false;
    const next = {};
    for (const [k, v] of Object.entries(collection)) {
      if (entryMatchesTarget(v, k, target)) {
        changed = true;
      } else {
        next[k] = v;
      }
    }
    return { changed, value: next };
  }
  return { changed: false, value: collection };
}

/**
 * Best-effort cleanup of active `tc_config.paired_devices` and `tc_config.table_devices`
 * entries after an authoritative revocation has already persisted.
 */
async function syncRevokedRegistries(supabase, venueId, target, updatedBy) {
  for (const key of ['paired_devices', 'table_devices']) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const current = await readDeviceRevocationState(supabase, venueId);
      if (current.error) break;
      const tc = current.row?.desk_customization?.tc_config;
      if (!tc || tc[key] === undefined || tc[key] === null) break;
      const cleaned = removeRevokedFromCollection(tc[key], target);
      if (!cleaned.changed) break;
      const saved = await patchDeskKeyIfUnchanged(supabase, {
        venueId,
        readRow: current.row,
        path: ['tc_config', key],
        value: cleaned.value,
        updatedBy,
      });
      if (saved.conflict) continue;
      if (saved.error) {
        console.warn(`[dealer/device-token] ${key} cleanup warning:`, saved.error?.message || saved.error);
      }
      break;
    }
  }
}

/**
 * Best-effort tracking of active paired tablet metadata in `tc_config.paired_devices`
 * so diagnostics and fleet controls see paired tablets even before their first poll.
 */
async function recordPairedDeviceBestEffort(supabase, venueId, record, updatedBy) {
  try {
    const current = await readDeviceRevocationState(supabase, venueId);
    if (current.error) return;
    const tc = current.row?.desk_customization?.tc_config;
    const existing = Array.isArray(tc?.paired_devices) ? tc.paired_devices : [];
    const next = [
      record,
      ...existing.filter((d) => d && d.pairing_id !== record.pairing_id),
    ].slice(0, MAX_PAIRED_DEVICES_TRACKED);
    const saved = await patchDeskKeyIfUnchanged(supabase, {
      venueId,
      readRow: current.row,
      path: ['tc_config', 'paired_devices'],
      value: next,
      updatedBy,
    });
    if (saved.error) {
      console.warn('[dealer/device-token] paired_devices record warning:', saved.error?.message || saved.error);
    }
  } catch (err) {
    console.warn('[dealer/device-token] paired_devices record warning:', err?.message || err);
  }
}

/**
 * Best-effort removal of revoked tablet heartbeat row(s) from commander_table_displays
 * so Fleet Status, Needs Attention, and Closeout Checklist update immediately.
 */
async function cleanupDisplayRows(supabase, venueId, { tableNumber = null, pairingId = null }) {
  try {
    if (!pairingId && tableNumber === null) return;
    // Fetch bounded venue tablet rows and match exact pairing_id or table_number in JS
    // so SQL LIKE metacharacters (`_`, `%`) in a pairingId can never wildcard-delete other tablets.
    const { data: rows, error: listErr } = await supabase
      .from('commander_table_displays')
      .select('id, device_id')
      .eq('venue_id', venueId)
      .eq('device_type', 'tablet')
      .limit(500);
    if (listErr) {
      console.warn('[dealer/device-token] display row lookup warning:', listErr.message || listErr);
      return;
    }
    const matchedIds = (Array.isArray(rows) ? rows : [])
      .filter((row) => {
        const devId = String(row?.device_id || '');
        if (!devId) return false;
        if (pairingId) {
          const parsedPid = extractPairingId(devId);
          return parsedPid === pairingId || devId === pairingId;
        }
        const parsed = parseHeartbeatDeviceId(devId);
        return parsed !== null && Number(parsed.table_number) === Number(tableNumber);
      })
      .map((row) => row.id)
      .filter(Boolean);
    if (!matchedIds.length) return;
    const { error } = await supabase
      .from('commander_table_displays')
      .delete()
      .eq('venue_id', venueId)
      .in('id', matchedIds);
    if (error) {
      console.warn('[dealer/device-token] display row cleanup warning:', error.message || error);
    }
  } catch (err) {
    console.warn('[dealer/device-token] display row cleanup warning:', err?.message || err);
  }
}

async function handleDelete(req, res) {
  const manager = await guardManager(req, res);
  if (!manager) return;

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const query = req.query && typeof req.query === 'object' ? req.query : {};
  const rawDeviceId = body.device_id ?? query.device_id ?? null;
  const rawTableNumber = body.table_number ?? query.table_number ?? null;
  const updatedBy = manager.linked_user_id || manager.user_id || null;
  const sb = getSupabase();

  // 1. Single-tablet revocation by pairing ID / display device_id
  if (rawDeviceId !== null && rawDeviceId !== undefined && String(rawDeviceId).trim() !== '') {
    const pairingId = extractPairingId(String(rawDeviceId));
    if (!pairingId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Device ID Is Required' },
      });
    }
    const hb = parseHeartbeatDeviceId(String(rawDeviceId));
    const optionalTable = parseTableNumber(rawTableNumber);
    const resolvedTable = Number.isInteger(optionalTable) ? optionalTable : (hb?.table_number ?? null);

    const revoked = await revokeSingleDeviceCredential(sb, manager.venue_id, pairingId, { updatedBy });
    if (revoked.error) {
      console.warn('[dealer/device-token] single device revoke failed:', revoked.error?.message || revoked.error);
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Could Not Revoke This Tablet - Nothing Was Changed, Try Again' },
      });
    }
    await syncRevokedRegistries(sb, manager.venue_id, {
      pairingId: revoked.device_id,
      rawDeviceId: String(rawDeviceId),
    }, updatedBy);
    await cleanupDisplayRows(sb, manager.venue_id, { pairingId: revoked.device_id });
    await audit('revoke_single_device', manager, {
      device_id: revoked.device_id,
      table_number: resolvedTable,
      revoked_at: revoked.revoked_at,
    }, req);
    return res.status(200).json({
      success: true,
      data: {
        revoked: true,
        scope: 'device',
        device_id: revoked.device_id,
        table_number: resolvedTable,
        revoked_at: revoked.revoked_at,
      },
    });
  }

  // 2. Per-table revocation (only that table's tablets; other tables stay paired)
  if (rawTableNumber !== null && rawTableNumber !== undefined && String(rawTableNumber).trim() !== '') {
    const tableNum = parseTableNumber(rawTableNumber);
    if (!Number.isInteger(tableNum)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Table Number Is Required' },
      });
    }
    const revoked = await revokeTableDeviceCredentials(sb, manager.venue_id, tableNum, { updatedBy });
    if (revoked.error) {
      console.warn('[dealer/device-token] table revoke failed:', revoked.error?.message || revoked.error);
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Could Not Revoke Table Tablets - Nothing Was Changed, Try Again' },
      });
    }
    await syncRevokedRegistries(sb, manager.venue_id, { tableNumber: tableNum }, updatedBy);
    await cleanupDisplayRows(sb, manager.venue_id, { tableNumber: tableNum });
    await audit('revoke_table_device', manager, {
      table_number: tableNum,
      revoked_before_ms: revoked.revoked_before_ms,
    }, req);
    return res.status(200).json({
      success: true,
      data: {
        revoked: true,
        scope: 'table',
        table_number: tableNum,
        revoked_before_ms: revoked.revoked_before_ms,
      },
    });
  }

  // 3. Room-wide revocation (unchanged behavior)
  const raised = await raiseDeviceCredentialVersion(sb, manager.venue_id);
  if (raised.error) {
    console.warn('[dealer/device-token] unpair failed:', raised.error?.message || raised.error);
    return res.status(500).json({
      success: false,
      error: { code: 'DB_ERROR', message: 'Could Not Unpair Devices - Nothing Was Changed, Try Again' },
    });
  }
  await audit('device_credentials_revoked', manager, { version: raised.version }, req);
  return res.status(200).json({ success: true, data: { unpaired: true, version: raised.version } });
}

async function handlePatch(req, res) {
  const staff = await guardStaff(req, res);
  if (!staff) return;
  if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Tablet Fleet Actions')) return;

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const action = String(body.action || '').trim().toLowerCase();
  const updatedBy = staff.linked_user_id || staff.user_id || null;
  const sb = getSupabase();

  if (action === 'ping') {
    const tableNum = parseTableNumber(body.table_number);
    if (!Number.isInteger(tableNum)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Table Number Is Required To Ping A Tablet' },
      });
    }
    const pairingId = body.device_id ? extractPairingId(String(body.device_id)) : null;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    let savedPing = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const current = await readDeviceRevocationState(sb, staff.venue_id, nowMs);
      if (current.error) {
        return res.status(503).json({
          success: false,
          error: { code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Could Not Ping Tablet - Try Again' },
        });
      }
      const prevPings = current.row?.desk_customization?.tc_config?.tablet_pings;
      const nextPings = {};
      if (prevPings && typeof prevPings === 'object' && !Array.isArray(prevPings)) {
        for (const [k, v] of Object.entries(prevPings)) {
          const ts = Date.parse(String(v?.ping_requested_at || ''));
          if (Number.isFinite(ts) && nowMs - ts <= PING_TTL_MS) {
            nextPings[k] = v;
          }
        }
      }
      const pingEntry = {
        table_number: tableNum,
        device_id: pairingId,
        ping_requested_at: nowIso,
        requested_by: staff.display_name || staff.name || staff.role || 'Staff',
        requested_by_id: staff.id || null,
      };
      nextPings[String(tableNum)] = pingEntry;

      const saved = await patchDeskKeyIfUnchanged(sb, {
        venueId: staff.venue_id,
        readRow: current.row,
        path: ['tc_config', 'tablet_pings'],
        value: nextPings,
        updatedBy,
      });
      if (saved.conflict) continue;
      if (saved.error) {
        console.warn('[dealer/device-token] ping save failed:', saved.error?.message || saved.error);
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Could Not Record Tablet Ping - Try Again' },
        });
      }
      savedPing = pingEntry;
      break;
    }

    if (!savedPing) {
      return res.status(409).json({
        success: false,
        error: { code: 'DESK_CHANGED', message: 'Another Change Was Saved At The Same Time - Please Try Again' },
      });
    }

    await audit('ping_table_tablet', staff, {
      table_number: tableNum,
      device_id: pairingId,
      ping_requested_at: nowIso,
    }, req);

    return res.status(200).json({
      success: true,
      data: {
        action: 'ping',
        table_number: tableNum,
        device_id: pairingId,
        ping_requested_at: nowIso,
      },
    });
  }

  if (action === 'reassign') {
    const toTable = parseTableNumber(body.to_table);
    if (!Number.isInteger(toTable)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Destination Table Number Is Required' },
      });
    }
    const rawFrom = body.from_table;
    const fromTable = rawFrom !== undefined && rawFrom !== null && rawFrom !== '' ? parseTableNumber(rawFrom) : null;
    if (fromTable !== null && !Number.isInteger(fromTable)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Source Table Number Is Required' },
      });
    }
    const rawDeviceId = body.device_id ? String(body.device_id).trim() : '';
    const pairingId = rawDeviceId ? extractPairingId(rawDeviceId) : null;
    if (rawDeviceId && !pairingId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Device ID Is Required' },
      });
    }
    if (!pairingId && fromTable === null) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Device ID Or Source Table Number Is Required To Reassign' },
      });
    }
    if (!pairingId && fromTable === toTable) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Source And Destination Tables Must Differ' },
      });
    }

    // Reassigning revokes the prior tablet/table pairing and mints a replacement credential,
    // so enforce the venue's `revoke_tablets` floor permission and verify the destination table exists.
    if (!(await enforceVenueFloorPermission(sb, res, staff, 'revoke_tablets', 'Reassigning Table Tablets'))) return;

    const { data: destTableRow, error: destTableErr } = await sb
      .from('commander_tables')
      .select('id, table_number')
      .eq('venue_id', staff.venue_id)
      .eq('table_number', toTable)
      .maybeSingle();
    if (destTableErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Could Not Verify Destination Table' },
      });
    }
    if (!destTableRow) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Destination Table Not Found In This Venue' },
      });
    }

    // 1. Revoke the old pairing first (fail closed before minting replacement)
    let revokedDeviceId = null;
    if (pairingId) {
      const revoked = await revokeSingleDeviceCredential(sb, staff.venue_id, pairingId, { updatedBy });
      if (revoked.error) {
        console.warn('[dealer/device-token] reassign revoke failed:', revoked.error?.message || revoked.error);
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Could Not Revoke Prior Pairing - Nothing Was Reassigned' },
        });
      }
      revokedDeviceId = revoked.device_id;
      await syncRevokedRegistries(sb, staff.venue_id, { pairingId: revokedDeviceId, rawDeviceId }, updatedBy);
      await cleanupDisplayRows(sb, staff.venue_id, { pairingId: revokedDeviceId });
    } else {
      const revoked = await revokeTableDeviceCredentials(sb, staff.venue_id, fromTable, { updatedBy });
      if (revoked.error) {
        console.warn('[dealer/device-token] reassign table revoke failed:', revoked.error?.message || revoked.error);
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Could Not Revoke Prior Table Pairing - Nothing Was Reassigned' },
        });
      }
      await syncRevokedRegistries(sb, staff.venue_id, { tableNumber: fromTable }, updatedBy);
      await cleanupDisplayRows(sb, staff.venue_id, { tableNumber: fromTable });
    }

    // 2. Read fresh revocation state & mint clean token for to_table strictly after any cutoff
    const current = await readDeviceRevocationState(sb, staff.venue_id);
    if (current.error) {
      return res.status(503).json({
        success: false,
        error: { code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Could Not Issue Replacement Tablet Token - Try Again' },
      });
    }
    const destCutoff = Number(current.revoked_table_versions[String(toTable)]) || 0;
    const issuedAt = Math.max(Date.now(), destCutoff + 1);
    let token;
    try {
      token = signDeviceCredential({
        kind: 'tablet',
        venue_id: staff.venue_id,
        table_number: toTable,
        version: current.version,
        issued_at: issuedAt,
      });
    } catch (signErr) {
      console.warn('[dealer/device-token] reassign signing failed:', signErr?.message || signErr);
      return res.status(500).json({
        success: false,
        error: { code: 'SIGNING_UNAVAILABLE', message: 'Could Not Pair Replacement Tablet' },
      });
    }
    const parsedNew = parseDeviceCredential(token, issuedAt);
    const newPairingId = parsedNew.credential?.pairing_id || null;
    const expiresAtIso = new Date(issuedAt + DEVICE_CREDENTIAL_TTL_MS).toISOString();

    if (newPairingId) {
      await recordPairedDeviceBestEffort(sb, staff.venue_id, {
        pairing_id: newPairingId,
        device_id: `paired-${staff.venue_id}-table-${toTable}-v${current.version}-${newPairingId}-${issuedAt}`,
        table_number: toTable,
        kind: 'tablet',
        issued_at: new Date(issuedAt).toISOString(),
        expires_at: expiresAtIso,
        status: 'active',
      }, updatedBy);
    }

    await audit('reassign_table_tablet', staff, {
      device_id: revokedDeviceId || newPairingId,
      revoked_device_id: revokedDeviceId,
      new_pairing_id: newPairingId,
      from_table: fromTable,
      to_table: toTable,
      table_number: toTable,
    }, req);

    return res.status(200).json({
      success: true,
      data: {
        action: 'reassign',
        revoked_device_id: revokedDeviceId,
        from_table: fromTable,
        to_table: toTable,
        table_number: toTable,
        venue_id: staff.venue_id,
        token,
        pairing_id: newPairingId,
        expires_at: expiresAtIso,
      },
    });
  }

  return res.status(400).json({
    success: false,
    error: { code: 'VALIDATION_ERROR', message: 'Action Must Be Ping Or Reassign' },
  });
}

// Auth: STAFF (POST), SUPERVISOR (PATCH), MANAGER (DELETE). The room is the session's room.
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'POST' && req.method !== 'DELETE' && req.method !== 'PATCH') {
      res.setHeader('Allow', ['POST', 'DELETE', 'PATCH']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    if (req.method === 'DELETE') return await handleDelete(req, res);
    if (req.method === 'PATCH') return await handlePatch(req, res);

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const kind = typeof body.kind === 'string' && body.kind ? body.kind.trim().toLowerCase() : 'tablet';
    if (!DEVICE_KINDS.includes(kind)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Device Kind Must Be Tablet Or Kiosk' },
      });
    }
    let tableNumber = null;
    if (kind === 'tablet') {
      tableNumber = Number(body.table_number);
      if (!Number.isInteger(tableNumber) || tableNumber < 1 || tableNumber > 9999) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Table Number Is Required To Pair A Tablet' },
        });
      }
    }

    const sb = getSupabase();
    const current = await readDeviceRevocationState(sb, staff.venue_id);
    if (current.error) {
      console.warn('[dealer/device-token] version read failed:', current.error?.message || current.error);
      return res.status(503).json({
        success: false,
        error: { code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Could Not Pair This Device - Try Again' },
      });
    }

    const tableCutoff = tableNumber !== null ? (Number(current.revoked_table_versions[String(tableNumber)]) || 0) : 0;
    const issuedAt = Math.max(Date.now(), tableCutoff + 1);
    let token;
    try {
      token = signDeviceCredential({
        kind,
        venue_id: staff.venue_id,
        table_number: tableNumber,
        version: current.version,
        issued_at: issuedAt,
      });
    } catch (signErr) {
      console.warn('[dealer/device-token] signing failed:', signErr?.message || signErr);
      return res.status(500).json({
        success: false,
        error: { code: 'SIGNING_UNAVAILABLE', message: 'Could Not Pair This Device' },
      });
    }

    const parsed = parseDeviceCredential(token, issuedAt);
    const pairingId = parsed.credential?.pairing_id || null;
    const expiresAtIso = new Date(issuedAt + DEVICE_CREDENTIAL_TTL_MS).toISOString();

    if (kind === 'tablet' && pairingId) {
      await recordPairedDeviceBestEffort(sb, staff.venue_id, {
        pairing_id: pairingId,
        device_id: `paired-${staff.venue_id}-table-${tableNumber}-v${current.version}-${pairingId}-${issuedAt}`,
        table_number: tableNumber,
        kind,
        issued_at: new Date(issuedAt).toISOString(),
        expires_at: expiresAtIso,
        status: 'active',
      }, staff.linked_user_id || staff.user_id || null);
    }

    await audit('device_credential_issued', staff, { kind, table_number: tableNumber, device_id: pairingId }, req);

    return res.status(200).json({
      success: true,
      data: {
        token,
        pairing_id: pairingId,
        kind,
        venue_id: staff.venue_id,
        table_number: tableNumber,
        expires_at: expiresAtIso,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
