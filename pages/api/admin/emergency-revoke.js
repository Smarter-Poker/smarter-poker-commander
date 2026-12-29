/**
 * Emergency Kill-Switch API (Phase 6 - P6-17)
 * POST /api/admin/emergency-revoke
 *
 * Modes:
 *  - `revoke_staff_sessions`: verifies target `staff_id` belongs to `venue_id`,
 *    bumps `commander_staff.pin_updated_at` (which invalidates all prior staff
 *    tokens in `auth.js`), deactivates their `commander_staff_webauthn_credentials`,
 *    and writes a critical audit record via `logAudit`.
 *  - `lock_all_tablets`: increments `commander_venue_settings.desk_customization.tc_config.device_credential_version`
 *    (room-wide floor tablet credential revocation), marks `commander_table_displays`
 *    offline & assignment-locked, deactivates `commander_push_subscriptions`, and
 *    writes a critical audit record via `logAudit`.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, invalidateCommanderStaffCache } from '../../../src/lib/commander/auth';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { logAudit } from '../../../src/lib/commander/audit';
import { deviceCredentialVersionOf, invalidateDeviceRevocationCache } from '../../../src/lib/commander/deviceCredential';

const KILL_SWITCH_ROLES = ['owner', 'manager'];

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('admin/emergency-revoke');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * @param {any} req
 * @param {any} res
 */
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, KILL_SWITCH_ROLES, 'Emergency Kill-Switch')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const mode = String(body.mode || '').trim();
    if (!['revoke_staff_sessions', 'lock_all_tablets'].includes(mode)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Mode Is Required' },
      });
    }

    const venueId = Number(body.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Positive Venue ID Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Emergency Kill-Switch')) return;

    const sb = getSupabase();
    const nowIso = new Date().toISOString();
    const reason = String(body.reason || 'Emergency Security Kill-Switch').trim().slice(0, 240);

    if (mode === 'revoke_staff_sessions') {
      const targetStaffId = String(body.staff_id || '').trim();
      if (!targetStaffId) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Target Staff ID Is Required' },
        });
      }

      const { data: targetStaff, error: staffErr } = await sb
        .from('commander_staff')
        .select('id, venue_id, display_name, role, is_active')
        .eq('id', targetStaffId)
        .eq('venue_id', venueId)
        .maybeSingle();

      if (staffErr) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Could Not Verify Target Staff Member' },
        });
      }
      if (!targetStaff) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Staff Member Not Found In This Venue' },
        });
      }

      const { data: updatedStaff, error: updateStaffErr } = await sb
        .from('commander_staff')
        .update({ pin_updated_at: nowIso })
        .eq('id', targetStaffId)
        .eq('venue_id', venueId)
        .select('id, pin_updated_at')
        .maybeSingle();

      if (updateStaffErr || !updatedStaff) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Could Not Revoke Staff Sessions' },
        });
      }

      invalidateCommanderStaffCache({ staffId: targetStaffId, venueId });

      const { data: revokedCreds, error: credErr } = await sb
        .from('commander_staff_webauthn_credentials')
        .update({ is_active: false })
        .eq('staff_id', targetStaffId)
        .eq('venue_id', venueId)
        .eq('is_active', true)
        .select('id');

      if (credErr) {
        console.warn('[emergency-revoke] webauthn deactivate warning:', credErr.message || credErr);
      }

      await logAudit({
        venueId,
        staffId: staff.id || null,
        userId: staff.user_id || staff.linked_user_id || null,
        actorType: 'staff',
        action: 'emergency_revoke_staff_sessions',
        actionCategory: 'security',
        targetType: 'commander_staff',
        targetId: targetStaffId,
        targetName: targetStaff.display_name || targetStaffId,
        metadata: {
          severity: 'critical',
          mode,
          reason,
          revoked_at: nowIso,
          webauthn_credentials_revoked: Array.isArray(revokedCreds) ? revokedCreds.length : 0,
        },
        req,
      });

      return res.status(200).json({
        success: true,
        data: {
          mode,
          venue_id: venueId,
          staff_id: targetStaffId,
          staff_name: targetStaff.display_name || null,
          revoked_at: updatedStaff.pin_updated_at || nowIso,
          webauthn_credentials_revoked: Array.isArray(revokedCreds) ? revokedCreds.length : 0,
        },
      });
    }

    // mode === 'lock_all_tablets'
    const { data: settingsRow, error: settingsErr } = await sb
      .from('commander_venue_settings')
      .select('venue_id, desk_customization')
      .eq('venue_id', venueId)
      .maybeSingle();

    if (settingsErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Load Venue Settings For Tablet Lock' },
      });
    }

    const currentVersion = deviceCredentialVersionOf(settingsRow);
    const nextVersion = currentVersion + 1;
    const prevDesk = settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
      ? settingsRow.desk_customization
      : {};
    const prevTc = prevDesk.tc_config && typeof prevDesk.tc_config === 'object'
      ? prevDesk.tc_config
      : {};

    const nextDeskCustomization = {
      ...prevDesk,
      tc_config: {
        ...prevTc,
        device_credential_version: nextVersion,
        emergency_locked_at: nowIso,
        emergency_locked_by: staff.id || null,
      },
    };

    const { data: updatedSettings, error: saveSettingsErr } = await sb
      .from('commander_venue_settings')
      .update({
        desk_customization: nextDeskCustomization,
        updated_at: nowIso,
        updated_by: staff.id || null,
      })
      .eq('venue_id', venueId)
      .select('venue_id, updated_at')
      .maybeSingle();

    if (saveSettingsErr || !updatedSettings) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Rotate Floor Tablet Credential Version' },
      });
    }

    invalidateDeviceRevocationCache(venueId);

    const { data: lockedDisplays, error: displayErr } = await sb
      .from('commander_table_displays')
      .update({
        is_online: false,
        assignment_locked: true,
        updated_at: nowIso,
      })
      .eq('venue_id', venueId)
      .select('id');

    if (displayErr) {
      console.warn('[emergency-revoke] display lock warning:', displayErr.message || displayErr);
    }

    const { data: revokedPush, error: pushErr } = await sb
      .from('commander_push_subscriptions')
      .update({
        is_active: false,
        updated_at: nowIso,
      })
      .eq('venue_id', venueId)
      .eq('is_active', true)
      .select('id');

    if (pushErr) {
      console.warn('[emergency-revoke] push deactivate warning:', pushErr.message || pushErr);
    }

    await logAudit({
      venueId,
      staffId: staff.id || null,
      userId: staff.user_id || staff.linked_user_id || null,
      actorType: 'staff',
      action: 'emergency_lock_all_tablets',
      actionCategory: 'security',
      targetType: 'venue',
      targetId: String(venueId),
      targetName: `Venue ${venueId}`,
      metadata: {
        severity: 'critical',
        mode,
        reason,
        previous_device_credential_version: currentVersion,
        device_credential_version: nextVersion,
        displays_locked: Array.isArray(lockedDisplays) ? lockedDisplays.length : 0,
        push_subscriptions_revoked: Array.isArray(revokedPush) ? revokedPush.length : 0,
        locked_at: nowIso,
      },
      req,
    });

    return res.status(200).json({
      success: true,
      data: {
        mode,
        venue_id: venueId,
        device_credential_version: nextVersion,
        displays_locked: Array.isArray(lockedDisplays) ? lockedDisplays.length : 0,
        push_subscriptions_revoked: Array.isArray(revokedPush) ? revokedPush.length : 0,
        locked_at: nowIso,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[api/admin/emergency-revoke] error:', /** @type {any} */ (err)?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
