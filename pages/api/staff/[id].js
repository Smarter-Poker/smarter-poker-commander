/**
 * Single Staff API - PATCH/DELETE /api/commander/staff/[id]
 * Update or deactivate a staff member
 * Security: NEVER logs plaintext pin_code to commander_audit_logs.
 * Reference: API_REFERENCE.md - Staff Management section
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaffSecondFactor, verifyManagerSession } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { logAction, AuditActions } from '../../../src/lib/commander/audit';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { validateNewStaffPin } from '../../../src/lib/commander/staffPinRules';
import { permissionChangeRefusal } from '../../../src/lib/commander/staffPermissionRules';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { ensureStaffDealerRosterEntry } from '../../../src/lib/commander/dealerRosterSync';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('staff/[id]');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

const VALID_ROLES = ['owner', 'manager', 'dualrate', 'floor', 'cashier', 'brush', 'dealer', 'security'];

export function redactAuditUpdates(updates) {
  if (!updates || typeof updates !== 'object') return {};
  const out = { ...updates };
  if (Object.prototype.hasOwnProperty.call(out, 'pin_code')) {
    out.pin_code = '[REDACTED]';
  }
  if (Object.prototype.hasOwnProperty.call(out, 'pin_hash')) {
    out.pin_hash = '[REDACTED]';
  }
  return out;
}

function sanitizeStaffRow(row, hadPin = false) {
  if (!row || typeof row !== 'object') return row;
  const { pin_code, pin_hash, ...rest } = row;
  return {
    ...rest,
    has_pin: Boolean(pin_hash || pin_code || hadPin),
  };
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const { id } = req.query;

    if (!id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Staff ID Required' }
      });
    }

    switch (req.method) {
      case 'PATCH':
        return handlePatch(req, res, id);
      case 'DELETE':
        return handleDelete(req, res, id);
      default:
        return res.status(405).json({
          success: false,
          error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
        });
    }

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function handlePatch(req, res, id) {
  try {
    // Authenticate BEFORE touching the database (closes 404 vs 401 UUID enumeration oracle)
    const authResult = await verifyManagerSession(req);
    if (authResult.error) {
      return res.status(authResult.error.status).json({
        success: false,
        error: { code: authResult.error.code, message: authResult.error.message }
      });
    }
    // Staff and role changes (PIN resets included) ask for the second factor
    // when the role's policy row says so (2026-12-10, lane W3-B).
    if (!(await guardStaffSecondFactor(req, res, authResult.staff))) return undefined;

    const { data: target, error: fetchError } = await getSupabase()
      .from('commander_staff')
      .select('id, venue_id, role, permissions, user_id, linked_user_id, display_name, qr_code, member_id')
      .eq('id', id)
      .maybeSingle();

    if (fetchError) {
      console.warn('Commander staff fetch error:', fetchError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Staff Member' }
      });
    }

    if (!target) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Staff Member Not Found' }
      });
    }

    if (denyCrossVenue(res, authResult.staff, target, 'Staff Member')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const {
      action,
      role,
      permissions,
      pin_code,
      is_active,
      display_name,
      email,
      phone,
      id_type,
      id_number,
      id_state,
      id_expiry,
      date_of_birth,
    } = body;

    // Dedicated Manager Action: Rotate Staff Badge QR (revokes old physical badge immediately)
    if (action === 'rotate_badge_qr') {
      if (target.role === 'owner' && authResult.staff?.role !== 'owner') {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Only Owners Can Rotate An Owner Badge QR' }
        });
      }

      const nextQrCode = `STAFF-${target.venue_id}-${crypto.randomBytes(12).toString('hex')}`;
      const rotatedAt = new Date().toISOString();

      const { data: rotatedStaff, error: rotateError } = await getSupabase()
        .from('commander_staff')
        .update({ qr_code: nextQrCode })
        .eq('id', id)
        .eq('venue_id', target.venue_id)
        .select(`
          *,
          profiles (
            id,
            display_name,
            avatar_url
          )
        `)
        .maybeSingle();

      if (rotateError || !rotatedStaff) {
        console.warn('Commander staff rotate_badge_qr error:', rotateError);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Rotate Staff Badge QR' }
        });
      }

      if (target.member_id) {
        const { error: memberSyncError } = await getSupabase()
          .from('commander_members')
          .update({ qr_code: nextQrCode })
          .eq('id', target.member_id)
          .eq('venue_id', target.venue_id);
        if (memberSyncError) {
          console.warn('[staff] member badge QR sync error (non-fatal):', memberSyncError.message || memberSyncError);
        }
      }

      if (authResult.staff) {
        await logAction(
          { action: 'staff_badge_qr_rotated', category: 'security' },
          {
            venueId: target.venue_id,
            staffId: authResult.staff.id,
            targetId: id,
            targetType: 'commander_staff',
            targetName: rotatedStaff?.display_name || target.display_name || 'Staff',
            metadata: {
              rotated_at: rotatedAt,
              previous_qr_present: Boolean(target.qr_code),
            },
            req,
          },
        );
      }

      return res.status(200).json({
        success: true,
        data: {
          staff: sanitizeStaffRow(rotatedStaff),
          qr_code: nextQrCode,
          rotated_at: rotatedAt,
        },
      });
    }

    if (role && !VALID_ROLES.includes(role)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: `Invalid Role. Must Be One Of: ${VALID_ROLES.join(', ')}` }
      });
    }

    // Strict role hierarchy: only venue owners may modify an owner or promote any staff member to owner.
    if ((target.role === 'owner' || role === 'owner') && authResult.staff?.role !== 'owner') {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Only Owners Can Modify Or Assign Owner Accounts' }
      });
    }

    // 2026-12-08: a manager could switch any permission on for any row,
    // their own included. See staffPermissionRules.js for the rule.
    const permissionRefusal = permissionChangeRefusal({
      caller: authResult.staff,
      target,
      nextRole: role,
      nextPermissions: permissions,
    });
    if (permissionRefusal) {
      return res.status(permissionRefusal.status).json({
        success: false,
        error: { code: permissionRefusal.code, message: permissionRefusal.message }
      });
    }

    const updates = {};
    if (role !== undefined) updates.role = role;
    if (permissions !== undefined) updates.permissions = permissions;
    if (display_name !== undefined) updates.display_name = display_name;
    if (email !== undefined) updates.email = email;
    if (phone !== undefined) updates.phone = phone;
    if (id_type !== undefined) updates.id_type = id_type;
    if (id_number !== undefined) updates.id_number = id_number;
    if (id_state !== undefined) updates.id_state = id_state;
    if (id_expiry !== undefined) updates.id_expiry = id_expiry;
    if (date_of_birth !== undefined) updates.date_of_birth = date_of_birth;

    // Only update PIN when a non-empty PIN is explicitly submitted (preserves existing bcrypt hash otherwise)
    let updatingPin = false;
    if (pin_code !== undefined && pin_code !== null && String(pin_code).trim() !== '') {
      const cleanPin = String(pin_code).trim();
      const pinValidation = validateNewStaffPin(cleanPin);
      if (!pinValidation.ok) {
        return res.status(400).json({
          success: false,
          error: {
            code: pinValidation.code === 'WEAK_PIN' ? 'WEAK_PIN' : 'VALIDATION_ERROR',
            message: pinValidation.error
          }
        });
      }

      const { data: pinTaken, error: pinCheckError } = await getSupabase()
        .rpc('fn_staff_pin_taken', {
          p_venue_id: String(target.venue_id),
          p_pin: cleanPin,
          p_exclude_id: id
        });
      if (pinCheckError) {
        console.warn('[staff] duplicate-PIN check failed:', pinCheckError.message || pinCheckError);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Staff PIN Uniqueness' }
        });
      }
      if (pinTaken) {
        return res.status(400).json({
          success: false,
          error: { code: 'DUPLICATE_PIN', message: 'This PIN Is Already In Use By Another Employee At This Venue' }
        });
      }
      updates.pin_code = cleanPin;
      updates.pin_updated_at = new Date().toISOString();
      updatingPin = true;
    }

    if (is_active !== undefined) updates.is_active = is_active;

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'No Valid Fields To Update' }
      });
    }

    const { data: staff, error: updateError } = await getSupabase()
      .from('commander_staff')
      .update(updates)
      .eq('id', id)
      .eq('venue_id', target.venue_id)
      .select(`
        *,
        profiles (
          id,
          display_name,
          avatar_url
        )
      `)
      .maybeSingle();

    if (updateError) {
      console.warn('Commander staff update error:', updateError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Update Staff Member' }
      });
    }

    // Keep commander_dealers synchronized when role/name/active status changes
    await ensureStaffDealerRosterEntry(getSupabase(), staff);

    if (authResult.staff) {
      await logAction(AuditActions.STAFF_UPDATE, {
        venueId: target.venue_id,
        staffId: authResult.staff.id,
        targetId: id,
        targetType: 'commander_staff',
        targetName: staff?.display_name || 'Staff',
        changes: redactAuditUpdates(updates),
        req
      });
    }

    return res.status(200).json({
      success: true,
      data: { staff: sanitizeStaffRow(staff, updatingPin) }
    });
  } catch (error) {
    console.warn('Commander staff PATCH error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}

async function handleDelete(req, res, id) {
  try {
    // Authenticate BEFORE touching the database (closes 404 vs 401 UUID enumeration oracle)
    const authResult = await verifyManagerSession(req);
    if (authResult.error) {
      return res.status(authResult.error.status).json({
        success: false,
        error: { code: authResult.error.code, message: authResult.error.message }
      });
    }
    // Staff and role changes (PIN resets included) ask for the second factor
    // when the role's policy row says so (2026-12-10, lane W3-B).
    if (!(await guardStaffSecondFactor(req, res, authResult.staff))) return undefined;

    const { data: target, error: fetchError } = await getSupabase()
      .from('commander_staff')
      .select('id, venue_id, role')
      .eq('id', id)
      .maybeSingle();

    if (fetchError) {
      console.warn('Commander staff fetch error:', fetchError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Staff Member' }
      });
    }

    if (!target) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Staff Member Not Found' }
      });
    }

    if (denyCrossVenue(res, authResult.staff, target, 'Staff Member')) return;

    // Strict role hierarchy: only owners can deactivate an owner account.
    if (target.role === 'owner' && authResult.staff?.role !== 'owner') {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Only Owners Can Deactivate Owner Accounts' }
      });
    }

    if (String(authResult.staff.id) === String(id)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'You Cannot Deactivate Your Own Staff Account' }
      });
    }

    const { data: staff, error: deleteError } = await getSupabase()
      .from('commander_staff')
      .update({ is_active: false })
      .eq('id', id)
      .eq('venue_id', target.venue_id)
      .select()
      .maybeSingle();

    if (deleteError) {
      console.warn('Commander staff delete error:', deleteError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Remove Staff Member' }
      });
    }

    if (authResult.staff) {
      await logAction(AuditActions.STAFF_REMOVE, {
        venueId: target.venue_id,
        staffId: authResult.staff.id,
        targetId: id,
        targetType: 'commander_staff',
        targetName: staff?.display_name || 'Staff',
        req
      });
    }

    return res.status(200).json({
      success: true,
      data: { staff: sanitizeStaffRow(staff), message: 'Staff Member Deactivated' }
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Commander staff DELETE error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}
