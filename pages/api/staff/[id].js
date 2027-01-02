/**
 * Single Staff API - PATCH/DELETE /api/commander/staff/[id]
 * Update or deactivate a staff member
 * Security: NEVER logs plaintext pin_code to commander_audit_logs.
 * Reference: API_REFERENCE.md - Staff Management section
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import {
  guardStaffSecondFactor,
  invalidateCommanderStaffCache,
  verifyManagerSession,
} from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { logAction, AuditActions } from '../../../src/lib/commander/audit';
import { isDealerEligibleRole } from '../../../src/lib/commander/staffQrResolver';
import { escapeIlikeExact } from '../../../src/lib/commander/memberQrLookup';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { isEnterableStaffPin, validateNewStaffPin, STAFF_PIN_SET_MESSAGE } from '../../../src/lib/commander/staffPinRules';
import { permissionChangeRefusal } from '../../../src/lib/commander/staffPermissionRules';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { broadcastDealerRotationSync } from '../../../src/lib/commander/dealerRotationSync';
import {
  hashDuressPin,
  verifyDuressPinHash,
  validateDistinctDuressPin,
} from '../../../src/lib/commander/duressPin';
import {
  JAQK_VENUE_ID,
  JAQK_REAL_OWNER_EMAIL,
  isClubJaqkDemoEmail,
  isClubJaqkDemoStaff,
} from '../../../src/lib/commander/clubJaqkDemo24x7';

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
  for (const secretKey of ['pin_code', 'pin_hash', 'duress_pin', 'duress_pin_hash']) {
    if (Object.prototype.hasOwnProperty.call(out, secretKey)) {
      out[secretKey] = '[REDACTED]';
    }
  }
  return out;
}

function isCallerOwnStaffRow(row, callerStaff) {
  if (!row || !callerStaff) return false;
  if (callerStaff.id && row.id && String(row.id) === String(callerStaff.id)) return true;
  const callerUid = callerStaff.user_id || callerStaff.linked_user_id || null;
  if (!callerUid) return false;
  return (
    (row.user_id && String(row.user_id) === String(callerUid))
    || (row.linked_user_id && String(row.linked_user_id) === String(callerUid))
  );
}

function sanitizeStaffRow(row, hadPin = false, { includeQr = false } = {}) {
  if (!row || typeof row !== 'object') return row;
  const { pin_code, pin_hash, duress_pin_hash, qr_code, ...rest } = row;
  return {
    ...rest,
    ...(includeQr && qr_code ? { qr_code } : {}),
    has_qr: Boolean(qr_code),
    has_pin: Boolean(pin_hash || pin_code || hadPin),
    has_duress_pin: Boolean(duress_pin_hash),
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
    if (authResult.staff?.override === true) {
      return res.status(403).json({
        success: false,
        error: { code: 'OVERRIDE_NOT_PERMITTED', message: 'Temporary Override Sessions Cannot Modify Staff Accounts' }
      });
    }
    // Staff and role changes (PIN resets included) ask for the second factor
    // when the role's policy row says so (2026-12-10, lane W3-B).
    if (!(await guardStaffSecondFactor(req, res, authResult.staff))) return undefined;

    const { data: target, error: fetchError } = await getSupabase()
      .from('commander_staff')
      .select('id, venue_id, role, email, permissions, is_active, user_id, linked_user_id, display_name, qr_code, member_id, pin_code, duress_pin_hash, hourly_rate_cents, dual_rate_floor_cents, training_only, training_certified_at')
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

    const targetIsProtectedJaqkIdentity =
      Number(target.venue_id) === JAQK_VENUE_ID
      && (
        target.role === 'owner'
        || String(target.email || '').trim().toLowerCase() === JAQK_REAL_OWNER_EMAIL
        || isClubJaqkDemoEmail(target.email)
        || isClubJaqkDemoStaff(target)
      );
    if (
      isClubJaqkDemoStaff(authResult.staff)
      && (
        targetIsProtectedJaqkIdentity
        || req.body?.is_active === false
        || String(req.body?.action || '').trim().toLowerCase() === 'rotate_badge_qr'
      )
    ) {
      return res.status(403).json({
        success: false,
        demo_protected: true,
        error: {
          code: 'DEMO_PROTECTED',
          message: 'Protected Sample Staff Credentials And Active Floor Roster Cannot Be Deactivated Or Rotated In Club JAQK Sample Mode',
        },
      });
    }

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
      duress_pin,
      clear_duress_pin,
      hourly_rate_cents,
      dual_rate_floor_cents,
      training_only,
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

      invalidateCommanderStaffCache({
        staffId: id,
        userId: target.user_id || target.linked_user_id,
        venueId: target.venue_id,
      });

      if (target.member_id) {
        const { data: linkedMem, error: linkedMemErr } = await getSupabase()
          .from('commander_members')
          .select('id, member_type, qr_code, previous_qr_codes')
          .eq('id', target.member_id)
          .eq('venue_id', target.venue_id)
          .maybeSingle();
        if (linkedMemErr) {
          console.warn('[staff] linked member read error (non-fatal):', linkedMemErr.message || linkedMemErr);
        } else if (linkedMem && linkedMem.member_type === 'employee') {
          // Only overwrite qr_code on auto-created employee-only rows (never clobber a player's CMD- card)
          const priorCodes = Array.isArray(linkedMem.previous_qr_codes) ? linkedMem.previous_qr_codes : [];
          const nextPrior = linkedMem.qr_code && !priorCodes.includes(linkedMem.qr_code)
            ? [...priorCodes, linkedMem.qr_code]
            : priorCodes;
          const { error: memberSyncError } = await getSupabase()
            .from('commander_members')
            .update({ qr_code: nextQrCode, previous_qr_codes: nextPrior })
            .eq('id', target.member_id)
            .eq('venue_id', target.venue_id);
          if (memberSyncError) {
            console.warn('[staff] member badge QR sync error (non-fatal):', memberSyncError.message || memberSyncError);
          }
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
          staff: sanitizeStaffRow(rotatedStaff, false, { includeQr: true }),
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

    // The same refusal DELETE makes: nobody locks themselves out by saving
    // their own row with Active Status off (2026-12-23).
    if (is_active === false && String(authResult.staff?.id) === String(id)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'You Cannot Deactivate Your Own Staff Account' }
      });
    }

    // A venue always keeps an owner who can sign in: the last active one
    // cannot be given another role (nobody left could give it back).
    if (target.role === 'owner' && role && role !== 'owner') {
      const { data: otherOwners, error: ownersError } = await getSupabase()
        .from('commander_staff')
        .select('id')
        .eq('venue_id', target.venue_id)
        .eq('role', 'owner')
        .eq('is_active', true)
        .neq('id', id)
        .limit(1);
      if (ownersError) {
        console.warn('Commander staff owner check error:', ownersError);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Update Staff Member' }
        });
      }
      if (!otherOwners?.length) {
        return res.status(400).json({
          success: false,
          error: { code: 'LAST_OWNER', message: 'Add Another Owner Before Changing This Role' }
        });
      }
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
      if (
        target.duress_pin_hash
        && clear_duress_pin !== true
        && duress_pin === undefined
        && verifyDuressPinHash(cleanPin, target.duress_pin_hash)
      ) {
        return res.status(400).json({
          success: false,
          error: { code: 'DURESS_EQUALS_PRIMARY_PIN', message: 'Primary PIN Cannot Be Identical To The Staff Duress PIN' }
        });
      }
      updates.pin_code = cleanPin;
      updates.pin_updated_at = new Date().toISOString();
      updatingPin = true;
    }

    // P2-08: Set or clear Silent Duress / Panic PIN (scrypt$v1 hashed, never returned in API responses)
    if (clear_duress_pin === true || duress_pin === null || (typeof duress_pin === 'string' && duress_pin.trim() === '')) {
      if (clear_duress_pin === true || duress_pin === null) {
        updates.duress_pin_hash = null;
      }
    } else if (duress_pin !== undefined) {
      const cleanDuressPin = String(duress_pin).trim();
      if (!isEnterableStaffPin(cleanDuressPin)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: STAFF_PIN_SET_MESSAGE },
        });
      }
      const distinctCheck = await validateDistinctDuressPin({
        supabase: getSupabase(),
        venueId: target.venue_id,
        staffId: id,
        duressPin: cleanDuressPin,
        primaryPinCode: updates.pin_code || target.pin_code || null,
      });
      if (!distinctCheck.ok) {
        return res.status(distinctCheck.status || 400).json({
          success: false,
          error: { code: distinctCheck.code, message: distinctCheck.message },
        });
      }
      updates.duress_pin_hash = hashDuressPin(cleanDuressPin);
    }

    // P2-24 & P2-19: Payroll hourly / dual-rate floor rates & training_only flag
    if (hourly_rate_cents !== undefined) {
      if (hourly_rate_cents === null || hourly_rate_cents === '') {
        updates.hourly_rate_cents = null;
      } else {
        const parsedRate = Math.trunc(Number(hourly_rate_cents));
        if (!Number.isFinite(parsedRate) || parsedRate < 0 || parsedRate > 100_000) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Hourly Rate Must Be Between 0 And 100000 Cents' },
          });
        }
        updates.hourly_rate_cents = parsedRate;
      }
    }
    if (dual_rate_floor_cents !== undefined) {
      if (dual_rate_floor_cents === null || dual_rate_floor_cents === '') {
        updates.dual_rate_floor_cents = null;
      } else {
        const parsedFloorRate = Math.trunc(Number(dual_rate_floor_cents));
        if (!Number.isFinite(parsedFloorRate) || parsedFloorRate < 0 || parsedFloorRate > 100_000) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Dual-Rate Floor Rate Must Be Between 0 And 100000 Cents' },
          });
        }
        updates.dual_rate_floor_cents = parsedFloorRate;
      }
    }
    if (training_only !== undefined) {
      if (typeof training_only !== 'boolean') {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Training Only Must Be True Or False' },
        });
      }
      updates.training_only = training_only;
      if (training_only === false && target.training_only === true && !target.training_certified_at) {
        updates.training_certified_at = new Date().toISOString();
      }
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

    invalidateCommanderStaffCache({
      staffId: id,
      userId: staff?.user_id || staff?.linked_user_id || target.user_id || target.linked_user_id,
      venueId: target.venue_id,
    });

    // Keep commander_dealers & auto-created employee member rows synchronized
    // whenever staff active status, role, or display_name changes.
    if (staff && (updates.is_active !== undefined || updates.role !== undefined || updates.display_name !== undefined)) {
      try {
        const sb = getSupabase();
        const staffName = String(staff.display_name || target.display_name || '').trim();
        if (staff.is_active === false) {
          const { error: deactEmpErr } = await sb
            .from('commander_dealers')
            .update({ is_active: false })
            .eq('venue_id', target.venue_id)
            .eq('employee_id', id);
          if (deactEmpErr) console.warn('[staff] deactivate dealer by employee_id warning:', deactEmpErr.message || deactEmpErr);
          const uid = staff.user_id || staff.linked_user_id;
          if (uid) {
            const { error: deactUserErr } = await sb
              .from('commander_dealers')
              .update({ is_active: false })
              .eq('venue_id', target.venue_id)
              .eq('user_id', uid);
            if (deactUserErr) console.warn('[staff] deactivate dealer by user_id warning:', deactUserErr.message || deactUserErr);
          }
          if (staff.member_id) {
            const { error: suspMemErr } = await sb
              .from('commander_members')
              .update({ membership_status: 'suspended' })
              .eq('id', staff.member_id)
              .eq('venue_id', target.venue_id)
              .eq('member_type', 'employee');
            if (suspMemErr) console.warn('[staff] suspend employee member warning:', suspMemErr.message || suspMemErr);
          }
        } else if (staff.is_active !== false && isDealerEligibleRole(staff.role) && staffName) {
          const { data: existingDealers, error: findDealerErr } = await sb
            .from('commander_dealers')
            .select('id, name, is_active')
            .eq('venue_id', target.venue_id)
            .eq('employee_id', id)
            .limit(1);
          if (findDealerErr) {
            console.warn('[staff] dealer sync lookup warning:', findDealerErr.message || findDealerErr);
          } else if (existingDealers?.[0]) {
            const { error: updDealerErr } = await sb
              .from('commander_dealers')
              .update({ is_active: true, name: staffName, user_id: staff.user_id || staff.linked_user_id || null })
              .eq('id', existingDealers[0].id)
              .eq('venue_id', target.venue_id);
            if (updDealerErr) console.warn('[staff] dealer sync update warning:', updDealerErr.message || updDealerErr);
          } else {
            const { data: byName, error: byNameErr } = await sb
              .from('commander_dealers')
              .select('id')
              .eq('venue_id', target.venue_id)
              .ilike('name', escapeIlikeExact(staffName))
              .limit(1);
            if (byNameErr) {
              console.warn('[staff] dealer name lookup warning:', byNameErr.message || byNameErr);
            } else if (byName?.[0]) {
              const { error: linkDealerErr } = await sb
                .from('commander_dealers')
                .update({ is_active: true, employee_id: id, user_id: staff.user_id || staff.linked_user_id || null })
                .eq('id', byName[0].id)
                .eq('venue_id', target.venue_id);
              if (linkDealerErr) console.warn('[staff] dealer link warning:', linkDealerErr.message || linkDealerErr);
            } else {
              const { error: insDealerErr } = await sb
                .from('commander_dealers')
                .insert({
                  venue_id: target.venue_id,
                  name: staffName,
                  user_id: staff.user_id || staff.linked_user_id || null,
                  employee_id: id,
                  skill_level: 3,
                  certified_games: ['nlh'],
                  is_active: true,
                });
              if (insDealerErr) console.warn('[staff] dealer create warning:', insDealerErr.message || insDealerErr);
            }
          }
          if (updates.is_active === true && staff.member_id) {
            const { error: reactMemErr } = await sb
              .from('commander_members')
              .update({ membership_status: 'active' })
              .eq('id', staff.member_id)
              .eq('venue_id', target.venue_id)
              .eq('member_type', 'employee');
            if (reactMemErr) console.warn('[staff] reactivate employee member warning:', reactMemErr.message || reactMemErr);
          }
        } else if (updates.role !== undefined && !isDealerEligibleRole(staff.role)) {
          // Role demoted to a non-dealer role (e.g., cashier/security): deactivate linked dealer roster row
          const { error: demoteEmpErr } = await sb
            .from('commander_dealers')
            .update({ is_active: false })
            .eq('venue_id', target.venue_id)
            .eq('employee_id', id);
          if (demoteEmpErr) console.warn('[staff] demote dealer by employee_id warning:', demoteEmpErr.message || demoteEmpErr);
          const demoteUid = staff.user_id || staff.linked_user_id;
          if (demoteUid) {
            const { error: demoteUserErr } = await sb
              .from('commander_dealers')
              .update({ is_active: false })
              .eq('venue_id', target.venue_id)
              .eq('user_id', demoteUid);
            if (demoteUserErr) console.warn('[staff] demote dealer by user_id warning:', demoteUserErr.message || demoteUserErr);
          }
          if (staffName) {
            const { error: demoteNameErr } = await sb
              .from('commander_dealers')
              .update({ is_active: false })
              .eq('venue_id', target.venue_id)
              .is('employee_id', null)
              .ilike('name', escapeIlikeExact(staffName));
            if (demoteNameErr) console.warn('[staff] demote dealer by name warning:', demoteNameErr.message || demoteNameErr);
          }
        }
      } catch (syncErr) {
        console.warn('[staff] dealer/member sync warning (non-critical):', syncErr?.message || syncErr);
      }
    }

    if (authResult.staff) {
      // Switching somebody off is a removal in the log, whichever button did it.
      const removed = updates.is_active === false && target.is_active !== false;
      await logAction(removed ? AuditActions.STAFF_REMOVE : AuditActions.STAFF_UPDATE, {
        venueId: target.venue_id,
        staffId: authResult.staff.id,
        targetId: id,
        targetType: 'commander_staff',
        targetName: staff?.display_name || 'Staff',
        changes: redactAuditUpdates(updates),
        req
      });
    }

    if (updates.is_active === false || updates.role !== undefined) {
      await broadcastDealerRotationSync({ venueId: target.venue_id, reason: 'staff_roster_changed' });
    }
    return res.status(200).json({
      success: true,
      data: {
        staff: sanitizeStaffRow(staff, updatingPin, {
          includeQr: isCallerOwnStaffRow(staff || target, authResult.staff),
        }),
      }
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
    if (authResult.staff?.override === true) {
      return res.status(403).json({
        success: false,
        error: { code: 'OVERRIDE_NOT_PERMITTED', message: 'Temporary Override Sessions Cannot Modify Staff Accounts' }
      });
    }
    // Staff and role changes (PIN resets included) ask for the second factor
    // when the role's policy row says so (2026-12-10, lane W3-B).
    if (!(await guardStaffSecondFactor(req, res, authResult.staff))) return undefined;

    const { data: target, error: fetchError } = await getSupabase()
      .from('commander_staff')
      .select('id, venue_id, role, email, display_name')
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

    const targetIsProtectedJaqkIdentity =
      Number(target.venue_id) === JAQK_VENUE_ID
      && (
        target.role === 'owner'
        || String(target.email || '').trim().toLowerCase() === JAQK_REAL_OWNER_EMAIL
        || isClubJaqkDemoEmail(target.email)
        || isClubJaqkDemoStaff(target)
      );
    if (isClubJaqkDemoStaff(authResult.staff)) {
      return res.status(403).json({
        success: false,
        demo_protected: true,
        error: {
          code: 'DEMO_PROTECTED',
          message: 'Active Sample Floor Staff Cannot Be Deleted Or Deactivated In Club JAQK Sample Mode',
        },
      });
    }

    // Strict role hierarchy: only owners can deactivate an owner account.
    if (target.role === 'owner' && authResult.staff?.role !== 'owner') {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Only Owners Can Deactivate Owner Accounts' }
      });
    }

    if (
      Number(target.venue_id) === JAQK_VENUE_ID
      && authResult.staff?.role !== 'owner'
      && (
        target.role === 'owner'
        || String(target.email || '').trim().toLowerCase() === JAQK_REAL_OWNER_EMAIL
        || isClubJaqkDemoEmail(target.email)
        || isClubJaqkDemoStaff(target)
      )
    ) {
      return res.status(403).json({
        success: false,
        demo_protected: true,
        error: {
          code: 'DEMO_PROTECTED',
          message: 'Protected Account Cannot Be Deactivated In Club JAQK Demo Mode',
        },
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

    invalidateCommanderStaffCache({
      staffId: id,
      userId: staff?.user_id || staff?.linked_user_id,
      venueId: target.venue_id,
    });

    // Deactivate linked commander_dealers & auto-created employee-only member row
    // so terminated staff can never scan in as dealer via stale roster/badge rows.
    try {
      const sb = getSupabase();
      const { error: deactEmpErr } = await sb
        .from('commander_dealers')
        .update({ is_active: false })
        .eq('venue_id', target.venue_id)
        .eq('employee_id', id);
      if (deactEmpErr) console.warn('[staff] delete dealer deactivate warning:', deactEmpErr.message || deactEmpErr);
      const uid = staff?.user_id || staff?.linked_user_id;
      if (uid) {
        const { error: deactUserErr } = await sb
          .from('commander_dealers')
          .update({ is_active: false })
          .eq('venue_id', target.venue_id)
          .eq('user_id', uid);
        if (deactUserErr) console.warn('[staff] delete dealer user_id deactivate warning:', deactUserErr.message || deactUserErr);
      }
      if (staff?.member_id) {
        const { error: suspMemErr } = await sb
          .from('commander_members')
          .update({ membership_status: 'suspended' })
          .eq('id', staff.member_id)
          .eq('venue_id', target.venue_id)
          .eq('member_type', 'employee');
        if (suspMemErr) console.warn('[staff] delete suspend employee member warning:', suspMemErr.message || suspMemErr);
      }
    } catch (deactErr) {
      console.warn('[staff] delete cascade warning (non-critical):', deactErr?.message || deactErr);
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

    await broadcastDealerRotationSync({ venueId: target.venue_id, reason: 'staff_deactivated' });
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
