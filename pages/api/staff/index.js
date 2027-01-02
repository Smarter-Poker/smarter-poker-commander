/**
 * Commander Staff API - GET/POST /api/commander/staff
 * List or add staff members
 * Reference: API_REFERENCE.md - Staff Management section
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import {
  guardStaffSecondFactor,
  invalidateCommanderStaffCache,
  verifyManagerSession,
} from '../../../src/lib/commander/auth';
import { logAction, AuditActions } from '../../../src/lib/commander/audit';
import { isDealerEligibleRole, normalizePhoneDigits } from '../../../src/lib/commander/staffQrResolver';
import { syncStaffDealerLifecycle } from '../../../src/lib/commander/dealerRosterSync';
import { escapeIlikeExact } from '../../../src/lib/commander/memberQrLookup';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { validateNewStaffPin } from '../../../src/lib/commander/staffPinRules';
import { permissionChangeRefusal } from '../../../src/lib/commander/staffPermissionRules';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { attachLinkedMemberNumbers } from '../../../src/lib/commander/staffMemberLinks';
import { signGuestDealerPass } from '../../../src/lib/commander/guestDealerPass';
import { isClubJaqkDemoStaff } from '../../../src/lib/commander/clubJaqkDemo24x7';

/** False when the card carries an account, email or phone that is someone else's. */
export function cardFitsNewStaff(card, { user_id, email, phone } = {}) {
  if (card?.user_id && user_id && String(card.user_id) !== String(user_id)) return false;
  const cardEmail = String(card?.email || '').trim().toLowerCase();
  const newEmail = String(email || '').trim().toLowerCase();
  if (cardEmail && newEmail && cardEmail !== newEmail) return false;
  const cardPhone = normalizePhoneDigits(card?.phone);
  const newPhone = normalizePhoneDigits(phone);
  return !(cardPhone && newPhone && cardPhone !== newPhone);
}

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('staff/index');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

