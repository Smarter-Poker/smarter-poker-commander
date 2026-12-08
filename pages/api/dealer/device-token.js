/**
 * Floor Device Credential API (2026-12-08)
 * POST   /api/commander/dealer/device-token  - pair a table tablet or kiosk with the caller's room
 * DELETE /api/commander/dealer/device-token  - unpair every device of the caller's room
 *
 * POST body: { kind?: 'tablet' | 'kiosk', table_number?: number }
 *   Any signed-in staff member of the room may pair a device (a dealer pairs
 *   the tablet at the table by entering a PIN on it). The room always comes
 *   from the verified staff session, never from the request.
 * DELETE: owner / manager only. Raises the room's credential version, which
 *   refuses every credential issued before.
 *
 * See src/lib/commander/deviceCredential.js for the credential itself.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, guardManager } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { logAction } from '../../../src/lib/commander/audit';
import {
  DEVICE_KINDS,
  DEVICE_CREDENTIAL_TTL_MS,
  signDeviceCredential,
  readDeviceCredentialVersion,
  raiseDeviceCredentialVersion,
} from '../../../src/lib/commander/deviceCredential';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('dealer/device-token');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

async function audit(action, staff, metadata, req) {
  try {
    await logAction(
      { action, category: 'settings' },
      {
        venueId: staff.venue_id,
        staffId: staff.id,
        targetType: 'commander_device',
        targetId: metadata.table_number ? `table-${metadata.table_number}` : 'venue',
        targetName: metadata.table_number ? `Table ${metadata.table_number} Tablet` : 'Floor Devices',
        metadata,
        req,
      }
    );
  } catch (auditErr) {
    console.warn('[dealer/device-token] audit log warning:', auditErr?.message || auditErr);
  }
}

// Auth: STAFF (POST), MANAGER (DELETE). The room is the session's room.
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'POST' && req.method !== 'DELETE') {
      res.setHeader('Allow', ['POST', 'DELETE']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    if (req.method === 'DELETE') {
      const manager = await guardManager(req, res);
      if (!manager) return;
      const raised = await raiseDeviceCredentialVersion(getSupabase(), manager.venue_id);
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

    const current = await readDeviceCredentialVersion(getSupabase(), staff.venue_id);
    if (current.error) {
      console.warn('[dealer/device-token] version read failed:', current.error?.message || current.error);
      return res.status(503).json({
        success: false,
        error: { code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Could Not Pair This Device - Try Again' },
      });
    }

    const issuedAt = Date.now();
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

    await audit('device_credential_issued', staff, { kind, table_number: tableNumber }, req);

    return res.status(200).json({
      success: true,
      data: {
        token,
        kind,
        venue_id: staff.venue_id,
        table_number: tableNumber,
        expires_at: new Date(issuedAt + DEVICE_CREDENTIAL_TTL_MS).toISOString(),
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