const VALID_ROLES = ['owner', 'manager', 'dualrate', 'floor', 'cashier', 'brush', 'dealer', 'security'];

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
  const { pin_code, pin_hash, qr_code, ...rest } = row;
  return {
    ...rest,
    ...(includeQr && qr_code ? { qr_code } : {}),
    has_qr: Boolean(qr_code),
    has_pin: Boolean(pin_hash || pin_code || hadPin),
  };
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    switch (req.method) {
      case 'GET':
        return handleGet(req, res);
      case 'POST':
        return handlePost(req, res);
      case 'PATCH':
        return handlePatch(req, res);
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

async function handleGet(req, res) {
  try {
    const { venue_id, include_inactive } = req.query;

    if (!venue_id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Venue ID Is Required' }
      });
    }

    const authResult = await verifyManagerSession(req, venue_id);
    if (authResult.error) {
      return res.status(authResult.error.status).json({
        success: false,
        error: { code: authResult.error.code, message: authResult.error.message }
      });
    }

    const includeInactive = include_inactive === 'true' || include_inactive === '1';

    let query = getSupabase()
      .from('commander_staff')
      .select(`
        *,
        profiles (
          id,
          display_name,
          avatar_url
        )
      `)
      .eq('venue_id', venue_id);

    if (!includeInactive) {
      query = query.eq('is_active', true);
    }

    const { data: staff, error } = await query.order('role', { ascending: true });

    if (error) {
      console.warn('Commander staff list error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Fetch Staff' }
      });
    }

    const staffRows = (Array.isArray(staff) ? staff : []).map((row) =>
      sanitizeStaffRow(row, false, { includeQr: isCallerOwnStaffRow(row, authResult.staff) })
    );
    const enriched = await attachLinkedMemberNumbers(getSupabase(), staffRows, venue_id);

    return res.status(200).json({
      success: true,
      data: { staff: enriched }
    });
  } catch (error) {
    console.warn('Commander staff GET error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}

async function handlePost(req, res) {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { venue_id: bodyVenueId } = body;

    const authResult = await verifyManagerSession(req, bodyVenueId);
    if (authResult.error) {
      return res.status(authResult.error.status).json({
        success: false,
        error: { code: authResult.error.code, message: authResult.error.message }
      });
    }
    if (authResult.staff?.override === true) {
      return res.status(403).json({
        success: false,
        error: { code: 'OVERRIDE_NOT_PERMITTED', message: 'Temporary Override Sessions Cannot Create Staff Or Issue Passes' }
      });
    }
    // Staff and role changes (PIN resets included) ask for the second factor
    // when the role's policy row says so (2026-12-10, lane W3-B).
    if (!(await guardStaffSecondFactor(req, res, authResult.staff))) return undefined;

    if (String(body.action || '').trim().toLowerCase() === 'issue_guest_dealer_pass') {
      const targetVenueId = body.venue_id ?? authResult.staff?.venue_id;
      const cleanName = String(body.dealer_name || body.display_name || '').trim();
      const seriesName = String(body.series_name || 'Tournament Series').trim();
      const durationHours = Math.min(60 * 24, Math.max(1, Number(body.duration_hours) || 72));
      const expiresAt = body.expires_at
        ? new Date(body.expires_at).toISOString()
        : new Date(Date.now() + durationHours * 60 * 60 * 1000).toISOString();
      if (!cleanName) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Dealer Name Is Required' },
        });
      }
      try {
        const signed = signGuestDealerPass({
          venueId: targetVenueId,
          dealerName: cleanName,
          seriesName,
          expiresAt,
          issuedBy: authResult.staff?.display_name || authResult.staff?.id || null,
        });
        await logAction(
          { action: 'guest_dealer_pass_issued', category: 'staff' },
          {
            venueId: targetVenueId,
            staffId: authResult.staff?.id || null,
            targetType: 'guest_dealer_pass',
            targetName: cleanName,
            metadata: { dealer_name: cleanName, series_name: seriesName, expires_at: expiresAt },
            req,
          }
        ).catch(() => {});
        return res.status(200).json({
          success: true,
          data: {
            token: signed.token,
            dealer_name: cleanName,
            series_name: seriesName,
            expires_at: expiresAt,
          },
        });
      } catch (passErr) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: passErr?.message || 'Invalid Guest Dealer Pass Request' },
        });
      }
    }

    const {
      venue_id,
      user_id,
      display_name: _displayName,
      name,
      email,
      phone,
      role,
      permissions = {},
      pin_code,
      id_type,
      id_number,
      id_state,
      id_expiry,
      photo_url,
      date_of_birth,
    } = body;

    const display_name = (_displayName || name || '').trim();

    if (!venue_id || !role) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Venue ID And Role Are Required'
        }
      });
    }

    if (!user_id && !display_name) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Employee Name Is Required'
        }
      });
    }

    if (!VALID_ROLES.includes(role)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: `Invalid Role. Must Be One Of: ${VALID_ROLES.join(', ')}`
        }
      });
    }

    // Strict role hierarchy: only venue owners may create an owner account.
    if (role === 'owner' && authResult.staff?.role !== 'owner') {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'Only Owners Can Create Owner Accounts'
        }
      });
    }

    // 2026-12-08: a new row took whatever `permissions` the request carried,
    // so a manager could create a staff member holding manage_billing (or
    // `all`) with a PIN the manager chose, then sign in as that member. The
    // same rule PATCH /api/staff/[id] applies is applied to the new row: it
    // starts with no overrides, so every override that is on is a grant.
    const permissionRefusal = permissionChangeRefusal({
      caller: authResult.staff,
      target: { id: null, role, permissions: {}, user_id: user_id || null, linked_user_id: null },
      nextRole: role,
      nextPermissions: permissions,
    });
    if (permissionRefusal) {
      return res.status(permissionRefusal.status).json({
        success: false,
        error: { code: permissionRefusal.code, message: permissionRefusal.message }
      });
    }

    const cleanPin = pin_code ? String(pin_code).trim() : '';
    if (cleanPin) {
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
    }

    const { data: venue, error: venueError } = await getSupabase()
      .from('poker_venues')
      .select('id, name')
      .eq('id', venue_id)
      .maybeSingle();

    if (venueError || !venue) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Venue Not Found' }
      });
    }

    if (user_id) {
      const { data: user, error: userError } = await getSupabase()
        .from('profiles')
        .select('id')
        .eq('id', user_id)
        .maybeSingle();

      if (userError || !user) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'User Not Found' }
        });
      }

      const { data: existing, error: existingError } = await getSupabase()
        .from('commander_staff')
        .select('id')
        .eq('venue_id', venue_id)
        .eq('user_id', user_id)
        .maybeSingle();

      if (existingError) {
        console.warn('Commander staff duplicate user check error:', existingError);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Staff Membership' }
        });
      }

      if (existing) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'User Is Already Staff At This Venue' }
        });
      }
    }

    if (cleanPin) {
      const { data: pinTaken, error: pinCheckError } = await getSupabase()
        .rpc('fn_staff_pin_taken', {
          p_venue_id: String(venue_id),
          p_pin: cleanPin,
          p_exclude_id: null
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
    }

    const qrCode = `STAFF-${venue_id}-${crypto.randomUUID().split('-')[0]}`;

    let memberId = null;
    try {
      // Reuse an existing club member row for this user_id or unique email before
      // creating a second employee-only member_number.
      if (user_id) {
        const { data: existingByUser, error: byUserErr } = await getSupabase()
          .from('commander_members')
          .select('id')
          .eq('venue_id', venue_id)
          .eq('user_id', user_id)
          .limit(1);
        if (byUserErr) {
          console.warn('[staff] existing member user_id check warning:', byUserErr.message || byUserErr);
        } else if (existingByUser?.[0]?.id) {
          memberId = existingByUser[0].id;
        }
      }
      if (!memberId && email && email.trim().includes('@')) {
        const { data: existingByEmail, error: byEmailErr } = await getSupabase()
          .from('commander_members')
          .select('id')
          .eq('venue_id', venue_id)
          .ilike('email', escapeIlikeExact(email.trim()))
          .limit(2);
        if (byEmailErr) {
          console.warn('[staff] existing member email check warning:', byEmailErr.message || byEmailErr);
        } else if (existingByEmail?.length === 1 && existingByEmail[0]?.id) {
          memberId = existingByEmail[0].id;
        }
      }

      // A person who already plays here keeps the card they have. Without an
      // account or email to go by, one card with the same full name counts only
      // if nothing on it contradicts what was entered.
      if (!memberId && display_name) {
        const [firstPart, ...restParts] = String(display_name).trim().split(/\s+/);
        if (firstPart && restParts.length > 0) {
          const { data: sameName, error: sameNameErr } = await getSupabase()
            .from('commander_members')
            .select('id, user_id, email, phone')
            .eq('venue_id', venue_id)
            .ilike('first_name', escapeIlikeExact(firstPart))
            .ilike('last_name', escapeIlikeExact(restParts.join(' ')))
            .limit(2);
          if (sameNameErr) {
            console.warn('[staff] existing member name check warning:', sameNameErr.message || sameNameErr);
          } else if (sameName?.length === 1 && cardFitsNewStaff(sameName[0], { user_id, email, phone })) {
            const { data: takenBy, error: takenErr } = await getSupabase()
              .from('commander_staff')
              .select('id')
              .eq('venue_id', venue_id)
              .eq('member_id', sameName[0].id)
              .limit(1);
            if (takenErr) console.warn('[staff] card owner check warning:', takenErr.message || takenErr);
            else if (!takenBy?.length) memberId = sameName[0].id;
          }
        }
      }

      if (!memberId) {
        const prefix = (venue?.name || 'CLUB').replace(/[^A-Za-z]/g, '').substring(0, 4).toUpperCase();
        const { count, error: countErr } = await getSupabase()
          .from('commander_members')
          .select('id', { count: 'exact', head: true })
          .eq('venue_id', venue_id);
        if (countErr) console.error('[staff] member count lookup failed:', countErr.message || countErr);
        const memberNumber = `${prefix}-${String((count || 0) + 1).padStart(5, '0')}`;

        const nameParts = display_name.split(' ');
        const firstName = nameParts[0] || '';
        const lastName = nameParts.slice(1).join(' ') || '';

        const { data: member, error: memberErr } = await getSupabase()
          .from('commander_members')
          .insert({
            venue_id,
            ...(user_id ? { user_id } : {}),
            member_number: memberNumber,
            qr_code: qrCode,
            first_name: firstName,
            last_name: lastName,
            email: email?.trim() || null,
            phone: phone?.trim() || null,
            date_of_birth: date_of_birth || null,
            id_type: id_type || null,
            id_number: id_number?.trim() || null,
            id_state: id_state || null,
            id_expiry: id_expiry || null,
            photo_url: photo_url || null,
            membership_tier: 'standard',
            member_type: 'employee',
            membership_status: 'active',
            notes: `Staff member - ${role}`,
          })
          .select('id')
          .maybeSingle();
        if (memberErr) console.error('[staff] auto-create member insert failed:', memberErr.message || memberErr);
        if (member) memberId = member.id;
      }
    } catch (err) {
      console.warn('Auto-create member failed (non-critical):', err.message);
    }

    const staffRecord = {
      venue_id,
      role,
      permissions: permissions && typeof permissions === 'object' ? permissions : {},
      pin_code: cleanPin || null,
      ...(cleanPin ? { pin_updated_at: new Date().toISOString() } : {}),
      is_active: true,
      display_name: display_name || null,
      email: email?.trim() || null,
      phone: phone?.trim() || null,
      qr_code: qrCode,
      member_id: memberId,
      id_type: id_type || null,
      id_number: id_number?.trim() || null,
      id_state: id_state || null,
      id_expiry: id_expiry || null,
      photo_url: photo_url || null,
      date_of_birth: date_of_birth || null,
    };
    if (user_id) {
      staffRecord.user_id = user_id;
    }

    const { data: staff, error: insertError } = await getSupabase()
      .from('commander_staff')
      .insert(staffRecord)
      .select()
      .maybeSingle();

    if (insertError) {
      console.warn('Commander staff insert error:', insertError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Add Staff Member' }
      });
    }

    invalidateCommanderStaffCache({
      staffId: staff?.id,
      userId: user_id || staff?.user_id || staff?.linked_user_id,
      venueId: venue_id,
    });

    // Unified Staff -> commander_dealers lifecycle sync (create/reactivate/link employee_id)
    if (staff && isDealerEligibleRole(role) && display_name) {
      await syncStaffDealerLifecycle(getSupabase(), {
        ...staff,
        venue_id,
        role,
        display_name: display_name.trim(),
        user_id: user_id || staff.user_id || null,
        is_active: true,
      });
    }

    if (authResult.staff) {
      await logAction(AuditActions.STAFF_ADD, {
        venueId: venue_id,
        staffId: authResult.staff.id,
        targetId: staff.id,
        targetType: 'commander_staff',
        targetName: staff.display_name || 'Staff',
        req
      });
    }

    const canReceiveQr =
      String(authResult.staff?.role || '').toLowerCase() === 'owner'
      || isCallerOwnStaffRow(staff, authResult.staff);
    return res.status(201).json({
      success: true,
      data: { staff: sanitizeStaffRow(staff, Boolean(cleanPin), { includeQr: canReceiveQr }) }
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Commander staff POST error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}

async function handlePatch(req, res) {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '').trim().toLowerCase();
    if (action !== 'rotate_qr') {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Unsupported Staff Patch Action' },
      });
    }

    const authResult = await verifyManagerSession(req, body.venue_id);
    if (authResult.error) {
      return res.status(authResult.error.status).json({
        success: false,
        error: { code: authResult.error.code, message: authResult.error.message },
      });
    }
    if (authResult.staff?.override === true) {
      return res.status(403).json({
        success: false,
        error: { code: 'OVERRIDE_NOT_PERMITTED', message: 'Temporary Override Sessions Cannot Rotate Staff Badges' },
      });
    }
    if (isClubJaqkDemoStaff(authResult.staff)) {
      return res.status(403).json({
        success: false,
        demo_protected: true,
        error: { code: 'DEMO_PROTECTED', message: 'Shared Sample Staff Badge QR Codes Are Locked In Club JAQK Sample Mode' },
      });
    }
    if (!(await guardStaffSecondFactor(req, res, authResult.staff))) return undefined;

    const staffId = String(body.staff_id || body.id || '').trim();
    const venueId = authResult.staff?.venue_id ?? body.venue_id;
    if (!staffId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Staff ID Is Required' },
      });
    }

    const { data: existing, error: readErr } = await getSupabase()
      .from('commander_staff')
      .select('id, venue_id, role, user_id, linked_user_id, display_name, qr_code')
      .eq('id', staffId)
      .eq('venue_id', venueId)
      .maybeSingle();
    if (readErr) throw readErr;
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Staff Member Not Found At This Venue' },
      });
    }
    if (String(existing.role || '').toLowerCase() === 'owner' && String(authResult.staff?.role || '').toLowerCase() !== 'owner') {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Only Owners Can Rotate An Owner Badge QR' },
      });
    }

    const nextQr = `STAFF-${venueId}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const { data: updated, error: updErr } = await getSupabase()
      .from('commander_staff')
      .update({ qr_code: nextQr })
      .eq('id', existing.id)
      .eq('venue_id', venueId)
      .select('id, display_name, qr_code')
      .maybeSingle();
    if (updErr) throw updErr;

    invalidateCommanderStaffCache({
      staffId: existing.id,
      venueId,
    });

    await logAction(
      { action: 'staff_qr_rotated', category: 'staff' },
      {
        venueId,
        staffId: authResult.staff?.id || null,
        targetId: existing.id,
        targetType: 'commander_staff',
        targetName: existing.display_name || 'Staff',
        metadata: { staff_id: existing.id, previous_qr_suffix: String(existing.qr_code || '').slice(-4) },
        req,
      }
    ).catch(() => {});

    const canReceiveQr =
      String(authResult.staff?.role || '').toLowerCase() === 'owner'
      || isCallerOwnStaffRow(existing, authResult.staff);
    return res.status(200).json({
      success: true,
      data: {
        id: updated?.id || existing.id,
        display_name: updated?.display_name || existing.display_name,
        has_qr: true,
        ...(canReceiveQr ? { qr_code: updated?.qr_code || nextQr } : {}),
      },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Commander staff PATCH error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
